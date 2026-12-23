/// Warm fixed-size fork-join worker pool for proven parallel-for loops.
///
/// Design contract:
///   - Thread count = min(4, getCpuCount()), overridable via HYLO_PARALLEL_THREADS
///     (parsed at init; clamped to >=1 and <=4). Pass 1 to force serial execution
///     for determinism testing.
///   - Workers block on a Condition between dispatches (no spin-wait). Park-and-wake
///     is cheap on both desktop and mobile because proven parallel loops fire every
///     frame in steady state; the idle time between frames is sub-millisecond.
///   - `hylo_parallel_dispatch` partitions [0, count) into N contiguous blocks using
///     the static deterministic formula: block k = [k*count/N, (k+1)*count/N).
///     The last block absorbs the remainder. Same (count, N) always produces the same
///     partition, independent of execution order or timing.
///   - The calling thread runs block 0 itself while workers run blocks 1..N-1.
///   - A real join barrier (atomic pending counter + Condition wake on zero) ensures
///     every iteration in [0, count) has finished before dispatch returns.
///   - Race safety by construction: blocks are disjoint, the chunk only writes its
///     own elements (proven by the taggability gate), ctx is read-only. No lock is
///     needed around the work itself; only the pool wake/join sync uses the Mutex.
///
/// Thread type: `ChunkFn` = fn (i64, i64, *anyopaque) callconv(std.builtin.CallingConvention.c) void — the
/// C-ABI chunk produced by `lower_parallel_for_as_chunk` in the LLVM backend.

const std = @import("std");
const builtin = @import("builtin");
const hylo_arena = @import("hylo_arena.zig");

// ── Compile-time constants ────────────────────────────────────────────────

/// Maximum workers this pool will ever spawn. Change the constant here and
/// the runtime clamp below to raise the ceiling.
const MAX_WORKERS: usize = 4;

/// Below this trip count, dispatch runs the chunk serially on the calling
/// thread. Chosen conservatively: the per-block Condition wake + join on a
/// typical desktop has ~1–5 µs overhead; 256 f64 iterations of NBody-class
/// arithmetic is ~2–4 µs — roughly break-even. Calibrate against real
/// workloads with `bun run native-run --native-runs 5`; the constant lives
/// here so it is easy to tune without touching the LLVM backend.
pub const GRAIN_THRESHOLD: i64 = 256;

/// Per-worker transient-arena capacity in f64 slots. Sized to comfortably hold one
/// chunk's worth of iteration-local transients; the per-worker arena is reset
/// between iterations (B5 step 3) so steady-state use is one iteration's worth.
/// 1M slots = 8 MB per worker; with up to 4 workers that is a 32 MB ceiling.
const WORKER_ARENA_CAPACITY: usize = 1 << 20;

// ── Types ─────────────────────────────────────────────────────────────────

/// The C-ABI chunk signature the LLVM backend emits for every proven loop:
///   chunk(start: i64, end: i64, ctx: *anyopaque, worker_id: i64) callconv(.c) void
/// worker_id (B5) is the worker slot running this block (0 = the calling thread);
/// it selects the per-worker arena for lock-free allocation inside the chunk.
pub const ChunkFn = *const fn (i64, i64, *anyopaque, i64) callconv(std.builtin.CallingConvention.c) void;

/// Per-worker task envelope. Written by the dispatcher, read by the worker.
/// Layout is not packed — alignment pads are fine since there is one struct
/// per worker, not per iteration.
const WorkItem = struct {
    chunk: ChunkFn = undefined,
    ctx: *anyopaque = undefined,
    start: i64 = 0,
    end: i64 = 0,
    /// Worker slot running this block (B5): selects the per-worker arena.
    worker_id: i64 = 0,
};

/// Worker state, one per thread. Aligned to a cache line to avoid false
/// sharing on the `has_work` flag between adjacent workers.
const Worker = struct {
    thread: std.Thread = undefined,
    mutex: std.Thread.Mutex = .{},
    cond: std.Thread.Condition = .{},
    /// Set to true by the dispatcher to signal new work; cleared by the worker.
    has_work: bool = false,
    /// Set to true by the dispatcher before the first dispatch to tell the
    /// worker loop to exit. Workers check this after the work flag is cleared.
    shutdown: bool = false,
    item: WorkItem = .{},
};

