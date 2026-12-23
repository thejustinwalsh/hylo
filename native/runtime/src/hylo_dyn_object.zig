//! hylo_dyn_object.zig — Stage S1 dynamic-object heap.
//!
//! Process-global array of up to MAX_OBJECTS DynObject slots. Each object
//! stores properties in an insertion-ordered log with an open-addressing
//! index keyed by (kind, raw_key). Prototype links are supported for get
//! fallthrough. Key dispatch follows the NaN-box tag scheme from hylo_value.
//!
//! C-ABI surface (wired into hylo_host.zig):
//!   hylo_dyn_obj_create()              -> u64   (1-indexed handle)
//!   hylo_dyn_obj_create_with_proto(u64)-> u64
//!   hylo_dyn_get(u64, f64)             -> f64   (HyloValue)
//!   hylo_dyn_get_own_property_descriptor(u64, f64) -> f64 (HyloValue)
//!   hylo_dyn_set(u64, f64, f64)        -> void
//!   hylo_dyn_define_property(u64, f64, f64, i64, i64, i64) -> void
//!   hylo_dyn_delete(u64, f64)          -> i64
//!   hylo_dyn_has(u64, f64)             -> i64   (1 = true, 0 = false)
//!   hylo_dyn_has_own(u64, f64)         -> i64   (1 = true, 0 = false)
//!   hylo_dyn_own_keys_count(u64)       -> i64
//!   hylo_dyn_own_keys_get(u64, i64)    -> f64   (HyloValue)
//!   hylo_dyn_own_property_names_count(u64)    -> i64
//!   hylo_dyn_own_property_names_get(u64, i64) -> f64   (HyloValue String)
//!   hylo_dyn_own_property_symbols_count(u64)    -> i64
//!   hylo_dyn_own_property_symbols_get(u64, i64) -> f64   (HyloValue Symbol)
//!   hylo_dyn_reset_all()               -> void

const std = @import("std");
const hylo_string_map = @import("hylo_string_map.zig");
const hylo_dyn_function = @import("hylo_dyn_function.zig");

// ── NaN-box constants (mirrors hylo_value.zig) ────────────────────────────

const NAN_MASK: u64 = 0xFFF8_0000_0000_0000;
const NAN_TAG: u64 = 0xFFF8_0000_0000_0000;
const TAG_SHIFT: u6 = 48;
const TAG_MASK: u64 = 0x7;
const TAG_OBJECT: u64 = 0b000;
const TAG_STRING: u64 = 0b001;
const TAG_ARRAY: u64 = 0b010;
const TAG_FUNCTION: u64 = 0b011;
const TAG_BOOL: u64 = 0b100;
const TAG_NULL: u64 = 0b101;
const TAG_UNDEFINED: u64 = 0b110;
const PAYLOAD_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

fn isUndefinedValue(v: f64) bool {
    const bits: u64 = @bitCast(v);
    return (bits & NAN_MASK) == NAN_TAG and ((bits >> TAG_SHIFT) & TAG_MASK) == TAG_UNDEFINED;
}

fn hyloUndefined() f64 {
    const bits: u64 = NAN_TAG | (TAG_UNDEFINED << TAG_SHIFT);
    return @bitCast(bits);
}

fn boxString(intern_id: u64) f64 {
    const bits: u64 = NAN_TAG | (TAG_STRING << TAG_SHIFT) | (intern_id & PAYLOAD_MASK);
    return @bitCast(bits);
}

fn boxObject(handle: u64) f64 {
    const bits: u64 = NAN_TAG | (TAG_OBJECT << TAG_SHIFT) | (handle & PAYLOAD_MASK);
    return @bitCast(bits);
}

fn boxBool(value: bool) f64 {
    const payload: u64 = if (value) 1 else 0;
    const bits: u64 = NAN_TAG | (TAG_BOOL << TAG_SHIFT) | payload;
    return @bitCast(bits);
}

// ── Key classification ─────────────────────────────────────────────────────

/// `private` backs a class private name (`#x`). It is a distinct kind rather
/// than a mangled string so that no enumeration can reach it: ECMAScript private
/// names are not properties and must never appear in Object.keys,
/// getOwnPropertyNames or getOwnPropertySymbols.
const KeyKind = enum(u8) { string, integer_index, symbol, private };

const ClassifiedKey = struct {
    kind: KeyKind,
    raw: u64,
};

fn classifyKey(key_f64: f64) ClassifiedKey {
    const bits: u64 = @bitCast(key_f64);
    if ((bits & NAN_MASK) == NAN_TAG) {
        const tag = (bits >> TAG_SHIFT) & TAG_MASK;
        if (tag == TAG_STRING) {
            const intern_id = bits & PAYLOAD_MASK;
            if (hylo_string_map.arrayIndexForInternId(intern_id)) |index| {
                return .{ .kind = .integer_index, .raw = index };
            }
            return .{ .kind = .string, .raw = intern_id };
        }
        // Other NaN-boxed tags: treat as opaque symbol.
        return .{ .kind = .symbol, .raw = bits };
    }
    @panic("hylo_dyn_object: non-canonical PropertyKey reached object operation");
}

// ── Property and index structures ─────────────────────────────────────────

const Property = struct {
    key_kind: KeyKind,
    key: u64,
    value: f64, // HyloValue (= f64)
    present: bool,
    writable: bool,
    enumerable: bool,
    configurable: bool,
    /// An accessor property carries a getter and a setter in place of `value`
    /// and `writable`. Either may be undefined, which is how ECMAScript spells
    /// a write-only or read-only accessor.
    is_accessor: bool = false,
    getter: f64 = 0,
    setter: f64 = 0,
};

const SLOT_EMPTY: u64 = std.math.maxInt(u64);
const SLOT_TOMBSTONE: u64 = std.math.maxInt(u64) - 1;

const IndexSlot = struct {
    key: u64, // SLOT_EMPTY = empty, SLOT_TOMBSTONE = deleted
    key_kind: KeyKind,
    props_idx: usize,
};

const INITIAL_CAP: usize = 16;

// ── Module-level index hash (no self dependency) ───────────────────────────

fn indexHash(kind: KeyKind, key: u64, cap: usize) usize {
    // Mix kind into the hash to avoid cross-kind collisions.
    const k: u64 = key ^ (@as(u64, @intFromEnum(kind)) *% 2654435761);
    return @as(usize, @truncate(k *% 11_400_714_819_323_198_485)) % cap;
}

// ── DynObject ─────────────────────────────────────────────────────────────

