//! hylo_dyn_function.zig — dynamic callable and lexical-environment substrate.
//!
//! Every TAG_FUNCTION payload is a compact, monotonically assigned callable
//! handle. Raw code pointers never occupy function payload space. Non-capturing
//! functions and closures share one O(1) descriptor registry; the presence of a
//! captured environment selects the corresponding fixed-arity ABI.
//!
//! Lexical environments contain references to shared mutable cells. Binding the
//! same cell into multiple environments gives ECMAScript closure capture by
//! reference instead of copying the captured value. Environments and closures
//! live only in the S3 dynamic substrate. Their process-lifetime allocation is a
//! temporary arena-style ownership policy; `hylo_dyn_closure_reset_all` releases
//! the complete region between native runs.

const std = @import("std");

// NaN-box constants (mirrors hylo_value.zig).
const NAN_MASK: u64 = 0xFFF8_0000_0000_0000;
const NAN_TAG: u64 = 0xFFF8_0000_0000_0000;
const TAG_SHIFT: u6 = 48;
const TAG_MASK: u64 = 0x7;
const TAG_FUNCTION: u64 = 0b011;
const TAG_UNDEFINED: u64 = 0b110;
const PAYLOAD_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

/// Initial sizes. Both registries grow on demand; nothing here is a ceiling.
const INITIAL_CELLS: usize = 65_536;
const INITIAL_ENVS: usize = 16_384;
/// Initial callable-registry size. The registry grows on demand; this is only
/// how much is reserved up front.
const INITIAL_CALLABLES: usize = 16_384;
/// Widest fixed-arity wrapper the call ABI provides.
const MAX_ABI_ARITY: usize = 8;

const CaptureCell = struct {
    value: f64,
};

const LexicalEnvironment = struct {
    layout_id: u64,
    cells: []?*CaptureCell,
};

const Callable = struct {
    code_ptr: u64,
    env: ?*LexicalEnvironment,
    /// Parameters the callee declares. ECMAScript binds all of them, so this --
    /// never the call-site argument count -- selects the fixed-arity wrapper.
    n_params: usize,
    /// The environment's 1-indexed handle. A compiled closure body reaches its
    /// captures through hylo_dyn_env_load, which indexes g_envs, so the body
    /// must receive the handle -- passing the raw pointer indexes g_envs out of
    /// bounds. Zero when the callable does not capture.
    env_handle: u64,
};

var g_cells: []?*CaptureCell = &[_]?*CaptureCell{};
var g_cell_count: usize = 0;
var g_envs: []?*LexicalEnvironment = &[_]?*LexicalEnvironment{};
var g_env_count: usize = 0;
/// Every evaluation of a function expression registers a callable, and nothing is
/// reclaimed, so a loop that creates a closure consumes an entry per iteration.
/// A fixed array made that a panic at 16,384 iterations; the registry grows
/// instead. Reuse is not an option: ECMAScript creates a distinct function object
/// per evaluation, so two entries with identical contents must stay distinct.
var g_callables: []Callable = &[_]Callable{};
var g_callable_count: usize = 0;

fn hyloUndefined() f64 {
    const bits: u64 = NAN_TAG | (TAG_UNDEFINED << TAG_SHIFT);
    return @bitCast(bits);
}

fn boxFunctionHandle(handle: u64) f64 {
    const bits: u64 = NAN_TAG | (TAG_FUNCTION << TAG_SHIFT) | handle;
    return @bitCast(bits);
}

fn callableHandle(fn_value_bits: u64) usize {
    const tag = (fn_value_bits >> TAG_SHIFT) & TAG_MASK;
    if ((fn_value_bits & NAN_MASK) != NAN_TAG or tag != TAG_FUNCTION) {
        @panic("hylo_dyn_function: value is not callable");
    }
    const payload = fn_value_bits & PAYLOAD_MASK;
    if (payload == 0 or payload > g_callable_count) {
        @panic("hylo_dyn_function: invalid callable handle");
    }
    return @intCast(payload);
}

fn cellFromHandle(handle: u64) *CaptureCell {
    if (handle == 0) @panic("hylo_dyn_function: null capture cell");
    return @ptrFromInt(handle);
}

fn envFromHandle(handle: u64) *LexicalEnvironment {
    if (handle == 0) @panic("hylo_dyn_function: null lexical environment");
    return @ptrFromInt(handle);
}

