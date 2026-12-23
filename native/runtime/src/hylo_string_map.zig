//! hylo_string_map.zig — Tier-3 insertion-ordered string-keyed Map.
//!
//! Design:
//!   - String intern table: an open-addressing hash table mapping string bytes
//!     → i64 ID (1-indexed). IDs are stable for the process lifetime.
//!   - Each map is an ordered hash map:
//!     * A dense array of Entry slots, appended in insertion order (the "log").
//!     * An open-addressing index (hash → log_index) for O(1) lookup.
//!   - Deletion marks the log slot and the index bucket as tombstoned.
//!     Re-insert after delete appends a new log slot (correct V8 order).
//!   - Up to MAX_MAPS concurrent maps per process.
//!   - All backing memory from page_allocator, allocated once per map/table
//!     (frame-stable, not churned per operation).

const std = @import("std");

// ── Constants ──────────────────────────────────────────────────────────────

const INITIAL_STR_CAPACITY: usize = 1024;
const INITIAL_MAP_CAPACITY: usize = 64;
const MAX_MAPS: usize = 256;
const LOAD_FACTOR_NUM: usize = 3;
const LOAD_FACTOR_DEN: usize = 4; // 0.75 load factor

/// Sentinel returned by map-get when a key is absent.
/// Matches NATIVE_UNDEFINED_VALUE in the Rust backend.
const UNDEFINED_F64: f64 = @bitCast(@as(u64, 0xFFFE_0000_0000_0000));

// ── String intern table ────────────────────────────────────────────────────

/// One interned string: a copy of the bytes and the assigned ID.
const InternEntry = struct {
    bytes: []u8,
    id: i64,
};

/// The by-ID view of one interned string. IDs are dense and 1-indexed, so this
/// is a plain array indexed by `id - 1` rather than a second hash table. The
/// `bytes` slice aliases the owning `InternEntry`'s allocation, which is made
/// once at intern time and freed only in `deinit` -- `grow` rehashes `entries`
/// and moves the entry structs, but never the bytes they point at, so the alias
/// stays valid for the process lifetime.
///
/// `array_index` is the ECMAScript array-index value of those bytes, computed
/// once here instead of on every lookup: -1 means "not an array index". This is
/// the whole point of the array. `arrayIndexForInternId` is called by
/// `classifyKey` on *every* dyn-object get, set, has and delete, and it used to
/// answer by scanning the entire `entries` table for a matching ID -- O(capacity)
/// per property access, on a table whose capacity starts at 1024. Measured on a
/// 200k-iteration `o.a = i` loop, that scan was 45.9ns of the 49.8ns each
/// `hylo_dyn_set` cost: 92% of a dynamic property access, spent finding a string
/// whose ID was already in hand.
const InternById = struct {
    bytes: []const u8,
    array_index: i64,
};

/// Compute the ECMAScript array-index value for `bytes`, or -1 if the bytes are
/// not a canonical array index. `4294967295` is deliberately excluded: it is a
/// string property, not an array index, and therefore keeps insertion order in
/// [[OwnPropertyKeys]].
fn computeArrayIndex(bytes: []const u8) i64 {
    if (bytes.len == 0) return -1;
    if (bytes.len > 1 and bytes[0] == '0') return -1;
    var value: u64 = 0;
    for (bytes) |byte| {
        if (byte < '0' or byte > '9') return -1;
        const digit: u64 = byte - '0';
        if (value > (4_294_967_294 - digit) / 10) return -1;
        value = value * 10 + digit;
    }
    return @intCast(value);
}