const DynObject = struct {
    prototype: u64, // 0 = no prototype; else 1-indexed handle
    props: []Property,
    props_len: usize,
    props_cap: usize,
    index: []IndexSlot,
    index_cap: usize,
    live_count: usize,
    allocator: std.mem.Allocator,

    fn init(allocator: std.mem.Allocator, proto: u64) !DynObject {
        const props = try allocator.alloc(Property, INITIAL_CAP);
        const index = try allocator.alloc(IndexSlot, INITIAL_CAP * 2);
        for (index) |*s| s.* = IndexSlot{ .key = SLOT_EMPTY, .key_kind = .string, .props_idx = 0 };
        return DynObject{
            .prototype = proto,
            .props = props,
            .props_len = 0,
            .props_cap = INITIAL_CAP,
            .index = index,
            .index_cap = INITIAL_CAP * 2,
            .live_count = 0,
            .allocator = allocator,
        };
    }

    fn deinit(self: *DynObject) void {
        self.allocator.free(self.props);
        self.allocator.free(self.index);
        self.props_len = 0;
        self.live_count = 0;
    }

    fn findSlot(self: *const DynObject, kind: KeyKind, key: u64) ?usize {
        if (self.index_cap == 0) return null;
        const h = indexHash(kind, key, self.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({
            i = (i + 1) % self.index_cap;
            iters += 1;
        }) {
            const slot = &self.index[i];
            if (slot.key == SLOT_EMPTY) return null;
            if (slot.key == SLOT_TOMBSTONE) continue;
            if (slot.key == key and slot.key_kind == kind) {
                const prop = &self.props[slot.props_idx];
                if (!prop.present) return null;
                return slot.props_idx;
            }
        }
        return null;
    }

    fn defineProperty(
        self: *DynObject,
        kind: KeyKind,
        key: u64,
        value: f64,
        writable: bool,
        enumerable: bool,
        configurable: bool,
    ) !void {
        // Check for existing live entry.
        if (self.findSlot(kind, key)) |idx| {
            self.props[idx].value = value;
            self.props[idx].writable = writable;
            self.props[idx].enumerable = enumerable;
            self.props[idx].configurable = configurable;
            self.props[idx].is_accessor = false;
            return;
        }
        // Grow props if needed.
        if (self.props_len == self.props_cap) try self.growProps();
        const prop_idx = self.props_len;
        self.props[prop_idx] = Property{
            .key_kind = kind,
            .key = key,
            .value = value,
            .present = true,
            .writable = writable,
            .enumerable = enumerable,
            .configurable = configurable,
        };
        self.props_len += 1;
        self.live_count += 1;
        try self.insertIndex(kind, key, prop_idx);
    }

    fn defineAccessor(
        self: *DynObject,
        kind: KeyKind,
        key: u64,
        getter: f64,
        setter: f64,
        enumerable: bool,
        configurable: bool,
    ) !void {
        if (self.findSlot(kind, key)) |idx| {
            self.props[idx].is_accessor = true;
            self.props[idx].getter = getter;
            self.props[idx].setter = setter;
            self.props[idx].enumerable = enumerable;
            self.props[idx].configurable = configurable;
            return;
        }
        if (self.props_len == self.props_cap) try self.growProps();
        const prop_idx = self.props_len;
        self.props[prop_idx] = Property{
            .key_kind = kind,
            .key = key,
            .value = hyloUndefined(),
            .present = true,
            .writable = false,
            .enumerable = enumerable,
            .configurable = configurable,
            .is_accessor = true,
            .getter = getter,
            .setter = setter,
        };
        self.props_len += 1;
        self.live_count += 1;
        try self.insertIndex(kind, key, prop_idx);
    }

    fn set(self: *DynObject, kind: KeyKind, key: u64, value: f64) !void {
        if (self.findSlot(kind, key)) |idx| {
            // [[Set]] on a non-writable own data property is a no-op in the
            // non-strict native subset. Strict-mode completion remains a
            // separate TypeError frontier.
            if (self.props[idx].writable) self.props[idx].value = value;
            return;
        }
        try self.defineProperty(kind, key, value, true, true, true);
    }

    fn get(self: *const DynObject, kind: KeyKind, key: u64) ?f64 {
        if (self.findSlot(kind, key)) |idx| {
            return self.props[idx].value;
        }
        return null;
    }

    fn delete(self: *DynObject, kind: KeyKind, key: u64) i64 {
        const h = indexHash(kind, key, self.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({
            i = (i + 1) % self.index_cap;
            iters += 1;
        }) {
            const slot = &self.index[i];
            if (slot.key == SLOT_EMPTY) return 1;
            if (slot.key == SLOT_TOMBSTONE) continue;
            if (slot.key == key and slot.key_kind == kind) {
                if (!self.props[slot.props_idx].configurable) return 0;
                self.props[slot.props_idx].present = false;
                slot.key = SLOT_TOMBSTONE;
                if (self.live_count > 0) self.live_count -= 1;
                return 1;
            }
        }
        return 1;
    }

    fn insertIndex(self: *DynObject, kind: KeyKind, key: u64, prop_idx: usize) !void {
        // Grow index if load factor exceeded (> 0.75).
        // live_count was already incremented before calling insertIndex.
        if (self.live_count * 4 > self.index_cap * 3) {
            try self.growIndex();
        }
        const h = indexHash(kind, key, self.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < self.index_cap) : ({
            i = (i + 1) % self.index_cap;
            iters += 1;
        }) {
            const slot = &self.index[i];
            if (slot.key == SLOT_EMPTY or slot.key == SLOT_TOMBSTONE) {
                slot.* = IndexSlot{ .key = key, .key_kind = kind, .props_idx = prop_idx };
                return;
            }
        }
        // Should not happen after grow.
        @panic("hylo_dyn_object: index full after grow");
    }

    fn growProps(self: *DynObject) !void {
        const new_cap = self.props_cap * 2;
        self.props = try self.allocator.realloc(self.props, new_cap);
        self.props_cap = new_cap;
    }

    fn growIndex(self: *DynObject) !void {
        const new_cap = self.index_cap * 2;
        const new_index = try self.allocator.alloc(IndexSlot, new_cap);
        for (new_index) |*s| s.* = IndexSlot{ .key = SLOT_EMPTY, .key_kind = .string, .props_idx = 0 };
        for (self.index) |slot| {
            if (slot.key == SLOT_EMPTY or slot.key == SLOT_TOMBSTONE) continue;
            // Check that the prop is still present.
            if (!self.props[slot.props_idx].present) continue;
            const h = indexHash(slot.key_kind, slot.key, new_cap);
            var i = h;
            while (new_index[i].key != SLOT_EMPTY) i = (i + 1) % new_cap;
            new_index[i] = slot;
        }
        self.allocator.free(self.index);
        self.index = new_index;
        self.index_cap = new_cap;
    }

    /// ES2025 own-keys enumeration order:
    /// 1. Integer-index keys ascending by value
    /// 2. String keys in insertion order
    /// 3. Symbol keys in insertion order
    fn ownKeysCount(self: *const DynObject) i64 {
        // live_count includes private names, which are not own keys at all.
        // ownKeyAt already skips them, so counting live_count here hands
        // Reflect.ownKeys a trailing slot that reads back as undefined.
        var count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present) continue;
            if (prop.key_kind == .private) continue;
            count += 1;
        }
        return @as(i64, @intCast(count));
    }

    /// Return the HyloValue key at position `slot` in enumeration order.
    fn ownKeyAt(self: *const DynObject, slot: i64) f64 {
        const target: usize = @intCast(slot);

        // Count live integer-index and string props.
        var int_count: usize = 0;
        var str_count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present) continue;
            switch (prop.key_kind) {
                .integer_index => int_count += 1,
                .string => str_count += 1,
                // Neither is an own key: a symbol is reported separately and a
                // private name is not a property at all.
                .symbol, .private => {},
            }
        }

        if (target < int_count) {
            // Integer-index phase: find the target-th smallest key.
            // For each live int-index prop, count how many live int-index props have a smaller key.
            for (self.props[0..self.props_len]) |prop_a| {
                if (!prop_a.present or prop_a.key_kind != .integer_index) continue;
                var rank: usize = 0;
                for (self.props[0..self.props_len]) |prop_b| {
                    if (!prop_b.present or prop_b.key_kind != .integer_index) continue;
                    if (prop_b.key < prop_a.key) rank += 1;
                }
                if (rank == target) {
                    const intern_id = hylo_string_map.hylo_str_intern_n_int(
                        "".ptr,
                        0,
                        @intCast(prop_a.key),
                    );
                    return boxString(@intCast(intern_id));
                }
            }
            return hyloUndefined();
        }

        if (target < int_count + str_count) {
            // String phase: insertion order.
            const str_target = target - int_count;
            var pos: usize = 0;
            for (self.props[0..self.props_len]) |prop| {
                if (!prop.present or prop.key_kind != .string) continue;
                if (pos == str_target) return boxString(prop.key);
                pos += 1;
            }
            return hyloUndefined();
        }

        // Symbol phase: insertion order.
        const sym_target = target - int_count - str_count;
        var pos: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present or prop.key_kind != .symbol) continue;
            if (pos == sym_target) return @bitCast(prop.key);
            pos += 1;
        }
        return hyloUndefined();
    }

    /// Object.getOwnPropertyNames order: integer-index String keys ascending,
    /// then the remaining String keys in insertion order. Unlike
    /// [[OwnPropertyKeys]], Symbols are excluded. Property attributes do not
    /// filter this result: non-enumerable own String properties remain present.
    fn ownPropertyNamesCount(self: *const DynObject) i64 {
        var count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (prop.present and prop.key_kind != .symbol and prop.key_kind != .private) count += 1;
        }
        return @as(i64, @intCast(count));
    }

    fn ownPropertyNameAt(self: *const DynObject, slot: i64) f64 {
        const target: usize = @intCast(slot);

        var int_count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (prop.present and prop.key_kind == .integer_index) int_count += 1;
        }

        if (target < int_count) {
            for (self.props[0..self.props_len]) |prop_a| {
                if (!prop_a.present or prop_a.key_kind != .integer_index) continue;
                var rank: usize = 0;
                for (self.props[0..self.props_len]) |prop_b| {
                    if (!prop_b.present or prop_b.key_kind != .integer_index) continue;
                    if (prop_b.key < prop_a.key) rank += 1;
                }
                if (rank == target) {
                    const intern_id = hylo_string_map.hylo_str_intern_n_int(
                        "".ptr,
                        0,
                        @intCast(prop_a.key),
                    );
                    return boxString(@intCast(intern_id));
                }
            }
            return hyloUndefined();
        }

        const str_target = target - int_count;
        var pos: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present or prop.key_kind != .string) continue;
            if (pos == str_target) return boxString(prop.key);
            pos += 1;
        }
        return hyloUndefined();
    }

    /// Object.getOwnPropertySymbols order: own Symbols in insertion order.
    fn ownPropertySymbolsCount(self: *const DynObject) i64 {
        var count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (prop.present and prop.key_kind == .symbol) count += 1;
        }
        return @as(i64, @intCast(count));
    }

    fn ownPropertySymbolAt(self: *const DynObject, slot: i64) f64 {
        const target: usize = @intCast(slot);
        var pos: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present or prop.key_kind != .symbol) continue;
            if (pos == target) return @bitCast(prop.key);
            pos += 1;
        }
        return hyloUndefined();
    }

    /// Own enumerable String keys in the same integer-index/string ordering used
    /// by Object.getOwnPropertyNames, excluding non-enumerable properties.
    fn enumerablePropertyNamesCount(self: *const DynObject) i64 {
        var count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (prop.present and prop.enumerable and prop.key_kind != .symbol and prop.key_kind != .private) count += 1;
        }
        return @as(i64, @intCast(count));
    }

    fn enumerablePropertyNameAt(self: *const DynObject, slot: i64) f64 {
        const target: usize = @intCast(slot);

        var int_count: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (prop.present and prop.enumerable and prop.key_kind == .integer_index) int_count += 1;
        }

        if (target < int_count) {
            for (self.props[0..self.props_len]) |prop_a| {
                if (!prop_a.present or !prop_a.enumerable or prop_a.key_kind != .integer_index) continue;
                var rank: usize = 0;
                for (self.props[0..self.props_len]) |prop_b| {
                    if (!prop_b.present or !prop_b.enumerable or prop_b.key_kind != .integer_index) continue;
                    if (prop_b.key < prop_a.key) rank += 1;
                }
                if (rank == target) {
                    const intern_id = hylo_string_map.hylo_str_intern_n_int(
                        "".ptr,
                        0,
                        @intCast(prop_a.key),
                    );
                    return boxString(@intCast(intern_id));
                }
            }
            return hyloUndefined();
        }

        const str_target = target - int_count;
        var pos: usize = 0;
        for (self.props[0..self.props_len]) |prop| {
            if (!prop.present or !prop.enumerable or prop.key_kind != .string) continue;
            if (pos == str_target) return boxString(prop.key);
            pos += 1;
        }
        return hyloUndefined();
    }
};