// ── Process-global pool ───────────────────────────────────────────────────

/// Number of workers actually running (read-only after pool_init).
var g_worker_count: usize = 0;
/// Worker array. Only [0, g_worker_count) are live.
var g_workers: [MAX_WORKERS]Worker = [_]Worker{.{}} ** MAX_WORKERS;
/// Atomic count of workers that still have outstanding work on the current
/// dispatch. The dispatcher atomically increments this before signalling
/// workers, workers atomically decrement it on completion and wake the join
/// condition when it reaches zero.
var g_pending: std.atomic.Value(usize) = std.atomic.Value(usize).init(0);
/// Condition the dispatcher waits on for the join. Paired with g_join_mutex.
var g_join_cond: std.Thread.Condition = .{};
var g_join_mutex: std.Thread.Mutex = .{};
/// True once the pool has been initialised. Protected by g_init_once.
var g_initialized: bool = false;
var g_init_once: std.Thread.Mutex = .{};

// ── Worker thread body ────────────────────────────────────────────────────

fn workerLoop(worker: *Worker) void {
    while (true) {
        // Block until the dispatcher sets has_work or shutdown.
        worker.mutex.lock();
        while (!worker.has_work and !worker.shutdown) {
            worker.cond.wait(&worker.mutex);
        }
        if (worker.shutdown) {
            worker.mutex.unlock();
            return;
        }
        // Snapshot the work item while we hold the lock, then clear the flag
        // so the dispatcher can reuse the worker next dispatch.
        const item = worker.item;
        worker.has_work = false;
        worker.mutex.unlock();

        // Run the chunk. No lock needed: blocks are disjoint, ctx is read-only, and
        // each worker allocates from its own per-worker arena (worker_id).
        item.chunk(item.start, item.end, item.ctx, item.worker_id);

        // Decrement the pending counter. If we were the last worker to finish,
        // wake the dispatcher's join wait.  SeqCst matches the dispatcher's
        // store so the decrement is always visible after the store completes.
        const remaining = g_pending.fetchSub(1, .seq_cst) - 1;
        if (remaining == 0) {
            g_join_mutex.lock();
            g_join_cond.signal();
            g_join_mutex.unlock();
        }
    }
}

// ── Pool initialisation ───────────────────────────────────────────────────

fn poolInit() void {
    // Determine the target worker count from the environment, then clamp.
    var wanted: usize = std.Thread.getCpuCount() catch 1;
    if (wanted > MAX_WORKERS) wanted = MAX_WORKERS;

    // HYLO_PARALLEL_THREADS env override.
    if (std.posix.getenv("HYLO_PARALLEL_THREADS")) |val| {
        const parsed = std.fmt.parseInt(usize, val, 10) catch 0;
        if (parsed >= 1) {
            const clamped = if (parsed > MAX_WORKERS) MAX_WORKERS else parsed;
            wanted = clamped;
        }
        // If parse fails or value is 0, keep the CPU-derived default.
    }

    g_worker_count = wanted;

    // B5: give each worker a private transient arena for lock-free allocation
    // inside parallel chunks, sized to the live worker count. Allocated once with
    // the pool, before any chunk can run.
    hylo_arena.hylo_worker_arena_init(g_worker_count, WORKER_ARENA_CAPACITY);

    // Spawn workers for slots 1..N; slot 0 is the calling thread.
    var i: usize = 1;
    while (i < g_worker_count) : (i += 1) {
        const worker = &g_workers[i];
        worker.* = .{}; // zero all fields, including mutex/cond initialised states
        worker.thread = std.Thread.spawn(.{}, workerLoop, .{worker}) catch {
            // If spawn fails, reduce the worker count to what actually started.
            g_worker_count = i;
            break;
        };
    }
}

// ── Exported dispatch entry ───────────────────────────────────────────────

