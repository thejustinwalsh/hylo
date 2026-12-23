/// Comptime-generic bump arena owning its slab.
///
/// Ownership contract: the arena owns the slab for its entire lifetime.
/// `init` allocates; `deinit` releases. The caller must not access the
/// slab after `deinit`. `reset` sets the bump offset back to the watermark,
/// making previously-allocated slots reusable; it does not touch the bytes
/// themselves. `setWatermark` pins the current offset as the new reset
/// boundary, protecting setup allocations that must outlive a frame reset.
///
/// Thread safety: none. A worker-local arena is safe for a single thread
/// that holds the only reference; a shared arena requires external
/// coordination. The per-worker extension (later unit) will give each
/// worker an Arena(f64) instance; this module is the seam that unit lands on.
const std = @import("std");

/// CPU cache line. The per-worker bump-offset cells are padded to this so two workers
/// updating their own counters never invalidate each other's line. Without it the four
/// `u64` cells pack into a single 64-byte line, and every per-iteration reset+bump on
/// one worker bounces the line out of the others' caches (false sharing) — measured to
/// cap the B5 step-3b parallel speedup (T=2 came out slower than T=1).
const CACHE_LINE_BYTES: usize = 64;

/// Every arena slab base is allocated to this boundary. 256 is WebGPU's
/// `minStorageBufferOffsetAlignment` / `minUniformBufferOffsetAlignment`, so an arena
/// region can be bound as a storage or uniform buffer at the slab base with no
/// realignment copy — the alignment the eventual GPU upload path needs. `page_allocator`
/// already returns page-aligned memory (>= 256), but encoding it as a comptime alignment
/// makes it a TYPE-LEVEL contract that survives an allocator swap rather than an
/// incidental property of the current backing allocator. It is also a multiple of 16
/// (vec4) and of the cache line, so it never weakens SIMD or cache-line access either.
const SLAB_ALIGNMENT: usize = 256;
const SLAB_ALIGN: std.mem.Alignment = std.mem.Alignment.fromByteUnits(SLAB_ALIGNMENT);

/// Returns a concrete struct type whose slab element type is `Slot`.
/// Slot = f64 for the native arena; the comptime parameter keeps the
/// allocation arithmetic strongly typed and lets the compiler enforce
/// that callers do not mix element widths.
pub fn Arena(comptime Slot: type) type {
    return struct {
        const Self = @This();

        /// Backing allocator. Held for `deinit`; not used on the hot path.
        allocator: std.mem.Allocator,
        /// Owned slab. Length == capacity in Slot units. The base is
        /// `SLAB_ALIGNMENT`-aligned (GPU-buffer-offset ready); the alignment is part of
        /// the slice type so `deinit` frees with the matching alignment.
        slab: []align(SLAB_ALIGNMENT) Slot,
        /// Bump offset in Slot units. The LLVM module loads and stores this
        /// cell directly on every allocation, so its address must be stable
        /// for the process lifetime. The field is exported via
        /// `hylo_arena_offset_cell` to let the linker resolve the LLVM
        /// external reference without an extra indirection layer.
        offset: u64,
        /// Watermark in Slot units. `reset` restores `offset` to this value.
        /// Slots below the watermark are "persistent" setup allocations that
        /// survive a frame reset.
        watermark: u64,

        /// Allocate a slab of `capacity` Slot units through `allocator`.
        /// Returns error.OutOfMemory if the allocator cannot satisfy the
        /// request. The slab is NOT zeroed; the LLVM-emitted code writes
        /// every slot before reading it, so zeroing would be dead work.
        pub fn init(allocator: std.mem.Allocator, capacity: usize) !Self {
            // Allocate through a real allocator, not a hand-rolled libc
            // malloc wrapper. page_allocator is the correct choice here:
            // a 536 MB arena maps naturally to full pages and avoids the
            // per-allocation header overhead that general-purpose allocators
            // carry. The slab address is page-aligned, which matters for
            // future SIMD and cache-line-aware access patterns. `alignedAlloc` makes
            // the SLAB_ALIGNMENT base a contract rather than an allocator coincidence.
            const slab = try allocator.alignedAlloc(Slot, SLAB_ALIGN, capacity);
            return Self{
                .allocator = allocator,
                .slab = slab,
                .offset = 0,
                .watermark = 0,
            };
        }

        /// Release the slab. Must not be called while the slab is in use.
        pub fn deinit(self: *Self) void {
            self.allocator.free(self.slab);
            // Reslice to length 0 (the ptr is never dereferenced after deinit); this
            // keeps the `align(SLAB_ALIGNMENT)` slice type without conjuring an aligned
            // empty literal.
            self.slab = self.slab[0..0];
            self.offset = 0;
            self.watermark = 0;
        }

        /// Return the base pointer of the slab as a many-pointer-to-Slot.
        /// The LLVM module caches this value in `hylo_native_arena` at startup
        /// and then issues all GEPs against it; this function is called once,
        /// not per-allocation.
        pub fn base(self: *const Self) [*]Slot {
            return self.slab.ptr;
        }

        /// Return a pointer to the live bump-offset cell.
        /// The LLVM module resolves this address at startup and stores it as
        /// the `hylo_native_arena_offset` external symbol address. Every
        /// inline bump (load offset / gep / store offset) touches exactly
        /// this cell — no call per allocation, no extra indirection.
        pub fn bumpOffsetCell(self: *Self) *u64 {
            return &self.offset;
        }

        /// Pin the current offset as the new reset boundary. Slots below this
        /// point survive a subsequent `reset`; slots above it are reclaimed.
        /// Call this after setup allocations are complete.
        pub fn setWatermark(self: *Self) void {
            self.watermark = self.offset;
        }

        /// Restore the offset to the watermark, reclaiming all post-setup
        /// slots. Does not touch slab bytes. Safe to call at the start of
        /// every frame or simulation step.
        pub fn reset(self: *Self) void {
            self.offset = self.watermark;
        }
    };
}