// ── Process-global state ───────────────────────────────────────────────────

const MAX_OBJECTS: usize = 1024;
var g_objects: [MAX_OBJECTS]?DynObject = [_]?DynObject{null} ** MAX_OBJECTS;
var g_obj_count: usize = 0;

fn getObj(handle: u64) *DynObject {
    // NO_OWN_PROPERTIES is the handle a receiver gets when ToObject would build
    // a wrapper with no own property. Enumeration reads it as an empty key set;
    // every operation that needs a real object arrives here and halts, rather
    // than writing through a wrapper that does not exist.
    if (handle == NO_OWN_PROPERTIES) {
        @panic("hylo_dyn_object: receiver is not an ordinary object");
    }
    // A String receiver is not on this heap. Enumeration reads its key set off
    // the interned bytes; every other operation would need the wrapper object
    // the band deliberately does not build, so it halts here rather than
    // indexing g_objects with a band value.
    if (isStringReceiver(handle)) {
        @panic("hylo_dyn_object: String receiver has no ordinary object on this heap");
    }
    const idx = @as(usize, @intCast(handle - 1));
    if (idx >= g_obj_count) @panic("hylo_dyn_object: invalid handle");
    return &(g_objects[idx] orelse @panic("hylo_dyn_object: null slot"));
}

// ── C-ABI exports ──────────────────────────────────────────────────────────

pub export fn hylo_dyn_obj_create() u64 {
    if (g_obj_count >= MAX_OBJECTS) @panic("hylo_dyn_obj_create: too many objects");
    const handle = g_obj_count + 1;
    g_objects[g_obj_count] = DynObject.init(std.heap.page_allocator, 0) catch {
        @panic("hylo_dyn_obj_create: out of memory");
    };
    g_obj_count += 1;
    return @as(u64, @intCast(handle));
}

pub export fn hylo_dyn_obj_create_with_proto(proto_handle: u64) u64 {
    if (g_obj_count >= MAX_OBJECTS) @panic("hylo_dyn_obj_create_with_proto: too many objects");
    const handle = g_obj_count + 1;
    g_objects[g_obj_count] = DynObject.init(std.heap.page_allocator, proto_handle) catch {
        @panic("hylo_dyn_obj_create_with_proto: out of memory");
    };
    g_obj_count += 1;
    return @as(u64, @intCast(handle));
}

/// Get a property. Walks prototype chain. Returns HyloValue(undefined) if absent.
pub export fn hylo_dyn_get(obj_handle: u64, key_f64: f64, status: *bool, payload: *f64) f64 {
    const ck = classifyKey(key_f64);
    var cur_handle = obj_handle;
    while (cur_handle != 0) {
        const obj = getObj(cur_handle);
        if (obj.findSlot(ck.kind, ck.raw)) |idx| {
            const prop = obj.props[idx];
            if (!prop.is_accessor) return prop.value;
            // A getter runs against the object the lookup started from, not the
            // prototype the accessor was found on.
            if (isUndefinedValue(prop.getter)) return hyloUndefined();
            const no_args = [_]f64{};
            return hylo_dyn_function.hylo_dyn_call_fn(
                @bitCast(prop.getter),
                boxObject(obj_handle),
                &no_args,
                0,
                status,
                payload,
            );
        }
        cur_handle = obj.prototype;
    }
    return hyloUndefined();
}

/// Get a property from a boxed ordinary-object receiver. This is the only
/// dynamic-method receiver bridge: the tagged receiver is validated and
/// unboxed inside the native substrate, never in a numeric or handle lane.
pub export fn hylo_dyn_get_value(receiver: f64, key_f64: f64, status: *bool, payload: *f64) f64 {
    const bits: u64 = @bitCast(receiver);
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    if ((bits & NAN_MASK) != NAN_TAG or tag != TAG_OBJECT) {
        @panic("hylo_dyn_get_value: receiver is not an ordinary object");
    }
    return hylo_dyn_get(bits & PAYLOAD_MASK, key_f64, status, payload);
}

/// Return a fresh ordinary descriptor snapshot for one own data property.
/// The source object's prototype is deliberately ignored; absent is boxed
/// undefined, while present-undefined is a descriptor object with `value` set
/// to boxed undefined.
pub export fn hylo_dyn_get_own_property_descriptor(obj_handle: u64, key_f64: f64) f64 {
    const ck = classifyKey(key_f64);
    const source = getObj(obj_handle);
    const source_slot = source.findSlot(ck.kind, ck.raw) orelse return hyloUndefined();
    const source_prop = source.props[source_slot];
    const descriptor_handle = hylo_dyn_obj_create();
    const descriptor = getObj(descriptor_handle);
    if (source_prop.is_accessor) {
        // An accessor descriptor carries get and set in place of value and
        // writable; the two shapes are disjoint in ECMAScript.
        descriptor.set(
            .string,
            @intCast(hylo_string_map.hylo_str_intern("get".ptr, 3)),
            source_prop.getter,
        ) catch @panic("hylo_dyn_get_own_property_descriptor: out of memory");
        descriptor.set(
            .string,
            @intCast(hylo_string_map.hylo_str_intern("set".ptr, 3)),
            source_prop.setter,
        ) catch @panic("hylo_dyn_get_own_property_descriptor: out of memory");
    } else {
        descriptor.set(
            .string,
            @intCast(hylo_string_map.hylo_str_intern("value".ptr, 5)),
            source_prop.value,
        ) catch {
            @panic("hylo_dyn_get_own_property_descriptor: out of memory");
        };
        descriptor.set(
            .string,
            @intCast(hylo_string_map.hylo_str_intern("writable".ptr, 8)),
            if (source_prop.writable) boxBool(true) else boxBool(false),
        ) catch @panic("hylo_dyn_get_own_property_descriptor: out of memory");
    }
    descriptor.set(
        .string,
        @intCast(hylo_string_map.hylo_str_intern("enumerable".ptr, 10)),
        if (source_prop.enumerable) boxBool(true) else boxBool(false),
    ) catch @panic("hylo_dyn_get_own_property_descriptor: out of memory");
    descriptor.set(
        .string,
        @intCast(hylo_string_map.hylo_str_intern("configurable".ptr, 12)),
        if (source_prop.configurable) boxBool(true) else boxBool(false),
    ) catch @panic("hylo_dyn_get_own_property_descriptor: out of memory");
    return boxObject(descriptor_handle);
}

/// Set a property. An accessor anywhere on the prototype chain takes the write;
/// otherwise the own property is updated or created.
pub export fn hylo_dyn_set(
    obj_handle: u64,
    key_f64: f64,
    value: f64,
    status: *bool,
    payload: *f64,
) void {
    const ck = classifyKey(key_f64);
    var cur_handle = obj_handle;
    while (cur_handle != 0) {
        const obj = getObj(cur_handle);
        if (obj.findSlot(ck.kind, ck.raw)) |idx| {
            const prop = obj.props[idx];
            if (!prop.is_accessor) break;
            // A setter-less accessor swallows the write outside strict mode;
            // the strict-mode TypeError remains a separate frontier.
            if (isUndefinedValue(prop.setter)) return;
            const one_arg = [_]f64{value};
            _ = hylo_dyn_function.hylo_dyn_call_fn(
                @bitCast(prop.setter),
                boxObject(obj_handle),
                &one_arg,
                1,
                status,
                payload,
            );
            return;
        }
        cur_handle = obj.prototype;
    }
    getObj(obj_handle).set(ck.kind, ck.raw, value) catch {
        @panic("hylo_dyn_set: out of memory");
    };
}