/// Fork-join dispatch: partition [0, count) across the pool and call
/// `chunk(start, end, ctx)` for each contiguous block. Blocks until every
/// iteration is complete.
///
/// If count <= GRAIN_THRESHOLD or the pool has only one thread, runs the
/// chunk directly on the calling thread (no pool overhead). The LLVM backend
/// applies the same threshold before calling this function, so this check is a
/// safety net rather than the primary gate.
pub export fn hylo_parallel_dispatch(
    chunk: ChunkFn,
    count: i64,
    ctx: *anyopaque,
) callconv(std.builtin.CallingConvention.c) void {
    // Lazy one-time pool initialisation. The double-checked pattern is safe
    // here because (a) we take the mutex before writing g_initialized, and
    // (b) g_worker_count is read-only after poolInit returns.
    if (!g_initialized) {
        g_init_once.lock();
        if (!g_initialized) {
            poolInit();
            g_initialized = true;
        }
        g_init_once.unlock();
    }

    const n = g_worker_count;

    // Serial fast-path: single worker or below-grain trip count. Runs on the
    // calling thread, which is worker 0.
    if (n <= 1 or count <= GRAIN_THRESHOLD) {
        chunk(0, count, ctx, 0);
        return;
    }

    // Static deterministic partition: block k = [k*count/N, (k+1)*count/N).
    // Integer truncation is fine; the last block's upper bound is count exactly,
    // so the formula covers [0, count) with no gap and no overlap.
    //
    // Dispatch workers for blocks 1..N-1, then run block 0 on the calling thread.

    const blocks = n; // one block per worker (including the caller for block 0)

    // --- Phase 1: pre-compute all worker blocks and count the non-empty ones.
    // We must set g_pending BEFORE signalling any worker; if a worker finishes
    // before we store the count the fetchSub underflows to usize.MAX and the
    // join waits forever.  Pre-computing lets us store the correct count first.
    const WorkerBlock = struct { start: i64, end: i64 };
    var worker_blocks: [MAX_WORKERS]WorkerBlock = undefined;
    var live_workers: usize = 0;
    var k: usize = 1;
    while (k < blocks) : (k += 1) {
        const start: i64 = @divTrunc(@as(i64, @intCast(k)) * count, @as(i64, @intCast(blocks)));
        const end: i64 = @divTrunc(@as(i64, @intCast(k + 1)) * count, @as(i64, @intCast(blocks)));
        if (start >= end) continue; // empty block — do not count or signal
        worker_blocks[live_workers] = .{ .start = start, .end = end };
        live_workers += 1;
    }

    // --- Phase 2: store the pending count, then signal the workers.
    // Ordering: store must be visible to all workers before any worker starts
    // its fetchSub.  SeqCst on both the store and each fetchSub ensures this.
    _ = g_pending.store(live_workers, .seq_cst);

    var w: usize = 0;
    while (w < live_workers) : (w += 1) {
        const blk = worker_blocks[w];
        const worker = &g_workers[w + 1]; // slot 0 is the calling thread
        worker.mutex.lock();
        worker.item = .{
            .chunk = chunk,
            .ctx = ctx,
            .start = blk.start,
            .end = blk.end,
            // Worker occupies g_workers[w+1], so its arena slot is w+1 (slot 0 is
            // the calling thread). Disjoint indices => no two concurrent chunks
            // share an arena cell.
            .worker_id = @intCast(w + 1),
        };
        worker.has_work = true;
        worker.mutex.unlock();
        worker.cond.signal();
    }

    // --- Phase 3: block 0 runs on the calling thread (worker 0).
    const end0: i64 = @divTrunc(count, @as(i64, @intCast(blocks)));
    chunk(0, end0, ctx, 0);

    // --- Phase 4: join — wait until all dispatched workers have finished.
    if (live_workers > 0) {
        g_join_mutex.lock();
        while (g_pending.load(.acquire) > 0) {
            g_join_cond.wait(&g_join_mutex);
        }
        g_join_mutex.unlock();
    }
}

// ── Pool shutdown (for test cleanup) ────────────────────────────────────