fn callableFromBits(fn_value_bits: u64) *const Callable {
    return &g_callables[callableHandle(fn_value_bits) - 1];
}

fn registerCallable(code_ptr: u64, env: ?*LexicalEnvironment, env_handle: u64, n_params: usize) f64 {
    if (code_ptr == 0) @panic("hylo_dyn_function: null callable code pointer");
    if (g_callable_count >= g_callables.len) {
        const new_cap = if (g_callables.len == 0) INITIAL_CALLABLES else g_callables.len * 2;
        g_callables = if (g_callables.len == 0)
            std.heap.page_allocator.alloc(Callable, new_cap) catch {
                @panic("hylo_dyn_function: callable registry allocation failed");
            }
        else
            std.heap.page_allocator.realloc(g_callables, new_cap) catch {
                @panic("hylo_dyn_function: callable registry growth failed");
            };
    }
    if (n_params > MAX_ABI_ARITY) @panic("hylo_dyn_function: callable arity exceeds the ABI limit");
    const index = g_callable_count;
    g_callables[index] = .{ .code_ptr = code_ptr, .env = env, .env_handle = env_handle, .n_params = n_params };
    g_callable_count += 1;
    return boxFunctionHandle(@intCast(index + 1));
}

fn checkedCell(env: *LexicalEnvironment, index: usize) *CaptureCell {
    if (index >= env.cells.len) @panic("hylo_dyn_function: capture index out of bounds");
    return env.cells[index] orelse @panic("hylo_dyn_function: uninitialized capture cell");
}

/// Allocate one mutable lexical binding cell and return its raw S3 handle.
pub export fn hylo_dyn_cell_create(initial_value: f64) u64 {
    if (g_cell_count >= g_cells.len) {
        const new_cap = if (g_cells.len == 0) INITIAL_CELLS else g_cells.len * 2;
        g_cells = if (g_cells.len == 0)
            std.heap.page_allocator.alloc(?*CaptureCell, new_cap) catch {
                @panic("hylo_dyn_cell_create: cell registry allocation failed");
            }
        else
            std.heap.page_allocator.realloc(g_cells, new_cap) catch {
                @panic("hylo_dyn_cell_create: cell registry growth failed");
            };
        for (g_cells[g_cell_count..]) |*slot| slot.* = null;
    }
    const cell = std.heap.page_allocator.create(CaptureCell) catch {
        @panic("hylo_dyn_cell_create: allocation failed");
    };
    cell.* = .{ .value = initial_value };
    g_cells[g_cell_count] = cell;
    g_cell_count += 1;
    return @intFromPtr(cell);
}

pub export fn hylo_dyn_cell_get(cell_handle: u64) f64 {
    return cellFromHandle(cell_handle).value;
}

pub export fn hylo_dyn_cell_set(cell_handle: u64, value: f64) void {
    cellFromHandle(cell_handle).value = value;
}

/// Allocate a lexical environment with `slot_count` initially unbound slots.
/// `layout_id` is compiler-assigned identity for SBBV environment-layout guards.
pub export fn hylo_dyn_env_create(layout_id: u64, slot_count: usize) u64 {
    if (g_env_count >= g_envs.len) {
        const new_cap = if (g_envs.len == 0) INITIAL_ENVS else g_envs.len * 2;
        g_envs = if (g_envs.len == 0)
            std.heap.page_allocator.alloc(?*LexicalEnvironment, new_cap) catch {
                @panic("hylo_dyn_env_create: environment registry allocation failed");
            }
        else
            std.heap.page_allocator.realloc(g_envs, new_cap) catch {
                @panic("hylo_dyn_env_create: environment registry growth failed");
            };
        for (g_envs[g_env_count..]) |*slot| slot.* = null;
    }
    const env = std.heap.page_allocator.create(LexicalEnvironment) catch {
        @panic("hylo_dyn_env_create: allocation failed");
    };
    const cells = std.heap.page_allocator.alloc(?*CaptureCell, slot_count) catch {
        std.heap.page_allocator.destroy(env);
        @panic("hylo_dyn_env_create: slot allocation failed");
    };
    @memset(cells, null);
    env.* = .{ .layout_id = layout_id, .cells = cells };
    g_envs[g_env_count] = env;
    g_env_count += 1;
    return @intFromPtr(env);
}

pub export fn hylo_dyn_env_layout(env_handle: u64) u64 {
    return envFromHandle(env_handle).layout_id;
}