// ── SBBV slot fast path ───────────────────────────────────────────────────
//
// A hoisted props-log index for one constant key on one object. Three facts
// make the memo self-validating, so a stale index is slow and never wrong:
//
//   * `present` catches `delete`, which clears the flag and never compacts the
//     log, so the index keeps naming the property it was resolved for.
//   * `is_accessor` catches `defineAccessor` on the same key, which rewrites
//     the entry in place at the same index.
//   * `writable` catches `defineProperty`, which is the only way a data
//     property stops taking writes.
//
// Nothing else can invalidate an index. `growProps` reallocs the log without
// reordering it, `growIndex` rehashes the index without renumbering props, and
// `defineProperty` only ever appends at `props_len`, so an index issued once
// names the same (kind, key) for the lifetime of the object. Re-adding a
// deleted key appends a new entry -- `findSlot` returns null on `!present` --
// and the stale index reads as absent and falls back.
//
// What is NOT re-checked here is the key: these entry points trust that `slot`
// was resolved from the same constant key and the same object the caller is
// now using. That is a compile-time invariant the frontend guard establishes,
// not a runtime one, and it is the whole saving -- re-deriving the key costs
// most of what the generic path costs.

/// Resolve the props-log index for one own data property, or -1 when the object
/// has no own non-accessor slot for the key. -1 makes every accessor below take
/// the generic path, so an unresolvable key costs one call at the loop header
/// and nothing after it.
pub export fn hylo_dyn_slot(obj_handle: u64, key_f64: f64) i64 {
    // Total, where getObj halts. This runs at a loop header, on a path the
    // generic operation may never reach -- a zero-iteration loop calls it and
    // calls nothing else -- so a receiver this heap does not model must answer
    // "no slot" and leave the diagnostic to the operation that actually runs.
    if (obj_handle == NO_OWN_PROPERTIES) return -1;
    if (isStringReceiver(obj_handle)) return -1;
    const idx_handle = @as(usize, @intCast(obj_handle - 1));
    if (idx_handle >= g_obj_count) return -1;
    if (g_objects[idx_handle] == null) return -1;
    const obj = &(g_objects[idx_handle].?);
    const ck = classifyKey(key_f64);
    const idx = obj.findSlot(ck.kind, ck.raw) orelse return -1;
    if (obj.props[idx].is_accessor) return -1;
    return @intCast(idx);
}

/// Read through a hoisted slot. Falls back to the generic [[Get]] -- prototype
/// walk, accessor call, completion and all -- whenever the memo does not name a
/// live own data property.
pub export fn hylo_dyn_slot_get(
    obj_handle: u64,
    slot: i64,
    key_f64: f64,
    status: *bool,
    payload: *f64,
) f64 {
    if (slot >= 0) {
        const obj = getObj(obj_handle);
        const idx: usize = @intCast(slot);
        if (idx < obj.props_len) {
            const prop = &obj.props[idx];
            if (prop.present and !prop.is_accessor) return prop.value;
        }
    }
    return hylo_dyn_get(obj_handle, key_f64, status, payload);
}

/// Write through a hoisted slot. A present own data property short-circuits the
/// prototype walk in the generic [[Set]] too, so taking the write here is the
/// same operation with the lookup removed -- including the non-strict no-op on
/// a non-writable property.
pub export fn hylo_dyn_slot_set(
    obj_handle: u64,
    slot: i64,
    key_f64: f64,
    value: f64,
    status: *bool,
    payload: *f64,
) void {
    if (slot >= 0) {
        const obj = getObj(obj_handle);
        const idx: usize = @intCast(slot);
        if (idx < obj.props_len) {
            const prop = &obj.props[idx];
            if (prop.present and !prop.is_accessor) {
                if (prop.writable) prop.value = value;
                return;
            }
        }
    }
    hylo_dyn_set(obj_handle, key_f64, value, status, payload);
}

/// Classify a boxed string as a private name. A private name shares the string
/// intern table -- `#x` and `"x"` may have the same intern id -- but lives under
/// a different key kind, so the two never collide and no enumeration reaches the
/// private one.
fn classifyPrivateKey(key_f64: f64) ClassifiedKey {
    const classified = classifyKey(key_f64);
    return .{ .kind = .private, .raw = classified.raw };
}

/// Read a private name from an object. Private names are not inherited, so this
/// does not walk the prototype chain. A private accessor runs its getter against
/// the object the read started from, exactly as an ordinary accessor does.
pub export fn hylo_dyn_private_get(
    obj_handle: u64,
    key_f64: f64,
    status: *bool,
    payload: *f64,
) f64 {
    const ck = classifyPrivateKey(key_f64);
    const obj = getObj(obj_handle);
    if (obj.findSlot(ck.kind, ck.raw)) |idx| {
        const prop = obj.props[idx];
        if (!prop.is_accessor) return prop.value;
        // A private accessor declared set-only reads as undefined. ECMAScript
        // makes that a TypeError; the strict completion is a separate frontier.
        if (isUndefinedValue(prop.getter)) return hyloUndefined();
        const no_args = [_]f64{};
        return hylo_dyn_function.hylo_dyn_call_fn(
            @bitCast(prop.getter),
            boxObject(obj_handle),
            &no_args,
            0,
            status,
            payload,
        );
    }
    return hyloUndefined();
}

/// Install a private name on an object. Used for the per-instance definition a
/// class body performs at construction.
pub export fn hylo_dyn_private_define(obj_handle: u64, key_f64: f64, value: f64) void {
    const ck = classifyPrivateKey(key_f64);
    getObj(obj_handle).defineProperty(ck.kind, ck.raw, value, true, false, false) catch {
        @panic("hylo_dyn_private_define: out of memory");
    };
}

/// Write an existing private name. ECMAScript throws a TypeError when the name is
/// absent; the caller checks with hylo_dyn_private_has first.
pub export fn hylo_dyn_private_set(
    obj_handle: u64,
    key_f64: f64,
    value: f64,
    status: *bool,
    payload: *f64,
) void {
    const ck = classifyPrivateKey(key_f64);
    const obj = getObj(obj_handle);
    if (obj.findSlot(ck.kind, ck.raw)) |idx| {
        const prop = obj.props[idx];
        if (prop.is_accessor) {
            // A getter-only private accessor swallows the write here; the
            // strict-mode TypeError remains a separate frontier.
            if (isUndefinedValue(prop.setter)) return;
            const one_arg = [_]f64{value};
            _ = hylo_dyn_function.hylo_dyn_call_fn(
                @bitCast(prop.setter),
                boxObject(obj_handle),
                &one_arg,
                1,
                status,
                payload,
            );
            return;
        }
        obj.props[idx].value = value;
        return;
    }
    getObj(obj_handle).defineProperty(ck.kind, ck.raw, value, true, false, false) catch {
        @panic("hylo_dyn_private_set: out of memory");
    };
}

/// Install a private accessor. It is never enumerable and never configurable --
/// a private name is not a property, so no descriptor operation reaches it.
pub export fn hylo_dyn_private_define_accessor(
    obj_handle: u64,
    key_f64: f64,
    getter: f64,
    setter: f64,
) void {
    const ck = classifyPrivateKey(key_f64);
    getObj(obj_handle).defineAccessor(ck.kind, ck.raw, getter, setter, false, false) catch {
        @panic("hylo_dyn_private_define_accessor: out of memory");
    };
}

/// The brand check behind `#x in obj`.
pub export fn hylo_dyn_private_has(obj_handle: u64, key_f64: f64) i64 {
    const ck = classifyPrivateKey(key_f64);
    return if (getObj(obj_handle).findSlot(ck.kind, ck.raw) != null) 1 else 0;
}

/// Define an own accessor property with exact attributes. An undefined getter or
/// setter is how ECMAScript spells a write-only or read-only accessor.
pub export fn hylo_dyn_define_accessor(
    obj_handle: u64,
    key_f64: f64,
    getter: f64,
    setter: f64,
    enumerable: i64,
    configurable: i64,
) void {
    const ck = classifyKey(key_f64);
    getObj(obj_handle).defineAccessor(
        ck.kind,
        ck.raw,
        getter,
        setter,
        enumerable != 0,
        configurable != 0,
    ) catch {
        @panic("hylo_dyn_define_accessor: out of memory");
    };
}

/// Define an own data/accessor placeholder property with exact data attributes.
pub export fn hylo_dyn_define_property(
    obj_handle: u64,
    key_f64: f64,
    value: f64,
    writable: i64,
    enumerable: i64,
    configurable: i64,
) void {
    const ck = classifyKey(key_f64);
    const obj = getObj(obj_handle);
    obj.defineProperty(
        ck.kind,
        ck.raw,
        value,
        writable != 0,
        enumerable != 0,
        configurable != 0,
    ) catch {
        @panic("hylo_dyn_define_property: out of memory");
    };
}

/// Delete an own property. Returns 1 for ordinary successful/absent deletes, 0 for non-configurable own properties.
pub export fn hylo_dyn_delete(obj_handle: u64, key_f64: f64) i64 {
    const ck = classifyKey(key_f64);
    return getObj(obj_handle).delete(ck.kind, ck.raw);
}