// ── Process-global instance ───────────────────────────────────────────────
//
// Serial execution (this unit): one arena, one thread. Per-worker instances
// are the next unit; the C-ABI seam below is the boundary that unit extends.
//
// `hylo_native_arena_offset` is exported as a C-visible global so the LLVM
// module can declare it external and load/store it inline — no function call
// per allocation. The LLVM bump path becomes:
//
//   load  i64, ptr @hylo_native_arena_offset   ; load offset
//   gep   f64, base, offset                    ; compute slot pointer
//   add   offset, N                            ; advance
//   store i64, advanced, ptr @hylo_native_arena_offset
//
// which is identical to what the private LLVM global produced, except the
// backing cell now lives here under Zig's lifetime control.

var g_slab_base: [*]f64 = undefined;
var g_slab_cap: usize = 0;
var g_watermark: u64 = 0;

/// Bump offset in f64-slot units. Exported so LLVM can reference it as an
/// external global and perform inline load/store without a Zig call. The
/// address of this variable is stable for the process lifetime.
pub export var hylo_native_arena_offset: u64 = 0;

/// Initialize the process-global arena with `capacity` f64 slots.
/// Returns the base pointer of the slab so the LLVM startup code can
/// store it in the `hylo_native_arena` global with a single call.
/// Must be called exactly once before any allocation.
pub export fn hylo_arena_init(capacity: usize) [*]f64 {
    // Allocate through page_allocator: a 536 MB slab maps naturally to
    // whole pages, avoids per-allocation headers, and gives page-aligned
    // base addresses suitable for future SIMD access patterns. `alignedAlloc` to
    // SLAB_ALIGNMENT makes the GPU-buffer-offset alignment a contract, not a
    // page_allocator coincidence (page alignment over-satisfies it).
    const slab = std.heap.page_allocator.alignedAlloc(f64, SLAB_ALIGN, capacity) catch {
        @panic("hylo_arena_init: failed to allocate slab");
    };
    g_slab_base = slab.ptr;
    g_slab_cap = capacity;
    hylo_native_arena_offset = 0;
    g_watermark = 0;
    return g_slab_base;
}

/// Return a stable pointer to the live bump-offset cell.
/// The LLVM module resolves this once at startup. All inline bumps touch
/// `hylo_native_arena_offset` directly via the exported symbol; this
/// function is provided as an explicit C-ABI escape hatch for any caller
/// that needs the address without relying on direct symbol linkage.
pub export fn hylo_arena_offset_cell() *u64 {
    return &hylo_native_arena_offset;
}