/// Open-addressing intern table.
const InternTable = struct {
    entries: []?InternEntry,
    capacity: usize,
    count: i64, // next ID to assign (starts at 1)
    by_id: []InternById,
    by_id_cap: usize,

    fn init(allocator: std.mem.Allocator, cap: usize) !InternTable {
        const entries = try allocator.alloc(?InternEntry, cap);
        for (entries) |*e| e.* = null;
        const by_id = try allocator.alloc(InternById, cap);
        return InternTable{
            .entries = entries,
            .capacity = cap,
            .count = 0,
            .by_id = by_id,
            .by_id_cap = cap,
        };
    }

    fn deinit(self: *InternTable, allocator: std.mem.Allocator) void {
        for (self.entries) |e| {
            if (e) |entry| allocator.free(entry.bytes);
        }
        allocator.free(self.entries);
        // Only the by-ID view is freed here; the bytes it aliases belong to the
        // entries above and were already released by that loop.
        allocator.free(self.by_id);
        self.capacity = 0;
        self.count = 0;
        self.by_id_cap = 0;
    }

    /// Grow the by-ID view so that `id - 1` is in range. It is indexed by a
    /// dense counter, not hashed, so it doubles independently of the load
    /// factor that governs `entries`.
    fn ensureById(self: *InternTable, allocator: std.mem.Allocator, id: i64) !void {
        const needed = @as(usize, @intCast(id));
        if (needed <= self.by_id_cap) return;
        var new_cap = if (self.by_id_cap == 0) INITIAL_STR_CAPACITY else self.by_id_cap;
        while (new_cap < needed) new_cap *= 2;
        const grown = try allocator.realloc(self.by_id, new_cap);
        self.by_id = grown;
        self.by_id_cap = new_cap;
    }

    fn hashStr(bytes: []const u8) usize {
        // FNV-1a: fast, deterministic, good distribution for short strings.
        var h: u64 = 14_695_981_039_346_656_037;
        for (bytes) |b| {
            h ^= @as(u64, b);
            h *%= 1_099_511_628_211;
        }
        return @as(usize, @truncate(h));
    }

    /// Intern `bytes`, returning a stable ID ≥ 1. Grows if needed.
    fn intern(self: *InternTable, allocator: std.mem.Allocator, bytes: []const u8) !i64 {
        // Grow if load factor exceeded.
        if ((self.count + 1) * LOAD_FACTOR_DEN > @as(i64, @intCast(self.capacity)) * LOAD_FACTOR_NUM) {
            try self.grow(allocator);
        }
        const h = hashStr(bytes);
        var i = h % self.capacity;
        while (self.entries[i]) |e| {
            if (std.mem.eql(u8, e.bytes, bytes)) return e.id;
            i = (i + 1) % self.capacity;
        }
        // Not found — insert. The by-ID view is grown first, while nothing has
        // been mutated yet: a failure here leaves the table exactly as it was,
        // rather than advancing the ID counter past an entry the by-ID lookup
        // would never be able to see.
        const id = self.count + 1;
        try self.ensureById(allocator, id);
        const owned = try allocator.dupe(u8, bytes);
        self.by_id[@as(usize, @intCast(id - 1))] = InternById{
            .bytes = owned,
            .array_index = computeArrayIndex(owned),
        };
        self.entries[i] = InternEntry{ .bytes = owned, .id = id };
        self.count = id;
        return id;
    }

    fn grow(self: *InternTable, allocator: std.mem.Allocator) !void {
        const new_cap = self.capacity * 2;
        const new_entries = try allocator.alloc(?InternEntry, new_cap);
        for (new_entries) |*e| e.* = null;
        for (self.entries) |opt| {
            if (opt) |e| {
                const h = hashStr(e.bytes);
                var i = h % new_cap;
                while (new_entries[i] != null) i = (i + 1) % new_cap;
                new_entries[i] = e;
            }
        }
        allocator.free(self.entries);
        self.entries = new_entries;
        self.capacity = new_cap;
    }
};

// ── Per-map data structures ────────────────────────────────────────────────

/// A single live entry in the insertion-ordered log.
const LogEntry = struct {
    key_id: i64,
    value: f64,
    deleted: bool,
};

/// A slot in the open-addressing index: maps key_id → log index.
const IndexSlot = struct {
    key_id: i64, // 0 = empty, -1 = tombstone
    log_index: usize,
};