/// Unwrap a boxed ordinary-object receiver to its handle.
///
/// This is the SBBV guard the reflection entry points below need: a helper that
/// takes its target as a parameter can never be *proven* to hold a dyn-object,
/// so the fact is established here, at run time, on the tag. A receiver this
/// substrate does not model stops the run with a diagnostic rather than being
/// answered as though it had no own properties -- the same choice
/// hylo_dyn_get_value already makes, and for the same reason: a wrong answer
/// about a String's index properties would be worse than an honest halt.
/// Handle standing for "ToObject(receiver) has no own property this substrate
/// can observe". Object handles are 1-indexed, so 0 can never collide with a
/// real one: enumeration reads it as an empty key set, and getObj halts on it.
const NO_OWN_PROPERTIES: u64 = 0;

/// Handle band standing for the String exotic object ToObject would build.
/// Nothing is allocated: a String's own key set is a pure function of its
/// characters, so the band carries the receiver's intern id and the enumeration
/// entry points read the index keys straight off the interned bytes. A wrapper
/// object per loop entry would be an allocation with no state to hold.
/// Object handles are 1-indexed and bounded by MAX_OBJECTS, so the band can
/// never collide with one, and BASE + intern_id stays far below 2^53 -- which
/// is what keeps the round trip exact through the f64 slot the for-in lowering
/// carries the handle in.
const STRING_RECEIVER_BASE: u64 = 1 << 40;

fn isStringReceiver(handle: u64) bool {
    return handle >= STRING_RECEIVER_BASE;
}

fn receiverHandle(receiver: f64, comptime who: []const u8) u64 {
    const bits: u64 = @bitCast(receiver);
    if ((bits & NAN_MASK) != NAN_TAG) {
        // An untagged f64 is a Number -- and is also, bit for bit, the arena
        // handle a static record or array leaks across the HyloValue ABI. Until
        // that boxing lands the two are indistinguishable, so answering "no
        // keys" here would silently mis-enumerate every object. Halt instead.
        @panic(who ++ ": receiver is not an ordinary object");
    }
    return switch ((bits >> TAG_SHIFT) & TAG_MASK) {
        TAG_OBJECT => bits & PAYLOAD_MASK,
        // ToObject of a Boolean is a wrapper with no own property; a function
        // value in this substrate carries no property store, and `length` and
        // `name` are non-enumerable anyway; and for-in over null or undefined
        // is specified to iterate zero times. "No keys" is the ECMAScript
        // answer for all four, not a guess.
        TAG_BOOL, TAG_NULL, TAG_UNDEFINED, TAG_FUNCTION => NO_OWN_PROPERTIES,
        // A String's own properties are its index keys below the length plus
        // a non-enumerable `length`, and both are a function of the interned
        // bytes. The receiver therefore keeps its intern id in the reserved
        // band above; stringIndexCount is where the UTF-16 length constraint
        // that makes that sound is enforced.
        TAG_STRING => STRING_RECEIVER_BASE + (bits & PAYLOAD_MASK),
        TAG_ARRAY => @panic(who ++ ": receiver is not an ordinary object"),
        else => @panic(who ++ ": receiver is not an ordinary object"),
    };
}

/// Unwrap a boxed receiver to its handle, as an f64 the IR can carry in a
/// target slot. Enumeration takes its object as a lowered expression rather
/// than through an intrinsic call, so the guard has to be available as a value.
pub export fn hylo_dyn_receiver_handle(receiver: f64) f64 {
    return @floatFromInt(receiverHandle(receiver, "hylo_dyn_receiver_handle"));
}

/// The number of own index properties on the String exotic object ToObject
/// would build: one per UTF-16 code unit. The interned bytes are UTF-8, so the
/// byte count is the code-unit count only while every byte is ASCII. That is
/// the same constraint stringHasOwn enforces and for the same reason -- a
/// non-ASCII string would otherwise enumerate the wrong number of keys.
fn stringIndexCount(intern_id: u64) u64 {
    const bytes = hylo_string_map.internedBytes(intern_id) orelse
        @panic("hylo_dyn_object: string receiver has no interned bytes");
    for (bytes) |byte| {
        if (byte >= 0x80) {
            @panic("hylo_dyn_object: non-ASCII string receiver has no UTF-16 length here");
        }
    }
    return @intCast(bytes.len);
}

/// OrdinaryHasOwnProperty against the String exotic object ToObject would build.
/// Its own properties are the canonical index keys below the length plus a
/// `length`. The interned bytes are UTF-8; a non-ASCII string has a UTF-16
/// length this table does not carry, so it halts rather than answering from a
/// byte count.
fn stringHasOwn(intern_id: u64, key_f64: f64) i64 {
    const bytes = hylo_string_map.internedBytes(intern_id) orelse
        @panic("hylo_dyn_has_own_value: string receiver has no interned bytes");
    for (bytes) |byte| {
        if (byte >= 0x80) {
            @panic("hylo_dyn_has_own_value: non-ASCII string receiver has no UTF-16 length here");
        }
    }
    const ck = classifyKey(key_f64);
    if (ck.kind == .integer_index) {
        return if (ck.raw < @as(u64, bytes.len)) 1 else 0;
    }
    if (ck.kind == .string) {
        const key_bytes = hylo_string_map.internedBytes(ck.raw) orelse return 0;
        return if (std.mem.eql(u8, key_bytes, "length")) 1 else 0;
    }
    return 0;
}

/// OrdinaryHasOwnProperty against a function value.
///
/// Every ECMAScript function object has own `length` and own `name`, whatever
/// its kind and whatever this substrate stores, so hasOwn is true for those two
/// without the callable registry knowing either value -- presence is the only
/// question asked here. `prototype` is the one key that genuinely varies:
/// a function declaration and a generator have it, an arrow function, a method
/// and an async function do not, and hylo_dyn_function.zig records no function
/// kind, so it keeps an honest halt. Every other key is false, and that is a
/// fact about this substrate rather than a guess: a function value has no
/// property store, and the write that would give it one halts in getObj first.
fn functionHasOwn(key_f64: f64) i64 {
    const ck = classifyKey(key_f64);
    if (ck.kind != .string) return 0;
    const key_bytes = hylo_string_map.internedBytes(ck.raw) orelse return 0;
    if (std.mem.eql(u8, key_bytes, "length")) return 1;
    if (std.mem.eql(u8, key_bytes, "name")) return 1;
    if (std.mem.eql(u8, key_bytes, "prototype")) {
        @panic("hylo_dyn_has_own_value: function `prototype` is own for some function kinds and absent for others");
    }
    return 0;
}

/// OrdinaryHasOwnProperty against a boxed receiver.
///
/// Object.hasOwn ToObject-coerces its target, so a receiver whose wrapper has no
/// own property answers false rather than halting. Null and undefined keep the
/// halt: ToObject throws a TypeError on them and this substrate has no throw, so
/// a silent false would be a wrong answer.
pub export fn hylo_dyn_has_own_value(receiver: f64, key_f64: f64) i64 {
    const bits: u64 = @bitCast(receiver);
    if ((bits & NAN_MASK) == NAN_TAG) {
        switch ((bits >> TAG_SHIFT) & TAG_MASK) {
            TAG_BOOL => return 0,
            TAG_STRING => return stringHasOwn(bits & PAYLOAD_MASK, key_f64),
            TAG_FUNCTION => return functionHasOwn(key_f64),
            TAG_NULL, TAG_UNDEFINED => @panic(
                "hylo_dyn_has_own_value: Object.hasOwn(null/undefined) throws a TypeError",
            ),
            else => {},
        }
    }
    return hylo_dyn_has_own(receiverHandle(receiver, "hylo_dyn_has_own_value"), key_f64);
}

/// [[Delete]] against a boxed receiver.
pub export fn hylo_dyn_delete_value(receiver: f64, key_f64: f64) i64 {
    return hylo_dyn_delete(receiverHandle(receiver, "hylo_dyn_delete_value"), key_f64);
}

/// [[GetOwnProperty]] snapshot against a boxed receiver.
pub export fn hylo_dyn_get_own_property_descriptor_value(receiver: f64, key_f64: f64) f64 {
    return hylo_dyn_get_own_property_descriptor(
        receiverHandle(receiver, "hylo_dyn_get_own_property_descriptor_value"),
        key_f64,
    );
}

/// Test property existence. Walks prototype chain. Returns 1 (true) or 0 (false).
/// Note: `has` returns true even if the stored value is undefined (HyloValue).
pub export fn hylo_dyn_has(obj_handle: u64, key_f64: f64) i64 {
    const ck = classifyKey(key_f64);
    var cur_handle = obj_handle;
    while (cur_handle != 0) {
        const obj = getObj(cur_handle);
        const h = indexHash(ck.kind, ck.raw, obj.index_cap);
        var i = h;
        var iters: usize = 0;
        while (iters < obj.index_cap) : ({
            i = (i + 1) % obj.index_cap;
            iters += 1;
        }) {
            const slot = &obj.index[i];
            if (slot.key == SLOT_EMPTY) break;
            if (slot.key == SLOT_TOMBSTONE) continue;
            if (slot.key == ck.raw and slot.key_kind == ck.kind) {
                if (obj.props[slot.props_idx].present) return 1;
                break;
            }
        }
        cur_handle = obj.prototype;
    }
    return 0;
}