/// Pin the current offset as the reset watermark. Call after setup
/// allocations that must survive frame resets.
pub export fn hylo_arena_set_watermark() void {
    g_watermark = hylo_native_arena_offset;
}

/// Reset the offset to the watermark, reclaiming all post-setup slots.
/// The LLVM repeat-loop calls this between iterations so each run starts
/// from a clean arena state without re-initializing the slab.
pub export fn hylo_arena_reset() void {
    hylo_native_arena_offset = g_watermark;
}

// ── Per-worker arenas (B5) ─────────────────────────────────────────────────
//
// The parallel substrate runs proven loops across a fixed pool of up to 4
// workers (see hylo_parallel.zig). A single shared bump offset is a data race
// the moment two workers allocate concurrently — the load/gep/add/store bump is
// not atomic — so the taggability gate currently forbids allocation in any
// parallel body. Per-worker arenas dissolve that: each worker owns a private
// slab and a private offset cell, so concurrent allocation is lock-free with no
// contention and no false sharing on a shared counter. Worker `k` (k in
// [0, MAX_WORKER_ARENAS)) bumps `hylo_worker_arena_offset[k]` against
// `g_worker_slab_base[k]`. The calling thread is worker 0; the pool's background
// threads are workers 1..N-1 — disjoint indices, so no two concurrently-running
// chunks ever touch the same cell.
//
// Determinism is preserved because the per-worker slabs hold only transient,
// iteration-local allocations (proven by the same escape analysis B4 uses): each
// worker's chunk produces the same per-element results regardless of which block
// it was handed, and nothing allocated in a chunk outlives it.

/// Must match MAX_WORKERS in hylo_parallel.zig. Kept as a local constant so this
/// module stays standalone; a mismatch would leave high worker indices without a
/// slab, which the dispatch-side bounds make impossible in practice.
const MAX_WORKER_ARENAS: usize = 4;

var g_worker_slab_base: [MAX_WORKER_ARENAS][*]f64 = [_][*]f64{undefined} ** MAX_WORKER_ARENAS;
var g_worker_slab_cap: [MAX_WORKER_ARENAS]usize = [_]usize{0} ** MAX_WORKER_ARENAS;
var g_worker_arena_count: usize = 0;

/// One worker's bump-offset cell, aligned and padded to a full cache line so adjacent
/// workers' counters never share a line. `value` is the f64-slot bump offset the LLVM
/// chunk path loads/stores (resolved via `hylo_worker_arena_offset_cell`); the explicit
/// alignment forces the trailing pad that keeps each worker on its own line.
const WorkerOffsetCell = extern struct {
    value: u64 align(CACHE_LINE_BYTES) = 0,
};

comptime {
    // Each cell must occupy exactly one cache line so that `[N]WorkerOffsetCell` places
    // every worker's counter on its own line (no false sharing on reset+bump).
    std.debug.assert(@sizeOf(WorkerOffsetCell) == CACHE_LINE_BYTES);
    std.debug.assert(@alignOf(WorkerOffsetCell) == CACHE_LINE_BYTES);
}

/// Per-worker bump offsets in f64-slot units, one cache-line-isolated cell per worker.
/// The LLVM chunk path reaches a cell only through `hylo_worker_arena_offset_cell`
/// (which returns `&cell.value`), so the padded layout is invisible across the C ABI.
pub export var hylo_worker_arena_offset: [MAX_WORKER_ARENAS]WorkerOffsetCell =
    [_]WorkerOffsetCell{.{}} ** MAX_WORKER_ARENAS;

/// Allocate `count` per-worker slabs of `capacity` f64 slots each. `count` is the
/// live worker count (<= MAX_WORKER_ARENAS); `capacity` need only hold one chunk's
/// worth of iteration-local transients since each worker resets between iterations.
/// Idempotent re-init frees the prior slabs first. Must be called before any
/// parallel chunk allocates.
pub export fn hylo_worker_arena_init(count: usize, capacity: usize) void {
    hylo_worker_arena_deinit();
    const n = if (count > MAX_WORKER_ARENAS) MAX_WORKER_ARENAS else count;
    var i: usize = 0;
    while (i < n) : (i += 1) {
        const slab = std.heap.page_allocator.alignedAlloc(f64, SLAB_ALIGN, capacity) catch {
            @panic("hylo_worker_arena_init: failed to allocate worker slab");
        };
        g_worker_slab_base[i] = slab.ptr;
        g_worker_slab_cap[i] = capacity;
        hylo_worker_arena_offset[i].value = 0;
    }
    g_worker_arena_count = n;
}