pub export fn hylo_dyn_env_slot_count(env_handle: u64) usize {
    return envFromHandle(env_handle).cells.len;
}

/// Bind an existing shared cell into an environment slot.
pub export fn hylo_dyn_env_bind_cell(env_handle: u64, index: usize, cell_handle: u64) void {
    const env = envFromHandle(env_handle);
    if (index >= env.cells.len) @panic("hylo_dyn_env_bind_cell: capture index out of bounds");
    env.cells[index] = cellFromHandle(cell_handle);
}

/// Create a cell, bind it into the environment, and return the cell handle.
pub export fn hylo_dyn_env_init_value(env_handle: u64, index: usize, initial_value: f64) u64 {
    const cell_handle = hylo_dyn_cell_create(initial_value);
    hylo_dyn_env_bind_cell(env_handle, index, cell_handle);
    return cell_handle;
}

pub export fn hylo_dyn_env_cell(env_handle: u64, index: usize) u64 {
    return @intFromPtr(checkedCell(envFromHandle(env_handle), index));
}

pub export fn hylo_dyn_env_load(env_handle: u64, index: usize) f64 {
    return checkedCell(envFromHandle(env_handle), index).value;
}

pub export fn hylo_dyn_env_store(env_handle: u64, index: usize, value: f64) void {
    checkedCell(envFromHandle(env_handle), index).value = value;
}

/// Register a non-capturing fixed-arity function and return its callable value.
/// Direct S1 helpers never use this API and retain their native direct-call ABI.
pub export fn hylo_dyn_function_create(code_ptr: u64, n_params: u64) f64 {
    return registerCallable(code_ptr, null, 0, @intCast(n_params));
}

/// Register a fixed-arity closure wrapper and captured environment.
pub export fn hylo_dyn_closure_create(code_ptr: u64, env_handle: u64, n_params: u64) f64 {
    return registerCallable(code_ptr, envFromHandle(env_handle), env_handle, @intCast(n_params));
}

/// Return the compiler-assigned environment layout identity for a closure.
/// Non-capturing function values return zero.
pub export fn hylo_dyn_closure_layout(fn_value_bits: u64) u64 {
    const callable = callableFromBits(fn_value_bits);
    const env = callable.env orelse return 0;
    return env.layout_id;
}

/// Return the wrapper address for call-site identity guards.
pub export fn hylo_dyn_callable_code(fn_value_bits: u64) u64 {
    return callableFromBits(fn_value_bits).code_ptr;
}

/// Set a normal or throw completion through the shared call ABI.
pub export fn hylo_dyn_completion_set(
    status: *bool,
    payload: *f64,
    is_throw: bool,
    completion_value: f64,
) void {
    status.* = is_throw;
    payload.* = completion_value;
}