/// Test own-property existence only. This deliberately does not walk the
/// prototype chain, matching Object.hasOwn / ordinary [[HasOwnProperty]].
/// Presence is independent of the stored value, including undefined.
pub export fn hylo_dyn_has_own(obj_handle: u64, key_f64: f64) i64 {
    const ck = classifyKey(key_f64);
    return if (getObj(obj_handle).findSlot(ck.kind, ck.raw) != null) 1 else 0;
}

pub export fn hylo_dyn_own_keys_count(obj_handle: u64) i64 {
    return getObj(obj_handle).ownKeysCount();
}

pub export fn hylo_dyn_own_keys_get(obj_handle: u64, slot: i64) f64 {
    return getObj(obj_handle).ownKeyAt(slot);
}

/// Return the number of own String keys visible to Object.getOwnPropertyNames.
/// This includes non-enumerable keys and excludes Symbols.
pub export fn hylo_dyn_own_property_names_count(obj_handle: u64) i64 {
    return getObj(obj_handle).ownPropertyNamesCount();
}

/// Return an own String key in Object.getOwnPropertyNames order.
pub export fn hylo_dyn_own_property_names_get(obj_handle: u64, slot: i64) f64 {
    return getObj(obj_handle).ownPropertyNameAt(slot);
}

/// Return the number of own Symbol keys visible to Object.getOwnPropertySymbols.
pub export fn hylo_dyn_own_property_symbols_count(obj_handle: u64) i64 {
    return getObj(obj_handle).ownPropertySymbolsCount();
}

/// Return an own Symbol key in Object.getOwnPropertySymbols insertion order.
pub export fn hylo_dyn_own_property_symbols_get(obj_handle: u64, slot: i64) f64 {
    return getObj(obj_handle).ownPropertySymbolAt(slot);
}

/// Return the number of own enumerable String keys visible to for-in's current
/// dyn-object S3 fallback. Symbols and non-enumerable properties are excluded.
pub export fn hylo_dyn_enumerable_property_names_count(obj_handle: u64) i64 {
    // for-in over a boolean, null, undefined or function receiver iterates zero
    // times. That is an empty key set, not an error.
    if (obj_handle == NO_OWN_PROPERTIES) return 0;
    // A String enumerates its own index keys. `length` is non-enumerable, so it
    // is deliberately absent from this count.
    if (isStringReceiver(obj_handle)) {
        return @intCast(stringIndexCount(obj_handle - STRING_RECEIVER_BASE));
    }
    return getObj(obj_handle).enumerablePropertyNamesCount();
}

/// Return an own enumerable String key in integer-index/string order.
pub export fn hylo_dyn_enumerable_property_names_get(obj_handle: u64, slot: i64) f64 {
    if (isStringReceiver(obj_handle)) {
        const count = stringIndexCount(obj_handle - STRING_RECEIVER_BASE);
        if (slot < 0 or @as(u64, @intCast(slot)) >= count) return hyloUndefined();
        // A for-in key is a String, and the canonical index string is what the
        // spec names. Interning is idempotent, so a loop over the same receiver
        // reuses one intern entry per index instead of allocating per step.
        var buf: [24]u8 = undefined;
        const text = std.fmt.bufPrint(&buf, "{d}", .{slot}) catch {
            @panic("hylo_dyn_enumerable_property_names_get: index key format overflow");
        };
        return boxString(@intCast(hylo_string_map.hylo_str_intern(text.ptr, text.len)));
    }
    return getObj(obj_handle).enumerablePropertyNameAt(slot);
}

/// Reset all objects between repeat-mode runs.
pub export fn hylo_dyn_reset_all() void {
    var i: usize = 0;
    while (i < g_obj_count) : (i += 1) {
        if (g_objects[i]) |*obj| obj.deinit();
        g_objects[i] = null;
    }
    g_obj_count = 0;
}

// ── Tests ──────────────────────────────────────────────────────────────────

// Test-only completion-discarding wrappers.
fn testGet(handle: u64, key: f64) f64 {
    var status = false;
    var payload: f64 = 0;
    return hylo_dyn_get(handle, key, &status, &payload);
}

fn testGetValue(receiver: f64, key: f64) f64 {
    var status = false;
    var payload: f64 = 0;
    return hylo_dyn_get_value(receiver, key, &status, &payload);
}

fn testSet(handle: u64, key: f64, value: f64) void {
    var status = false;
    var payload: f64 = 0;
    hylo_dyn_set(handle, key, value, &status, &payload);
}

fn testSlotGet(handle: u64, slot: i64, key: f64) f64 {
    var status = false;
    var payload: f64 = 0;
    return hylo_dyn_slot_get(handle, slot, key, &status, &payload);
}

fn testSlotSet(handle: u64, slot: i64, key: f64, value: f64) void {
    var status = false;
    var payload: f64 = 0;
    hylo_dyn_slot_set(handle, slot, key, value, &status, &payload);
}

test "a hoisted slot reads and writes the same property the generic path does" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(11);
    testSet(handle, key, 1.0);
    const slot = hylo_dyn_slot(handle, key);
    try std.testing.expect(slot >= 0);
    try std.testing.expectEqual(@as(f64, 1.0), testSlotGet(handle, slot, key));
    testSlotSet(handle, slot, key, 2.0);
    try std.testing.expectEqual(@as(f64, 2.0), testSlotGet(handle, slot, key));
    try std.testing.expectEqual(@as(f64, 2.0), testGet(handle, key));
    hylo_dyn_reset_all();
}

test "an unresolvable key answers -1 and every slot accessor falls back" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(12);
    try std.testing.expectEqual(@as(i64, -1), hylo_dyn_slot(handle, key));
    // -1 must still read and write correctly, through the generic path.
    const undef_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(undef_bits, @as(u64, @bitCast(testSlotGet(handle, -1, key))));
    testSlotSet(handle, -1, key, 7.0);
    try std.testing.expectEqual(@as(f64, 7.0), testGet(handle, key));
    hylo_dyn_reset_all();
}

test "adding keys after a slot is hoisted does not move it, even across a props realloc" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(20);
    testSet(handle, key, 5.0);
    const slot = hylo_dyn_slot(handle, key);
    // INITIAL_CAP is 16; 64 more keys forces several growProps reallocs and at
    // least one growIndex rehash.
    var i: u64 = 0;
    while (i < 64) : (i += 1) {
        testSet(handle, boxString(100 + i), @floatFromInt(i));
    }
    try std.testing.expectEqual(@as(f64, 5.0), testSlotGet(handle, slot, key));
    testSlotSet(handle, slot, key, 6.0);
    try std.testing.expectEqual(@as(f64, 6.0), testGet(handle, key));
    hylo_dyn_reset_all();
}

test "deleting through a hoisted slot leaves it stale-but-correct" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(21);
    testSet(handle, key, 3.0);
    const slot = hylo_dyn_slot(handle, key);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_delete(handle, key));
    // The read falls back and answers absent, not the value still sitting in
    // the log entry.
    const undef_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(undef_bits, @as(u64, @bitCast(testSlotGet(handle, slot, key))));
    // The write falls back and re-creates the property as a fresh log entry,
    // which the stale index does not name.
    testSlotSet(handle, slot, key, 9.0);
    try std.testing.expectEqual(@as(f64, 9.0), testGet(handle, key));
    try std.testing.expect(hylo_dyn_slot(handle, key) != slot);
    hylo_dyn_reset_all();
}

test "an accessor installed over a hoisted slot takes the read and the write" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(22);
    testSet(handle, key, 4.0);
    const slot = hylo_dyn_slot(handle, key);
    // A setter-less, getter-less accessor: the read answers undefined and the
    // write is swallowed. Both are observable only if the memo yields.
    getObj(handle).defineAccessor(.string, 22, hyloUndefined(), hyloUndefined(), true, true) catch unreachable;
    const undef_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(undef_bits, @as(u64, @bitCast(testSlotGet(handle, slot, key))));
    testSlotSet(handle, slot, key, 8.0);
    try std.testing.expectEqual(undef_bits, @as(u64, @bitCast(testGet(handle, key))));
    hylo_dyn_reset_all();
}

test "a non-writable property refuses a slot write exactly as the generic path does" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(23);
    testSet(handle, key, 10.0);
    const slot = hylo_dyn_slot(handle, key);
    hylo_dyn_define_property(handle, key, 10.0, 0, 1, 1);
    testSlotSet(handle, slot, key, 11.0);
    try std.testing.expectEqual(@as(f64, 10.0), testGet(handle, key));
    hylo_dyn_reset_all();
}

test "a hoisted slot never reads a prototype property in place of an own one" {
    hylo_dyn_reset_all();
    const proto = hylo_dyn_obj_create();
    const key = boxString(24);
    testSet(proto, key, 100.0);
    const child = hylo_dyn_obj_create_with_proto(proto);
    // No own property yet: the slot is unresolvable and the read walks up.
    try std.testing.expectEqual(@as(i64, -1), hylo_dyn_slot(child, key));
    try std.testing.expectEqual(@as(f64, 100.0), testSlotGet(child, -1, key));
    // An own property shadows it, and the slot then names the own entry.
    testSet(child, key, 200.0);
    const slot = hylo_dyn_slot(child, key);
    try std.testing.expect(slot >= 0);
    try std.testing.expectEqual(@as(f64, 200.0), testSlotGet(child, slot, key));
    try std.testing.expectEqual(@as(f64, 100.0), testGet(proto, key));
    hylo_dyn_reset_all();
}