/// Release all per-worker slabs and zero the offsets. Safe to call when no slabs
/// are live (no-op).
pub export fn hylo_worker_arena_deinit() void {
    var i: usize = 0;
    while (i < g_worker_arena_count) : (i += 1) {
        if (g_worker_slab_cap[i] != 0) {
            std.heap.page_allocator.free(g_worker_slab_base[i][0..g_worker_slab_cap[i]]);
            g_worker_slab_cap[i] = 0;
            hylo_worker_arena_offset[i].value = 0;
        }
    }
    g_worker_arena_count = 0;
}

/// Base pointer of worker `worker_id`'s slab. The LLVM chunk path resolves this
/// once at chunk entry and GEPs against it for every allocation in the chunk.
pub export fn hylo_worker_arena_base(worker_id: usize) [*]f64 {
    return g_worker_slab_base[worker_id];
}

/// Stable address of worker `worker_id`'s bump-offset cell.
pub export fn hylo_worker_arena_offset_cell(worker_id: usize) *u64 {
    return &hylo_worker_arena_offset[worker_id].value;
}

/// Reset worker `worker_id`'s arena to empty, reclaiming the chunk's (or
/// iteration's) transients for reuse. Does not touch slab bytes.
pub export fn hylo_worker_arena_reset(worker_id: usize) void {
    hylo_worker_arena_offset[worker_id].value = 0;
}

// ── Tests ─────────────────────────────────────────────────────────────────

test "Arena compiles and owns its slab" {
    const allocator = std.testing.allocator;
    var arena = try Arena(f64).init(allocator, 1024);
    defer arena.deinit();

    try std.testing.expectEqual(@as(usize, 1024), arena.slab.len);
    try std.testing.expectEqual(@as(u64, 0), arena.offset);
    try std.testing.expectEqual(@as(u64, 0), arena.watermark);
}

test "bumpOffsetCell returns a pointer into the struct" {
    const allocator = std.testing.allocator;
    var arena = try Arena(f64).init(allocator, 64);
    defer arena.deinit();

    const cell = arena.bumpOffsetCell();
    // Writing through the cell must be visible via the struct field.
    cell.* = 42;
    try std.testing.expectEqual(@as(u64, 42), arena.offset);
}

test "setWatermark and reset" {
    const allocator = std.testing.allocator;
    var arena = try Arena(f64).init(allocator, 64);
    defer arena.deinit();

    arena.offset = 10;
    arena.setWatermark();
    try std.testing.expectEqual(@as(u64, 10), arena.watermark);

    arena.offset = 50;
    arena.reset();
    try std.testing.expectEqual(@as(u64, 10), arena.offset);
}

test "base pointer is stable" {
    const allocator = std.testing.allocator;
    var arena = try Arena(f64).init(allocator, 16);
    defer arena.deinit();

    const b1 = arena.base();
    arena.offset = 8;
    const b2 = arena.base();
    // base() must return the same address regardless of offset mutations.
    try std.testing.expectEqual(b1, b2);
}

test "Arena(f64) element size is 8 bytes" {
    try std.testing.expectEqual(@as(usize, 8), @sizeOf(f64));
}

test "process-global C-ABI seam: init sets offset to zero" {
    // Allocate a small slab to exercise the C-ABI exports without reserving
    // the full 536 MB arena that production uses.
    const base = hylo_arena_init(16);
    defer std.heap.page_allocator.free(g_slab_base[0..g_slab_cap]);
    defer {
        // Leave globals in a neutral state so later tests in this run are not
        // surprised by a live slab pointer with a freed backing page.
        g_slab_base = undefined;
        g_slab_cap = 0;
        hylo_native_arena_offset = 0;
        g_watermark = 0;
    }

    // Base pointer must be non-null and offset must start at zero.
    try std.testing.expect(@intFromPtr(base) != 0);
    try std.testing.expectEqual(@as(u64, 0), hylo_native_arena_offset);

    // setWatermark / reset round-trip through the exported global.
    hylo_native_arena_offset = 7;
    hylo_arena_set_watermark();
    hylo_native_arena_offset = 15;
    hylo_arena_reset();
    try std.testing.expectEqual(@as(u64, 7), hylo_native_arena_offset);

    // offset_cell returns the address of the exported global itself.
    const cell = hylo_arena_offset_cell();
    try std.testing.expectEqual(&hylo_native_arena_offset, cell);
}