/// Call a registered function value. Closures use an environment-first version
/// of the fixed-arity ABI. The environment is passed as its raw pointer bits in
/// an f64 carrier; this is a bitcast, never a lossy numeric pointer conversion.
/// Non-capturing callables use the existing S2a fixed-arity ABI.
pub export fn hylo_dyn_call_fn(
    code_ptr_bits: u64,
    receiver: f64,
    args: [*]const f64,
    n_args: usize,
    status: *bool,
    payload: *f64,
) f64 {
    const callable = callableFromBits(code_ptr_bits);
    // ECMAScript binds every declared parameter, filling absent arguments with
    // undefined, and discards surplus ones. The fixed-arity wrapper is therefore
    // selected by the callee's declared arity; dispatching on the call-site count
    // would invoke a narrower wrapper against a wider body, and the callee would
    // read a slot the caller never wrote.
    const undefined_bits: f64 = @bitCast(NAN_TAG | (TAG_UNDEFINED << TAG_SHIFT));
    var padded = [_]f64{undefined_bits} ** MAX_ABI_ARITY;
    const n_params = callable.n_params;
    if (n_params > MAX_ABI_ARITY) @panic("hylo_dyn_call_fn: callable arity exceeds the ABI limit");
    var bound: usize = 0;
    while (bound < n_args and bound < n_params) : (bound += 1) padded[bound] = args[bound];
    const bound_args: [*]const f64 = &padded;

    if (callable.env) |env| {
        _ = env;
        // The body indexes g_envs through hylo_dyn_env_load, so it needs the
        // handle. The pointer would be read as an index and walk off the array.
        const env_bits: f64 = @bitCast(callable.env_handle);
        return switch (n_params) {
            0 => blk: {
                const fn0: *const fn (f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn0(env_bits, receiver, status, payload);
            },
            1 => blk: {
                const fn1: *const fn (f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn1(env_bits, receiver, bound_args[0], status, payload);
            },
            2 => blk: {
                const fn2: *const fn (f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn2(env_bits, receiver, bound_args[0], bound_args[1], status, payload);
            },
            3 => blk: {
                const fn3: *const fn (f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn3(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], status, payload);
            },
            4 => blk: {
                const fn4: *const fn (f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn4(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], status, payload);
            },
            5 => blk: {
                const fn5: *const fn (f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn5(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], status, payload);
            },
            6 => blk: {
                const fn6: *const fn (f64, f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn6(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], status, payload);
            },
            7 => blk: {
                const fn7: *const fn (f64, f64, f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn7(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], bound_args[6], status, payload);
            },
            8 => blk: {
                const fn8: *const fn (f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
                break :blk fn8(env_bits, receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], bound_args[6], bound_args[7], status, payload);
            },
            else => @panic("hylo_dyn_call_fn: arity > 8 not supported for closure callable"),
        };
    }

    return switch (n_params) {
        0 => blk: {
            const fn0: *const fn (f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn0(receiver, status, payload);
        },
        1 => blk: {
            const fn1: *const fn (f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn1(receiver, bound_args[0], status, payload);
        },
        2 => blk: {
            const fn2: *const fn (f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn2(receiver, bound_args[0], bound_args[1], status, payload);
        },
        3 => blk: {
            const fn3: *const fn (f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn3(receiver, bound_args[0], bound_args[1], bound_args[2], status, payload);
        },
        4 => blk: {
            const fn4: *const fn (f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn4(receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], status, payload);
        },
        5 => blk: {
            const fn5: *const fn (f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn5(receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], status, payload);
        },
        6 => blk: {
            const fn6: *const fn (f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn6(receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], status, payload);
        },
        7 => blk: {
            const fn7: *const fn (f64, f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn7(receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], bound_args[6], status, payload);
        },
        8 => blk: {
            const fn8: *const fn (f64, f64, f64, f64, f64, f64, f64, f64, f64, *bool, *f64) callconv(std.builtin.CallingConvention.c) f64 = @ptrFromInt(callable.code_ptr);
            break :blk fn8(receiver, bound_args[0], bound_args[1], bound_args[2], bound_args[3], bound_args[4], bound_args[5], bound_args[6], bound_args[7], status, payload);
        },
        else => @panic("hylo_dyn_call_fn: arity > 8 not supported for noncapturing callable"),
    };
}

/// Release the S3 callable region. The runtime invokes this only between native
/// executions, after no closure or environment can remain reachable.
pub export fn hylo_dyn_closure_reset_all() void {
    g_callable_count = 0;

    var i: usize = 0;
    while (i < g_env_count) : (i += 1) {
        if (g_envs[i]) |env| {
            std.heap.page_allocator.free(env.cells);
            std.heap.page_allocator.destroy(env);
        }
        g_envs[i] = null;
    }
    g_env_count = 0;

    i = 0;
    while (i < g_cell_count) : (i += 1) {
        if (g_cells[i]) |cell| std.heap.page_allocator.destroy(cell);
        g_cells[i] = null;
    }
    g_cell_count = 0;
}

fn testClosureCode(
    env_bits: f64,
    receiver: f64,
    increment: f64,
    status: *bool,
    payload: *f64,
) callconv(std.builtin.CallingConvention.c) f64 {
    _ = receiver;
    const env_handle: u64 = @bitCast(env_bits);
    const next = hylo_dyn_env_load(env_handle, 0) + increment;
    hylo_dyn_env_store(env_handle, 0, next);
    hylo_dyn_completion_set(status, payload, false, hyloUndefined());
    return next;
}

fn testThrowingClosure(
    env_bits: f64,
    receiver: f64,
    status: *bool,
    payload: *f64,
) callconv(std.builtin.CallingConvention.c) f64 {
    _ = env_bits;
    _ = receiver;
    hylo_dyn_completion_set(status, payload, true, 91.0);
    return hyloUndefined();
}

fn testRawFn(receiver: f64, arg: f64, status: *bool, payload: *f64) callconv(std.builtin.CallingConvention.c) f64 {
    hylo_dyn_completion_set(status, payload, false, hyloUndefined());
    return receiver + arg;
}

test "callable handles are compact and monotonically assigned" {
    defer hylo_dyn_closure_reset_all();

    const first: u64 = @bitCast(hylo_dyn_function_create(@intFromPtr(&testRawFn), 1));
    const second: u64 = @bitCast(hylo_dyn_function_create(@intFromPtr(&testRawFn), 1));
    try std.testing.expectEqual(@as(u64, 1), first & PAYLOAD_MASK);
    try std.testing.expectEqual(@as(u64, 2), second & PAYLOAD_MASK);
}

test "closures share captured mutable cells across environments" {
    defer hylo_dyn_closure_reset_all();

    const first_env = hylo_dyn_env_create(17, 1);
    const shared_cell = hylo_dyn_env_init_value(first_env, 0, 10.0);
    const second_env = hylo_dyn_env_create(17, 1);
    hylo_dyn_env_bind_cell(second_env, 0, shared_cell);

    const first = hylo_dyn_closure_create(@intFromPtr(&testClosureCode), first_env, 1);
    const second = hylo_dyn_closure_create(@intFromPtr(&testClosureCode), second_env, 1);
    const args = [_]f64{2.0};
    var status = false;
    var payload = hyloUndefined();

    try std.testing.expectEqual(@as(f64, 12.0), hylo_dyn_call_fn(@bitCast(first), hyloUndefined(), &args, args.len, &status, &payload));
    try std.testing.expect(!status);
    try std.testing.expectEqual(@as(f64, 14.0), hylo_dyn_call_fn(@bitCast(second), hyloUndefined(), &args, args.len, &status, &payload));
    try std.testing.expectEqual(@as(f64, 14.0), hylo_dyn_cell_get(shared_cell));
    try std.testing.expectEqual(@as(u64, 17), hylo_dyn_closure_layout(@bitCast(first)));
    try std.testing.expectEqual(@intFromPtr(&testClosureCode), hylo_dyn_callable_code(@bitCast(first)));
}

test "closure call propagates throw completion" {
    defer hylo_dyn_closure_reset_all();

    const env = hylo_dyn_env_create(29, 0);
    const closure = hylo_dyn_closure_create(@intFromPtr(&testThrowingClosure), env, 0);
    const no_args = [_]f64{};
    var status = false;
    var payload = hyloUndefined();
    _ = hylo_dyn_call_fn(@bitCast(closure), hyloUndefined(), &no_args, 0, &status, &payload);
    try std.testing.expect(status);
    try std.testing.expectEqual(@as(f64, 91.0), payload);
}

test "registered noncapturing callable keeps the S2a ABI" {
    defer hylo_dyn_closure_reset_all();

    const callable = hylo_dyn_function_create(@intFromPtr(&testRawFn), 1);
    const args = [_]f64{5.0};
    var status = true;
    var payload: f64 = 0.0;
    try std.testing.expectEqual(@as(f64, 8.0), hylo_dyn_call_fn(@bitCast(callable), 3.0, &args, 1, &status, &payload));
    try std.testing.expect(!status);
    try std.testing.expectEqual(@as(u64, 0), hylo_dyn_closure_layout(@bitCast(callable)));
    try std.testing.expectEqual(@intFromPtr(&testRawFn), hylo_dyn_callable_code(@bitCast(callable)));
}

test "environment convenience access preserves boxed bits" {
    defer hylo_dyn_closure_reset_all();

    const env = hylo_dyn_env_create(41, 2);
    const tagged_bits: u64 = NAN_TAG | (TAG_UNDEFINED << TAG_SHIFT);
    const tagged: f64 = @bitCast(tagged_bits);
    _ = hylo_dyn_env_init_value(env, 0, tagged);
    const cell = hylo_dyn_env_init_value(env, 1, 1.0);
    try std.testing.expectEqual(@as(usize, 2), hylo_dyn_env_slot_count(env));
    try std.testing.expectEqual(tagged_bits, @as(u64, @bitCast(hylo_dyn_env_load(env, 0))));
    hylo_dyn_env_store(env, 1, 7.0);
    try std.testing.expectEqual(@as(f64, 7.0), hylo_dyn_cell_get(cell));
    try std.testing.expectEqual(cell, hylo_dyn_env_cell(env, 1));
}