test "has returns true for present-undefined" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    // Store HyloValue(undefined) as a value — present=true, value=hyloUndefined().
    const key = boxString(42); // TAG_STRING, intern_id=42
    testSet(handle, key, hyloUndefined());
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has(handle, key));
    // get returns the stored undefined value.
    const v = testGet(handle, key);
    const v_bits: u64 = @bitCast(v);
    const expected_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(expected_bits, v_bits);
    hylo_dyn_reset_all();
}

test "get on absent key returns undefined HyloValue" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const absent_key = boxString(999);
    const result = testGet(handle, absent_key);
    const result_bits: u64 = @bitCast(result);
    const undef_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(undef_bits, result_bits);
    hylo_dyn_reset_all();
}

test "boxed object receiver reads through the generic property bridge" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(73);
    testSet(handle, key, 41.0);
    const receiver_bits = NAN_TAG | (TAG_OBJECT << TAG_SHIFT) | handle;
    const receiver: f64 = @bitCast(receiver_bits);
    try std.testing.expectEqual(@as(f64, 41.0), testGetValue(receiver, key));
    hylo_dyn_reset_all();
}

test "deletion marks absent, has returns false" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(7);
    testSet(handle, key, 42.0);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has(handle, key));
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_delete(handle, key));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_has(handle, key));
    const v_bits: u64 = @bitCast(testGet(handle, key));
    const undef_bits: u64 = @bitCast(hyloUndefined());
    try std.testing.expectEqual(undef_bits, v_bits);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_delete(handle, key));
    hylo_dyn_reset_all();
}

test "has_own ignores a property supplied only by the prototype" {
    hylo_dyn_reset_all();
    const parent = hylo_dyn_obj_create();
    const key = boxString(8);
    testSet(parent, key, 42.0);
    const child = hylo_dyn_obj_create_with_proto(parent);

    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has(child, key));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_has_own(child, key));

    testSet(child, key, 99.0);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has_own(child, key));
    hylo_dyn_reset_all();
}

test "has_own returns true for a present undefined-valued property" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(9);
    testSet(handle, key, hyloUndefined());

    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has_own(handle, key));
    hylo_dyn_reset_all();
}

test "has_own returns false after a successful deletion" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = boxString(10);
    testSet(handle, key, 1.0);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has_own(handle, key));
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_delete(handle, key));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_has_own(handle, key));
    hylo_dyn_reset_all();
}

test "string keys preserve insertion order in own_keys" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    // Insert 3 string keys in order: intern IDs 10, 20, 30.
    testSet(handle, boxString(10), 100.0);
    testSet(handle, boxString(20), 200.0);
    testSet(handle, boxString(30), 300.0);
    try std.testing.expectEqual(@as(i64, 3), hylo_dyn_own_keys_count(handle));
    // Enumeration order: string keys in insertion order → IDs 10, 20, 30.
    const k0_bits: u64 = @bitCast(hylo_dyn_own_keys_get(handle, 0));
    const k1_bits: u64 = @bitCast(hylo_dyn_own_keys_get(handle, 1));
    const k2_bits: u64 = @bitCast(hylo_dyn_own_keys_get(handle, 2));
    const exp0_bits: u64 = @bitCast(boxString(10));
    const exp1_bits: u64 = @bitCast(boxString(20));
    const exp2_bits: u64 = @bitCast(boxString(30));
    try std.testing.expectEqual(exp0_bits, k0_bits);
    try std.testing.expectEqual(exp1_bits, k1_bits);
    try std.testing.expectEqual(exp2_bits, k2_bits);
    hylo_dyn_reset_all();
}

test "array-index strings enumerate numerically before ordinary strings" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const two = hylo_string_map.hylo_str_intern("2".ptr, 1);
    const ten = hylo_string_map.hylo_str_intern("10".ptr, 2);
    const one = hylo_string_map.hylo_str_intern("1".ptr, 1);
    const ordinary = hylo_string_map.hylo_str_intern("x".ptr, 1);
    testSet(handle, boxString(@intCast(two)), 2.0);
    testSet(handle, boxString(@intCast(ten)), 10.0);
    testSet(handle, boxString(@intCast(one)), 1.0);
    testSet(handle, boxString(@intCast(ordinary)), 99.0);
    try std.testing.expectEqual(@as(i64, 4), hylo_dyn_own_keys_count(handle));
    const expected = [_]f64{
        boxString(@intCast(one)),
        boxString(@intCast(two)),
        boxString(@intCast(ten)),
        boxString(@intCast(ordinary)),
    };
    for (expected, 0..) |key, index| {
        const actual: u64 = @bitCast(hylo_dyn_own_keys_get(handle, @intCast(index)));
        try std.testing.expectEqual(@as(u64, @bitCast(key)), actual);
    }
    hylo_dyn_reset_all();
}

test "own property names excludes symbols but retains non-enumerable and non-configurable strings" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const ten = hylo_string_map.hylo_str_intern("10".ptr, 2);
    const two = hylo_string_map.hylo_str_intern("2".ptr, 1);
    const removed = hylo_string_map.hylo_str_intern("removed".ptr, 7);
    const hidden = hylo_string_map.hylo_str_intern("hidden".ptr, 6);
    const locked = hylo_string_map.hylo_str_intern("locked".ptr, 6);
    testSet(handle, boxString(@intCast(ten)), 10.0);
    testSet(handle, boxString(@intCast(removed)), 1.0);
    testSet(handle, boxString(@intCast(two)), 2.0);
    testSet(handle, boxString(@intCast(hidden)), 3.0);
    // A non-enumerable own String property still belongs in
    // Object.getOwnPropertyNames.
    const hidden_slot = getObj(handle).findSlot(.string, @intCast(hidden)).?;
    getObj(handle).props[hidden_slot].enumerable = false;
    hylo_dyn_define_property(handle, boxString(@intCast(locked)), 4.0, 0, 0, 0);
    // A Symbol belongs to Reflect.ownKeys but not getOwnPropertyNames.
    const symbol_bits = NAN_TAG | (@as(u64, 0b111) << TAG_SHIFT) | 7;
    const symbol: f64 = @bitCast(symbol_bits);
    testSet(handle, symbol, 5.0);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_delete(handle, boxString(@intCast(removed))));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_delete(handle, boxString(@intCast(locked))));

    try std.testing.expectEqual(@as(i64, 4), hylo_dyn_own_property_names_count(handle));
    const expected = [_]f64{
        boxString(@intCast(two)),
        boxString(@intCast(ten)),
        boxString(@intCast(hidden)),
        boxString(@intCast(locked)),
    };
    for (expected, 0..) |key, index| {
        const actual: u64 = @bitCast(hylo_dyn_own_property_names_get(handle, @intCast(index)));
        try std.testing.expectEqual(@as(u64, @bitCast(key)), actual);
    }
    hylo_dyn_reset_all();
}

test "own property symbols returns only symbols in insertion order" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const alpha = hylo_string_map.hylo_str_intern("alpha".ptr, 5);
    const first_bits = NAN_TAG | (@as(u64, 0b111) << TAG_SHIFT) | 101;
    const second_bits = NAN_TAG | (@as(u64, 0b111) << TAG_SHIFT) | 202;
    const first: f64 = @bitCast(first_bits);
    const second: f64 = @bitCast(second_bits);

    testSet(handle, boxString(@intCast(alpha)), 1.0);
    testSet(handle, first, 2.0);
    testSet(handle, second, 3.0);

    try std.testing.expectEqual(@as(i64, 2), hylo_dyn_own_property_symbols_count(handle));
    try std.testing.expectEqual(
        first_bits,
        @as(u64, @bitCast(hylo_dyn_own_property_symbols_get(handle, 0))),
    );
    try std.testing.expectEqual(
        second_bits,
        @as(u64, @bitCast(hylo_dyn_own_property_symbols_get(handle, 1))),
    );
    hylo_dyn_reset_all();
}

test "enumerable property names exclude non-enumerable strings" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const ten = hylo_string_map.hylo_str_intern("10".ptr, 2);
    const two = hylo_string_map.hylo_str_intern("2".ptr, 1);
    const hidden = hylo_string_map.hylo_str_intern("hidden".ptr, 6);
    const locked = hylo_string_map.hylo_str_intern("locked".ptr, 6);
    testSet(handle, boxString(@intCast(ten)), 10.0);
    testSet(handle, boxString(@intCast(two)), 2.0);
    testSet(handle, boxString(@intCast(hidden)), 3.0);
    const hidden_slot = getObj(handle).findSlot(.string, @intCast(hidden)).?;
    getObj(handle).props[hidden_slot].enumerable = false;
    hylo_dyn_define_property(handle, boxString(@intCast(locked)), 4.0, 1, 0, 1);

    try std.testing.expectEqual(@as(i64, 2), hylo_dyn_enumerable_property_names_count(handle));
    const expected = [_]f64{
        boxString(@intCast(two)),
        boxString(@intCast(ten)),
    };
    for (expected, 0..) |key, index| {
        const actual: u64 = @bitCast(hylo_dyn_enumerable_property_names_get(handle, @intCast(index)));
        try std.testing.expectEqual(@as(u64, @bitCast(key)), actual);
    }
    hylo_dyn_reset_all();
}