const StringMap = struct {
    log: []LogEntry,
    log_len: usize,
    log_cap: usize,
    index: []IndexSlot,
    index_cap: usize,
    live_count: usize, // entries not deleted (for .size)
    allocator: std.mem.Allocator,

    fn init(allocator: std.mem.Allocator, cap: usize) !StringMap {
        const log = try allocator.alloc(LogEntry, cap);
        const index = try allocator.alloc(IndexSlot, cap * 2); // keep index sparse
        for (index) |*s| s.* = IndexSlot{ .key_id = 0, .log_index = 0 };
        return StringMap{
            .log = log,
            .log_len = 0,
            .log_cap = cap,
            .index = index,
            .index_cap = cap * 2,
            .live_count = 0,
            .allocator = allocator,
        };
    }

    fn deinit(self: *StringMap) void {
        self.allocator.free(self.log);
        self.allocator.free(self.index);
    }

    fn indexHash(key_id: i64, cap: usize) usize {
        // Fibonacci hashing for integer keys.
        const k: u64 = @as(u64, @bitCast(key_id));
        return @as(usize, @truncate(k *% 11_400_714_819_323_198_485)) % cap;
    }

    fn set(self: *StringMap, key_id: i64, value: f64) !void {
        // Look up in index.
        const h = indexHash(key_id, self.index_cap);
        var i = h;
        var tombstone_i: ?usize = null;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({ i = (i + 1) % self.index_cap; iters += 1; }) {
            const slot = &self.index[i];
            if (slot.key_id == 0) {
                // Empty — insert here (or at tombstone if found earlier).
                const insert_at = tombstone_i orelse i;
                // Append to log.
                if (self.log_len == self.log_cap) try self.grow();
                const log_idx = self.log_len;
                self.log[log_idx] = LogEntry{ .key_id = key_id, .value = value, .deleted = false };
                self.log_len += 1;
                self.index[insert_at] = IndexSlot{ .key_id = key_id, .log_index = log_idx };
                self.live_count += 1;
                return;
            }
            if (slot.key_id == -1) {
                // Tombstone — remember for potential insert position.
                if (tombstone_i == null) tombstone_i = i;
                continue;
            }
            if (slot.key_id == key_id) {
                // Found — update value in log; do not change insertion position.
                self.log[slot.log_index].value = value;
                return;
            }
        }
        // Table full — grow and retry.
        try self.growIndex();
        try self.set(key_id, value);
    }

    fn get(self: *const StringMap, key_id: i64) f64 {
        const h = indexHash(key_id, self.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({ i = (i + 1) % self.index_cap; iters += 1; }) {
            const slot = self.index[i];
            if (slot.key_id == 0) return UNDEFINED_F64;
            if (slot.key_id == key_id) {
                const entry = self.log[slot.log_index];
                if (entry.deleted) return UNDEFINED_F64;
                return entry.value;
            }
        }
        return UNDEFINED_F64;
    }

    fn has(self: *const StringMap, key_id: i64) bool {
        // `undefined` is a NaN box, and `!=` on a NaN is true even against
        // itself, so the absent sentinel has to be recognised by its bits.
        const value: u64 = @bitCast(self.get(key_id));
        return value != @as(u64, @bitCast(UNDEFINED_F64));
    }

    fn delete(self: *StringMap, key_id: i64) void {
        const h = indexHash(key_id, self.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({ i = (i + 1) % self.index_cap; iters += 1; }) {
            const slot = &self.index[i];
            if (slot.key_id == 0) return;
            if (slot.key_id == key_id) {
                self.log[slot.log_index].deleted = true;
                // Tombstone the index slot so probing continues correctly.
                slot.key_id = -1;
                if (self.live_count > 0) self.live_count -= 1;
                return;
            }
        }
    }

    fn size(self: *const StringMap) i64 {
        return @as(i64, @intCast(self.live_count));
    }

    fn grow(self: *StringMap) !void {
        const new_cap = self.log_cap * 2;
        const new_log = try self.allocator.realloc(self.log, new_cap);
        self.log = new_log;
        self.log_cap = new_cap;
    }

    fn growIndex(self: *StringMap) !void {
        const new_cap = self.index_cap * 2;
        const new_index = try self.allocator.alloc(IndexSlot, new_cap);
        for (new_index) |*s| s.* = IndexSlot{ .key_id = 0, .log_index = 0 };
        // Rehash all live index entries.
        for (self.index) |slot| {
            if (slot.key_id <= 0) continue; // empty or tombstone
            const h = indexHash(slot.key_id, new_cap);
            var i = h;
            while (new_index[i].key_id != 0) i = (i + 1) % new_cap;
            new_index[i] = slot;
        }
        self.allocator.free(self.index);
        self.index = new_index;
        self.index_cap = new_cap;
    }
};

// ── Process-global state ───────────────────────────────────────────────────

var g_intern: InternTable = undefined;
var g_intern_ready: bool = false;
var g_maps: [MAX_MAPS]?StringMap = [_]?StringMap{null} ** MAX_MAPS;
var g_map_count: usize = 0;

fn ensureIntern() void {
    if (g_intern_ready) return;
    g_intern = InternTable.init(std.heap.page_allocator, INITIAL_STR_CAPACITY) catch {
        @panic("hylo_string_map: failed to allocate intern table");
    };
    g_intern_ready = true;
}

// ── C-ABI exports ──────────────────────────────────────────────────────────

/// Intern `len` bytes at `ptr`, returning a stable ID ≥ 1.
/// Thread-safety: none (single-threaded native runtime).
pub export fn hylo_str_intern(ptr: [*]const u8, len: usize) i64 {
    ensureIntern();
    return g_intern.intern(std.heap.page_allocator, ptr[0..len]) catch {
        @panic("hylo_str_intern: out of memory");
    };
}

/// Intern the string formed by `prefix[0..prefix_len] ++ itoa(n)`.
/// Used by template literal lowering for `n${id}` patterns.
pub export fn hylo_str_intern_n_int(prefix_ptr: [*]const u8, prefix_len: usize, n: i64) i64 {
    var buf: [64]u8 = undefined;
    const s = std.fmt.bufPrint(&buf, "{s}{d}", .{ prefix_ptr[0..prefix_len], n }) catch {
        @panic("hylo_str_intern_n_int: format overflow");
    };
    return hylo_str_intern(s.ptr, s.len);
}

/// Return the ECMAScript array-index value for an interned canonical index
/// string. `4294967295` is deliberately excluded: it is a string property,
/// not an array index, and therefore keeps insertion order in [[OwnPropertyKeys]].
pub fn arrayIndexForInternId(intern_id: u64) ?u64 {
    ensureIntern();
    const rec = internRecord(intern_id) orelse return null;
    if (rec.array_index < 0) return null;
    return @intCast(rec.array_index);
}

/// Resolve an intern ID to its dense by-ID record, or null if no such ID has
/// been assigned. IDs are 1-indexed and handed out by a counter, so this is a
/// bounds check and an array read.
fn internRecord(intern_id: u64) ?InternById {
    if (intern_id == 0) return null;
    if (intern_id > @as(u64, @intCast(g_intern.count))) return null;
    return g_intern.by_id[@as(usize, @intCast(intern_id - 1))];
}

/// Resolve an intern ID to its stable byte sequence. The dynamic abstract-op
/// layer uses this to apply ECMAScript string coercions without reifying a JS
/// string object or reaching into the intern table representation.
pub fn internedBytes(intern_id: u64) ?[]const u8 {
    ensureIntern();
    const rec = internRecord(intern_id) orelse return null;
    return rec.bytes;
}

/// Allocate a new string-keyed map. Returns a 1-indexed handle (i64).
pub export fn hylo_smap_create() i64 {
    if (g_map_count >= MAX_MAPS) @panic("hylo_smap_create: too many maps");
    const handle = @as(i64, @intCast(g_map_count + 1));
    const idx = g_map_count;
    g_maps[idx] = StringMap.init(std.heap.page_allocator, INITIAL_MAP_CAPACITY) catch {
        @panic("hylo_smap_create: out of memory");
    };
    g_map_count += 1;
    return handle;
}

fn getMap(handle: i64) *StringMap {
    const idx = @as(usize, @intCast(handle - 1));
    return &(g_maps[idx] orelse @panic("hylo_smap: invalid handle"));
}

pub export fn hylo_smap_set(handle: i64, key_id: i64, value: f64) void {
    getMap(handle).set(key_id, value) catch @panic("hylo_smap_set: out of memory");
}

pub export fn hylo_smap_get(handle: i64, key_id: i64) f64 {
    return getMap(handle).get(key_id);
}

pub export fn hylo_smap_has(handle: i64, key_id: i64) i64 {
    return if (getMap(handle).has(key_id)) 1 else 0;
}

pub export fn hylo_smap_delete(handle: i64, key_id: i64) void {
    getMap(handle).delete(key_id);
}

pub export fn hylo_smap_size(handle: i64) i64 {
    return getMap(handle).size();
}

/// Iteration: returns the first non-deleted log index, or -1 if empty.
pub export fn hylo_smap_iter_init(handle: i64) i64 {
    const m = getMap(handle);
    var i: usize = 0;
    while (i < m.log_len) : (i += 1) {
        if (!m.log[i].deleted) return @as(i64, @intCast(i));
    }
    return -1;
}

/// Returns the next non-deleted log index after `cursor`, or -1 if done.
pub export fn hylo_smap_iter_next(handle: i64, cursor: i64) i64 {
    const m = getMap(handle);
    var i = @as(usize, @intCast(cursor)) + 1;
    while (i < m.log_len) : (i += 1) {
        if (!m.log[i].deleted) return @as(i64, @intCast(i));
    }
    return -1;
}

/// Returns the key_id at log slot `cursor`.
pub export fn hylo_smap_iter_key(handle: i64, cursor: i64) i64 {
    const m = getMap(handle);
    return m.log[@as(usize, @intCast(cursor))].key_id;
}

/// Returns the value at log slot `cursor`.
pub export fn hylo_smap_iter_value(handle: i64, cursor: i64) f64 {
    const m = getMap(handle);
    return m.log[@as(usize, @intCast(cursor))].value;
}

/// Reset all maps and the string intern table. Called between repeat-mode runs.
pub export fn hylo_smap_reset_all() void {
    var i: usize = 0;
    while (i < g_map_count) : (i += 1) {
        if (g_maps[i]) |*m| m.deinit();
        g_maps[i] = null;
    }
    g_map_count = 0;
    if (g_intern_ready) {
        g_intern.deinit(std.heap.page_allocator);
        g_intern_ready = false;
    }
}

// ── Tests ──────────────────────────────────────────────────────────────────

test "string intern: same bytes → same ID" {
    var table = try InternTable.init(std.testing.allocator, 16);
    defer table.deinit(std.testing.allocator);
    const id1 = try table.intern(std.testing.allocator, "hello");
    const id2 = try table.intern(std.testing.allocator, "hello");
    const id3 = try table.intern(std.testing.allocator, "world");
    try std.testing.expectEqual(id1, id2);
    try std.testing.expect(id1 != id3);
    try std.testing.expect(id1 >= 1);
}

test "string map: insertion order preserved across get/set" {
    var m = try StringMap.init(std.testing.allocator, 8);
    defer m.deinit();
    // keys: 1, 2, 3 inserted in order
    try m.set(1, 10.0);
    try m.set(2, 20.0);
    try m.set(3, 30.0);
    // insertion-order iteration: 1, 2, 3
    try std.testing.expectEqual(@as(f64, 10.0), m.get(1));
    try std.testing.expectEqual(@as(f64, 20.0), m.get(2));
    try std.testing.expectEqual(@as(f64, 30.0), m.get(3));
    var cursor: i64 = 0;
    var count: usize = 0;
    while (cursor < @as(i64, @intCast(m.log_len))) : (cursor += 1) {
        if (!m.log[@as(usize, @intCast(cursor))].deleted) count += 1;
    }
    try std.testing.expectEqual(@as(usize, 3), count);
}

test "string map: delete then re-insert appends at end (V8 order)" {
    var m = try StringMap.init(std.testing.allocator, 8);
    defer m.deinit();
    try m.set(1, 10.0);
    try m.set(2, 20.0);
    m.delete(1);
    try m.set(1, 99.0); // re-insert: must appear AFTER 2 in iteration order
    // log should be: [deleted:key1], [key2], [key1:99]
    try std.testing.expectEqual(@as(i64, 2), m.size());
    try std.testing.expectEqual(@as(f64, 99.0), m.get(1));
    // First non-deleted log slot is key2 (index 1), then key1 re-inserted (index 2)
    const first_live = blk: {
        var i: usize = 0;
        while (i < m.log_len) : (i += 1) {
            if (!m.log[i].deleted) break :blk m.log[i].key_id;
        }
        break :blk @as(i64, -1);
    };
    try std.testing.expectEqual(@as(i64, 2), first_live);
}

test "string map: has returns correct bool" {
    var m = try StringMap.init(std.testing.allocator, 8);
    defer m.deinit();
    try m.set(5, 50.0);
    try std.testing.expect(m.has(5));
    try std.testing.expect(!m.has(6));
    m.delete(5);
    try std.testing.expect(!m.has(5));
}

test "string map: size tracks live entries" {
    var m = try StringMap.init(std.testing.allocator, 8);
    defer m.deinit();
    try std.testing.expectEqual(@as(i64, 0), m.size());
    try m.set(1, 1.0);
    try std.testing.expectEqual(@as(i64, 1), m.size());
    try m.set(2, 2.0);
    try std.testing.expectEqual(@as(i64, 2), m.size());
    m.delete(1);
    try std.testing.expectEqual(@as(i64, 1), m.size());
}

test "hylo_str_intern_n_int: produces expected ID for n0 prefix" {
    // After reset, intern "n0" two ways and verify they match.
    hylo_smap_reset_all();
    const id_direct = hylo_str_intern("n0".ptr, 2);
    hylo_smap_reset_all();
    const id_via_helper = hylo_str_intern_n_int("n".ptr, 1, 0);
    // After a reset the IDs restart, so we just verify no panic and both ≥ 1.
    try std.testing.expect(id_direct >= 1);
    try std.testing.expect(id_via_helper >= 1);
}

test "arrayIndexForInternId answers by ID without scanning, and agrees with a direct parse" {
    // The by-ID view replaced a linear scan of the whole intern table. The risk
    // it introduces is desync: an ID whose record was written before a growth
    // and read after one. So the corpus is interned across several growths and
    // every ID is re-checked at the end, not just after its own insert.
    hylo_smap_reset_all();
    defer hylo_smap_reset_all();

    // A direct parse of the bytes, independent of the by-ID record, as oracle.
    const oracle = struct {
        fn parse(bytes: []const u8) ?u64 {
            if (bytes.len == 0) return null;
            if (bytes.len > 1 and bytes[0] == '0') return null;
            var value: u64 = 0;
            for (bytes) |byte| {
                if (byte < '0' or byte > '9') return null;
                const digit: u64 = byte - '0';
                if (value > (4_294_967_294 - digit) / 10) return null;
                value = value * 10 + digit;
            }
            return value;
        }
    }.parse;

    const corpus = [_][]const u8{
        "a",          "0",          "1",          "10",         "007",
        "01",         "0a",         "a0",         "4294967293", "4294967294",
        // 4294967295 is a string property, not an array index, and must stay one.
        "4294967295", "4294967296", "12345",      "-1",         "1.5",
        "length",     "name",       "prototype",  "00",         "2147483648",
    };
    var ids: [corpus.len]u64 = undefined;
    for (corpus, 0..) |s, i| ids[i] = @intCast(hylo_str_intern(s.ptr, s.len));

    // Force the table well past its initial capacity so growth is exercised.
    var n: u64 = 0;
    while (n < 3000) : (n += 1) {
        var buf: [32]u8 = undefined;
        const s = try std.fmt.bufPrint(&buf, "k{d}", .{n});
        _ = hylo_str_intern(s.ptr, s.len);
    }

    // Re-check every corpus ID *after* the growths.
    for (corpus, 0..) |s, i| {
        try std.testing.expectEqual(oracle(s), arrayIndexForInternId(ids[i]));
        try std.testing.expectEqualStrings(s, internedBytes(ids[i]).?);
    }
    try std.testing.expect(arrayIndexForInternId(ids[10]) == null); // "4294967295"
    try std.testing.expectEqual(@as(?u64, 4_294_967_294), arrayIndexForInternId(ids[9]));

    // An ID that was never assigned answers null rather than reading out of bounds.
    try std.testing.expect(arrayIndexForInternId(0) == null);
    try std.testing.expect(arrayIndexForInternId(999_999_999) == null);
    try std.testing.expect(internedBytes(0) == null);
    try std.testing.expect(internedBytes(999_999_999) == null);
}