test "per-worker arenas: distinct slabs, independent offsets, isolated reset" {
    hylo_worker_arena_init(4, 256);
    defer hylo_worker_arena_deinit();

    // Each worker's slab base is distinct — no two workers share memory.
    var i: usize = 0;
    while (i < 4) : (i += 1) {
        var j: usize = i + 1;
        while (j < 4) : (j += 1) {
            try std.testing.expect(
                hylo_worker_arena_base(i) != hylo_worker_arena_base(j),
            );
        }
    }

    // The offset cells are distinct addresses, so a bump on one worker cannot
    // perturb another — this is the property that makes concurrent allocation
    // lock-free and race-free.
    const c0 = hylo_worker_arena_offset_cell(0);
    const c1 = hylo_worker_arena_offset_cell(1);
    try std.testing.expect(c0 != c1);

    // Independent bumps: advancing worker 0 leaves the others at zero.
    c0.* = 100;
    try std.testing.expectEqual(@as(u64, 100), hylo_worker_arena_offset[0].value);
    try std.testing.expectEqual(@as(u64, 0), hylo_worker_arena_offset[1].value);

    // Per-worker reset clears only the named worker.
    hylo_worker_arena_offset[1].value = 50;
    hylo_worker_arena_reset(0);
    try std.testing.expectEqual(@as(u64, 0), hylo_worker_arena_offset[0].value);
    try std.testing.expectEqual(@as(u64, 50), hylo_worker_arena_offset[1].value);
}

test "per-worker arena init clamps count to MAX_WORKER_ARENAS" {
    hylo_worker_arena_init(99, 16);
    defer hylo_worker_arena_deinit();
    try std.testing.expectEqual(MAX_WORKER_ARENAS, g_worker_arena_count);
}

test "per-worker offset cells are cache-line isolated" {
    hylo_worker_arena_init(MAX_WORKER_ARENAS, 16);
    defer hylo_worker_arena_deinit();

    // Each cell's address is cache-line aligned, so distinct cells necessarily land on
    // distinct cache lines — the property that removes false sharing on the concurrent
    // per-iteration reset+bump that capped the B5 parallel speedup.
    var i: usize = 0;
    while (i < MAX_WORKER_ARENAS) : (i += 1) {
        const addr = @intFromPtr(hylo_worker_arena_offset_cell(i));
        try std.testing.expectEqual(@as(usize, 0), addr % CACHE_LINE_BYTES);
    }

    // Consecutive cells are at least one full cache line apart.
    var j: usize = 0;
    while (j + 1 < MAX_WORKER_ARENAS) : (j += 1) {
        const a = @intFromPtr(hylo_worker_arena_offset_cell(j));
        const b = @intFromPtr(hylo_worker_arena_offset_cell(j + 1));
        const gap = if (b > a) b - a else a - b;
        try std.testing.expect(gap >= CACHE_LINE_BYTES);
    }
}

test "slab bases meet the GPU buffer-offset alignment contract" {
    // Process-global arena base must be SLAB_ALIGNMENT-aligned (bindable as a GPU
    // storage/uniform buffer at the slab base with no realignment copy).
    const base = hylo_arena_init(SLAB_ALIGNMENT);
    defer std.heap.page_allocator.free(g_slab_base[0..g_slab_cap]);
    defer {
        g_slab_base = undefined;
        g_slab_cap = 0;
        hylo_native_arena_offset = 0;
        g_watermark = 0;
    }
    try std.testing.expectEqual(@as(usize, 0), @intFromPtr(base) % SLAB_ALIGNMENT);

    // Every per-worker slab base too.
    hylo_worker_arena_init(MAX_WORKER_ARENAS, 64);
    defer hylo_worker_arena_deinit();
    var i: usize = 0;
    while (i < MAX_WORKER_ARENAS) : (i += 1) {
        try std.testing.expectEqual(
            @as(usize, 0),
            @intFromPtr(hylo_worker_arena_base(i)) % SLAB_ALIGNMENT,
        );
    }
}