test "defineProperty stores data attributes and non-strict set honors writable" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const key = hylo_string_map.hylo_str_intern("locked".ptr, 6);
    hylo_dyn_define_property(handle, boxString(@intCast(key)), 1.0, 0, 0, 0);
    const slot = getObj(handle).findSlot(.string, @intCast(key)).?;
    try std.testing.expect(!getObj(handle).props[slot].writable);
    try std.testing.expect(!getObj(handle).props[slot].enumerable);
    try std.testing.expect(!getObj(handle).props[slot].configurable);
    testSet(handle, boxString(@intCast(key)), 2.0);
    try std.testing.expectEqual(@as(f64, 1.0), testGet(handle, boxString(@intCast(key))));
    hylo_dyn_reset_all();
}

test "own property descriptor snapshots data fields without prototype lookup or aliasing" {
    hylo_dyn_reset_all();
    const source = hylo_dyn_obj_create();
    const key = hylo_string_map.hylo_str_intern("answer".ptr, 6);
    hylo_dyn_define_property(source, boxString(@intCast(key)), 41.0, 1, 0, 0);
    const descriptor_value = hylo_dyn_get_own_property_descriptor(source, boxString(@intCast(key)));
    const descriptor_bits: u64 = @bitCast(descriptor_value);
    const descriptor_handle = descriptor_bits & PAYLOAD_MASK;
    try std.testing.expect(descriptor_handle != source);
    const value_key = hylo_string_map.hylo_str_intern("value".ptr, 5);
    const writable_key = hylo_string_map.hylo_str_intern("writable".ptr, 8);
    const enumerable_key = hylo_string_map.hylo_str_intern("enumerable".ptr, 10);
    const configurable_key = hylo_string_map.hylo_str_intern("configurable".ptr, 12);
    try std.testing.expectEqual(@as(f64, 41.0), testGet(descriptor_handle, boxString(@intCast(value_key))));
    try std.testing.expectEqual(@as(u64, @bitCast(boxBool(true))), @as(u64, @bitCast(testGet(descriptor_handle, boxString(@intCast(writable_key))))));
    try std.testing.expectEqual(@as(u64, @bitCast(boxBool(false))), @as(u64, @bitCast(testGet(descriptor_handle, boxString(@intCast(enumerable_key))))));
    try std.testing.expectEqual(@as(u64, @bitCast(boxBool(false))), @as(u64, @bitCast(testGet(descriptor_handle, boxString(@intCast(configurable_key))))));
    testSet(descriptor_handle, boxString(@intCast(value_key)), 99.0);
    try std.testing.expectEqual(@as(f64, 41.0), testGet(source, boxString(@intCast(key))));
    const missing = hylo_dyn_get_own_property_descriptor(source, boxString(@intCast(value_key)));
    try std.testing.expectEqual(@as(u64, @bitCast(hyloUndefined())), @as(u64, @bitCast(missing)));
    hylo_dyn_reset_all();
}

test "prototype chain: get falls through to prototype" {
    hylo_dyn_reset_all();
    const parent = hylo_dyn_obj_create();
    const proto_key = boxString(1);
    testSet(parent, proto_key, 777.0);
    const child = hylo_dyn_obj_create_with_proto(parent);
    // Child does not own proto_key; must fall through to parent.
    try std.testing.expectEqual(@as(f64, 777.0), testGet(child, proto_key));
    // Own key on child shadows parent.
    testSet(child, proto_key, 888.0);
    try std.testing.expectEqual(@as(f64, 888.0), testGet(child, proto_key));
    hylo_dyn_reset_all();
}

test "prototype chain: has falls through to prototype" {
    hylo_dyn_reset_all();
    const parent = hylo_dyn_obj_create();
    const proto_key = boxString(1);
    testSet(parent, proto_key, 777.0);
    const child = hylo_dyn_obj_create_with_proto(parent);
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_has(child, proto_key));
    _ = hylo_dyn_delete(parent, proto_key);
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_has(child, proto_key));
    hylo_dyn_reset_all();
}

test "a private accessor is reachable only through the private key kind" {
    hylo_dyn_reset_all();
    const handle = hylo_dyn_obj_create();
    const x = hylo_string_map.hylo_str_intern("x".ptr, 1);
    // A same-spelled ordinary property must not collide with the private one.
    testSet(handle, boxString(@intCast(x)), 7.0);
    hylo_dyn_private_define_accessor(
        handle,
        boxString(@intCast(x)),
        hyloUndefined(),
        hyloUndefined(),
    );

    // No enumeration phase reaches a private name, accessor or not.
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_own_property_names_count(handle));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_own_property_symbols_count(handle));
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_own_keys_count(handle));

    // The ordinary property is untouched by the private accessor of the same
    // spelling, and a getter-less private accessor reads as undefined.
    var status = false;
    var payload: f64 = 0;
    try std.testing.expectEqual(
        @as(u64, @bitCast(@as(f64, 7.0))),
        @as(u64, @bitCast(hylo_dyn_get(handle, boxString(@intCast(x)), &status, &payload))),
    );
    try std.testing.expect(isUndefinedValue(
        hylo_dyn_private_get(handle, boxString(@intCast(x)), &status, &payload),
    ));
    try std.testing.expectEqual(
        @as(i64, 1),
        hylo_dyn_private_has(handle, boxString(@intCast(x))),
    );

    // A setter-less private accessor swallows the write rather than shadowing
    // it with a data property, which would make it enumerable on the next read.
    hylo_dyn_private_set(handle, boxString(@intCast(x)), 9.0, &status, &payload);
    try std.testing.expect(isUndefinedValue(
        hylo_dyn_private_get(handle, boxString(@intCast(x)), &status, &payload),
    ));
    try std.testing.expectEqual(@as(i64, 1), hylo_dyn_own_property_names_count(handle));
    hylo_dyn_reset_all();
}

test "a String receiver enumerates its own index keys without an object" {
    hylo_dyn_reset_all();
    const abc = hylo_string_map.hylo_str_intern("abc".ptr, 3);
    const handle: u64 = @intFromFloat(hylo_dyn_receiver_handle(boxString(@intCast(abc))));
    // Nothing was put on the dyn-object heap to answer this.
    try std.testing.expectEqual(@as(usize, 0), g_obj_count);
    try std.testing.expectEqual(@as(i64, 3), hylo_dyn_enumerable_property_names_count(handle));

    const zero = hylo_string_map.hylo_str_intern("0".ptr, 1);
    const one = hylo_string_map.hylo_str_intern("1".ptr, 1);
    const two = hylo_string_map.hylo_str_intern("2".ptr, 1);
    const expected = [_]f64{
        boxString(@intCast(zero)),
        boxString(@intCast(one)),
        boxString(@intCast(two)),
    };
    for (expected, 0..) |key, index| {
        const actual: u64 = @bitCast(hylo_dyn_enumerable_property_names_get(handle, @intCast(index)));
        try std.testing.expectEqual(@as(u64, @bitCast(key)), actual);
    }

    // `length` is an own property but a non-enumerable one, so hasOwn reports
    // it and the key set above does not.
    const length = hylo_string_map.hylo_str_intern("length".ptr, 6);
    try std.testing.expectEqual(
        @as(i64, 1),
        hylo_dyn_has_own_value(boxString(@intCast(abc)), boxString(@intCast(length))),
    );
    hylo_dyn_reset_all();
}

test "an empty String receiver enumerates nothing" {
    hylo_dyn_reset_all();
    const empty = hylo_string_map.hylo_str_intern("".ptr, 0);
    const handle: u64 = @intFromFloat(hylo_dyn_receiver_handle(boxString(@intCast(empty))));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_enumerable_property_names_count(handle));
    hylo_dyn_reset_all();
}

test "a function value has own length and name, enumerates neither" {
    hylo_dyn_reset_all();
    // functionHasOwn asks only about the key, so the payload never has to name
    // a live callable.
    const callable: f64 = @bitCast(NAN_TAG | (TAG_FUNCTION << TAG_SHIFT) | 1);
    const length = hylo_string_map.hylo_str_intern("length".ptr, 6);
    const name = hylo_string_map.hylo_str_intern("name".ptr, 4);
    const other = hylo_string_map.hylo_str_intern("a".ptr, 1);
    try std.testing.expectEqual(
        @as(i64, 1),
        hylo_dyn_has_own_value(callable, boxString(@intCast(length))),
    );
    try std.testing.expectEqual(
        @as(i64, 1),
        hylo_dyn_has_own_value(callable, boxString(@intCast(name))),
    );
    try std.testing.expectEqual(
        @as(i64, 0),
        hylo_dyn_has_own_value(callable, boxString(@intCast(other))),
    );
    // Both are non-enumerable, so for-in over a function still iterates zero
    // times.
    const fn_handle: u64 = @intFromFloat(hylo_dyn_receiver_handle(callable));
    try std.testing.expectEqual(@as(i64, 0), hylo_dyn_enumerable_property_names_count(fn_handle));
    hylo_dyn_reset_all();
}