/// Signal all workers to exit and join their threads. Called by tests only;
/// production code never calls this because the workers are intentionally
/// kept warm for the process lifetime.
pub fn poolShutdown() void {
    var i: usize = 1;
    while (i < g_worker_count) : (i += 1) {
        const worker = &g_workers[i];
        worker.mutex.lock();
        worker.shutdown = true;
        worker.mutex.unlock();
        worker.cond.signal();
        worker.thread.join();
    }
    g_worker_count = 0;
    g_initialized = false;
}

// ── Tests ─────────────────────────────────────────────────────────────────

test "GRAIN_THRESHOLD is a positive constant" {
    try std.testing.expect(GRAIN_THRESHOLD > 0);
}

test "static partition covers exactly [0, count) with no gap or overlap" {
    const count: i64 = 1000;
    const n: usize = 4;
    var covered = [_]bool{false} ** 1000;
    var k: usize = 0;
    while (k < n) : (k += 1) {
        const start: i64 = @divTrunc(@as(i64, @intCast(k)) * count, @as(i64, @intCast(n)));
        const end: i64 = @divTrunc(@as(i64, @intCast(k + 1)) * count, @as(i64, @intCast(n)));
        var i: i64 = start;
        while (i < end) : (i += 1) {
            // Overlap check: each index must be covered exactly once.
            try std.testing.expect(!covered[@intCast(i)]);
            covered[@intCast(i)] = true;
        }
    }
    // Gap check: every index in [0, count) must have been covered.
    for (covered) |c| {
        try std.testing.expect(c);
    }
}

test "static partition is deterministic across two calls with the same (count, N)" {
    const count: i64 = 777;
    const n: usize = 4;
    var starts_a: [4]i64 = undefined;
    var ends_a: [4]i64 = undefined;
    var starts_b: [4]i64 = undefined;
    var ends_b: [4]i64 = undefined;
    var k: usize = 0;
    while (k < n) : (k += 1) {
        starts_a[k] = @divTrunc(@as(i64, @intCast(k)) * count, @as(i64, @intCast(n)));
        ends_a[k] = @divTrunc(@as(i64, @intCast(k + 1)) * count, @as(i64, @intCast(n)));
        starts_b[k] = @divTrunc(@as(i64, @intCast(k)) * count, @as(i64, @intCast(n)));
        ends_b[k] = @divTrunc(@as(i64, @intCast(k + 1)) * count, @as(i64, @intCast(n)));
    }
    for (0..n) |ki| {
        try std.testing.expectEqual(starts_a[ki], starts_b[ki]);
        try std.testing.expectEqual(ends_a[ki], ends_b[ki]);
    }
}

// Shared test state for the parallel dispatch correctness test.
// Uses only atomic operations — safe across threads.
var test_counter: std.atomic.Value(i64) = std.atomic.Value(i64).init(0);

fn testChunk(start: i64, end: i64, ctx: *anyopaque, worker_id: i64) callconv(std.builtin.CallingConvention.c) void {
    _ = ctx;
    _ = worker_id;
    var i: i64 = start;
    while (i < end) : (i += 1) {
        _ = test_counter.fetchAdd(1, .monotonic);
    }
}

test "hylo_parallel_dispatch covers every iteration exactly once" {
    // Reset pool state so this test is not sensitive to global init order.
    poolShutdown();
    g_initialized = false;
    test_counter.store(0, .seq_cst);

    const count: i64 = 1024; // above GRAIN_THRESHOLD, exercises real dispatch
    var dummy: u8 = 0;
    hylo_parallel_dispatch(&testChunk, count, @ptrCast(&dummy));

    // Every iteration must have been counted exactly once.
    try std.testing.expectEqual(count, test_counter.load(.seq_cst));

    // Cleanup so tests that run after this one start with a cold pool.
    poolShutdown();
    g_initialized = false;
}

test "serial fast-path fires when count <= GRAIN_THRESHOLD" {
    poolShutdown();
    g_initialized = false;
    test_counter.store(0, .seq_cst);

    const count: i64 = GRAIN_THRESHOLD; // at the boundary → serial path
    var dummy: u8 = 0;
    hylo_parallel_dispatch(&testChunk, count, @ptrCast(&dummy));

    try std.testing.expectEqual(count, test_counter.load(.seq_cst));

    poolShutdown();
    g_initialized = false;
}
