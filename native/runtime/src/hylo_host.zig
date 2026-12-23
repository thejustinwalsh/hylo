const std = @import("std");
const hylo_arena = @import("hylo_arena.zig");
const hylo_parallel = @import("hylo_parallel.zig");
const hylo_string_map = @import("hylo_string_map.zig");
const hylo_abstract_ops = @import("hylo_abstract_ops.zig");
const hylo_value = @import("hylo_value.zig");
const hylo_dyn_object = @import("hylo_dyn_object.zig");
const hylo_dyn_function = @import("hylo_dyn_function.zig");

// Force the arena module into the binary. The LLVM-generated object calls
// hylo_arena_init and references hylo_native_arena_offset; without this
// comptime reference Zig's dead-code elimination would drop the module.
comptime {
    _ = hylo_arena.hylo_arena_init;
    _ = hylo_arena.hylo_arena_offset_cell;
    _ = hylo_arena.hylo_arena_set_watermark;
    _ = hylo_arena.hylo_arena_reset;
    _ = &hylo_arena.hylo_native_arena_offset;
    // Force the parallel dispatch export into the binary so the LLVM object
    // can resolve hylo_parallel_dispatch at link time.
    _ = hylo_parallel.hylo_parallel_dispatch;
    // Force the string-map module into the binary so the LLVM object can
    // resolve hylo_str_intern, hylo_smap_* and related symbols at link time.
    _ = hylo_string_map.hylo_str_intern;
    _ = hylo_string_map.hylo_str_intern_n_int;
    _ = hylo_abstract_ops.hylo_to_property_key_number;
    _ = hylo_abstract_ops.hylo_box_number;
    _ = hylo_abstract_ops.hylo_to_property_key;
    _ = hylo_abstract_ops.hylo_to_number;
    _ = hylo_abstract_ops.hylo_to_boolean;
    _ = hylo_abstract_ops.hylo_typeof;
    _ = hylo_abstract_ops.hylo_add;
    _ = hylo_abstract_ops.hylo_less_than;
    _ = hylo_abstract_ops.hylo_less_than_eq;
    _ = hylo_abstract_ops.hylo_greater_than;
    _ = hylo_abstract_ops.hylo_greater_than_eq;
    _ = hylo_string_map.hylo_smap_create;
    _ = hylo_string_map.hylo_smap_set;
    _ = hylo_string_map.hylo_smap_get;
    _ = hylo_string_map.hylo_smap_has;
    _ = hylo_string_map.hylo_smap_delete;
    _ = hylo_string_map.hylo_smap_size;
    _ = hylo_string_map.hylo_smap_iter_init;
    _ = hylo_string_map.hylo_smap_iter_next;
    _ = hylo_string_map.hylo_smap_iter_key;
    _ = hylo_string_map.hylo_smap_iter_value;
    _ = hylo_string_map.hylo_smap_reset_all;
    // Force hylo_value into the binary so the NaN-box tag scheme is locked in
    // before any static-handle site hardens the untagged assumption.
    _ = hylo_value;
    // Force the dyn-object module into the binary so the LLVM object can
    // resolve hylo_dyn_obj_create, hylo_dyn_get, hylo_dyn_set, etc. at link time.
    _ = hylo_dyn_object.hylo_dyn_obj_create;
    _ = hylo_dyn_object.hylo_dyn_obj_create_with_proto;
    _ = hylo_dyn_object.hylo_dyn_get;
    _ = hylo_dyn_object.hylo_dyn_get_value;
    _ = hylo_dyn_object.hylo_dyn_get_own_property_descriptor;
    _ = hylo_dyn_object.hylo_dyn_set;
    _ = hylo_dyn_object.hylo_dyn_slot;
    _ = hylo_dyn_object.hylo_dyn_slot_get;
    _ = hylo_dyn_object.hylo_dyn_slot_set;
    _ = hylo_dyn_object.hylo_dyn_define_property;
    _ = hylo_dyn_object.hylo_dyn_delete;
    _ = hylo_dyn_object.hylo_dyn_has;
    _ = hylo_dyn_object.hylo_dyn_has_own;
    _ = hylo_dyn_object.hylo_dyn_own_keys_count;
    _ = hylo_dyn_object.hylo_dyn_own_keys_get;
    _ = hylo_dyn_object.hylo_dyn_own_property_names_count;
    _ = hylo_dyn_object.hylo_dyn_own_property_names_get;
    _ = hylo_dyn_object.hylo_dyn_own_property_symbols_count;
    _ = hylo_dyn_object.hylo_dyn_own_property_symbols_get;
    _ = hylo_dyn_object.hylo_dyn_enumerable_property_names_count;
    _ = hylo_dyn_object.hylo_dyn_enumerable_property_names_get;
    _ = hylo_dyn_object.hylo_dyn_reset_all;
    // Force the dyn-function module into the binary so the LLVM object can
    // resolve the callable and lexical-environment substrate at link time.
    _ = hylo_dyn_function.hylo_dyn_call_fn;
    _ = hylo_dyn_function.hylo_dyn_function_create;
    _ = hylo_dyn_function.hylo_dyn_cell_create;
    _ = hylo_dyn_function.hylo_dyn_cell_get;
    _ = hylo_dyn_function.hylo_dyn_cell_set;
    _ = hylo_dyn_function.hylo_dyn_env_create;
    _ = hylo_dyn_function.hylo_dyn_env_layout;
    _ = hylo_dyn_function.hylo_dyn_env_slot_count;
    _ = hylo_dyn_function.hylo_dyn_env_bind_cell;
    _ = hylo_dyn_function.hylo_dyn_env_init_value;
    _ = hylo_dyn_function.hylo_dyn_env_cell;
    _ = hylo_dyn_function.hylo_dyn_env_load;
    _ = hylo_dyn_function.hylo_dyn_env_store;
    _ = hylo_dyn_function.hylo_dyn_closure_create;
    _ = hylo_dyn_function.hylo_dyn_closure_layout;
    _ = hylo_dyn_function.hylo_dyn_callable_code;
    _ = hylo_dyn_function.hylo_dyn_completion_set;
    _ = hylo_dyn_function.hylo_dyn_closure_reset_all;
    _ = hylo_value.hylo_is_undefined;
    _ = hylo_value.hylo_is_array;
    _ = hylo_dyn_object.hylo_dyn_private_get;
    _ = hylo_dyn_object.hylo_dyn_private_set;
    _ = hylo_dyn_object.hylo_dyn_private_define;
    _ = hylo_dyn_object.hylo_dyn_private_has;
    _ = hylo_dyn_object.hylo_dyn_private_define_accessor;
    _ = hylo_dyn_object.hylo_dyn_receiver_handle;
    _ = hylo_dyn_object.hylo_dyn_has_own_value;
    _ = hylo_dyn_object.hylo_dyn_delete_value;
    _ = hylo_dyn_object.hylo_dyn_get_own_property_descriptor_value;
    _ = hylo_value.hylo_strict_eq;
    _ = hylo_value.hylo_strict_ne;
    _ = hylo_value.hylo_same_value;
}

extern fn hylo_native_main() c_int;

pub fn main() void {
    _ = hylo_native_main();
}

pub const ABI_VERSION: u32 = 1;

pub const HostFeature = enum(u8) {
    wintertc_minimum_common_api,
    bun_interop,
    ubrowser_interop,
    sdl,
    sdl_image,
    windowing,
    fullscreen,
    vsync,
    canvas,
    image,
    angle,
    webgl,
    audio,
    gamepad,
    input,
    local_url_storage,
    asset_loading,
    worker,
    wasm,
    fetch,
    xhr,
    websocket,
    http_client,
};

pub const HostCall = struct {
    id: []const u8,
    namespace: []const u8,
    effect_class: []const u8,
    thread_affinity: []const u8,
    failure_mode: []const u8,
    may_reenter_js: bool,
    may_trigger_gc: bool,
};

pub const required_features = [_]HostFeature{
    .wintertc_minimum_common_api,
    .bun_interop,
    .ubrowser_interop,
    .sdl,
    .sdl_image,
    .windowing,
    .fullscreen,
    .vsync,
    .canvas,
    .image,
    .angle,
    .webgl,
    .audio,
    .gamepad,
    .input,
    .local_url_storage,
    .asset_loading,
    .worker,
    .wasm,
    .fetch,
    .xhr,
    .websocket,
    .http_client,
};

pub const required_host_calls = [_]HostCall{
    .{
        .id = "audio.createContext",
        .namespace = "audio",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "audio device unavailable",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "asset.fetch",
        .namespace = "network",
        .effect_class = "io",
        .thread_affinity = "any",
        .failure_mode = "fetch or local URL policy failure",
        .may_reenter_js = true,
        .may_trigger_gc = true,
    },
    .{
        .id = "canvas.getContext",
        .namespace = "canvas",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "unsupported context",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "image.decode",
        .namespace = "image",
        .effect_class = "allocation",
        .thread_affinity = "any",
        .failure_mode = "decode failure",
        .may_reenter_js = false,
        .may_trigger_gc = true,
    },
    .{
        .id = "raf.request",
        .namespace = "runtime",
        .effect_class = "schedule",
        .thread_affinity = "main",
        .failure_mode = "none",
        .may_reenter_js = true,
        .may_trigger_gc = false,
    },
    .{
        .id = "sdl.createWindow",
        .namespace = "sdl",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "SDL window creation failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "sdl.pollEvent",
        .namespace = "sdl",
        .effect_class = "input",
        .thread_affinity = "main",
        .failure_mode = "none",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "storage.localUrlWrite",
        .namespace = "storage",
        .effect_class = "io",
        .thread_affinity = "any",
        .failure_mode = "undeclared or read-only URL prefix",
        .may_reenter_js = false,
        .may_trigger_gc = true,
    },
    .{
        .id = "webgl.createForWindow",
        .namespace = "angle",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "ANGLE binding invocation failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "webgl.swapBuffers",
        .namespace = "angle",
        .effect_class = "present",
        .thread_affinity = "main",
        .failure_mode = "ANGLE binding invocation failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.create",
        .namespace = "window",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "platform window creation failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.destroy",
        .namespace = "window",
        .effect_class = "host-handle",
        .thread_affinity = "main",
        .failure_mode = "platform window destruction failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setBorderless",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform borderless update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setBounds",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform bounds update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.getBounds",
        .namespace = "window",
        .effect_class = "query",
        .thread_affinity = "main",
        .failure_mode = "window handle unavailable",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setFullscreen",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform fullscreen transition failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setMaxSize",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform max-size update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setMinSize",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform min-size update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setResizable",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform resizable update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setTitle",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform title update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.setVsync",
        .namespace = "window",
        .effect_class = "present",
        .thread_affinity = "main",
        .failure_mode = "swap interval update failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.show",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform show failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.hide",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform hide failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.focus",
        .namespace = "window",
        .effect_class = "state",
        .thread_affinity = "main",
        .failure_mode = "platform focus failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.requestUserMove",
        .namespace = "window",
        .effect_class = "input",
        .thread_affinity = "main",
        .failure_mode = "platform user-move request failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "window.requestUserResize",
        .namespace = "window",
        .effect_class = "input",
        .thread_affinity = "main",
        .failure_mode = "platform user-resize request failure",
        .may_reenter_js = false,
        .may_trigger_gc = false,
    },
    .{
        .id = "worker.spawn",
        .namespace = "runtime",
        .effect_class = "thread",
        .thread_affinity = "any",
        .failure_mode = "worker startup failure",
        .may_reenter_js = true,
        .may_trigger_gc = true,
    },
    .{
        .id = "wasm.instantiate",
        .namespace = "runtime",
        .effect_class = "allocation",
        .thread_affinity = "any",
        .failure_mode = "wasm compile or import failure",
        .may_reenter_js = true,
        .may_trigger_gc = true,
    },
    .{
        .id = "websocket.open",
        .namespace = "network",
        .effect_class = "io",
        .thread_affinity = "any",
        .failure_mode = "socket open failure",
        .may_reenter_js = true,
        .may_trigger_gc = true,
    },
    .{
        .id = "xhr.send",
        .namespace = "network",
        .effect_class = "io",
        .thread_affinity = "any",
        .failure_mode = "fetch or abort failure",
        .may_reenter_js = true,
        .may_trigger_gc = true,
    },
};

pub export fn hylo_host_abi_version() u32 {
    return ABI_VERSION;
}

pub export fn hylo_host_required_feature_count() usize {
    return required_features.len;
}

pub export fn hylo_host_required_call_count() usize {
    return required_host_calls.len;
}

test "host ABI exposes the v0 networking surface" {
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .fetch) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .xhr) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .websocket) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .http_client) != null);
}

test "host ABI exposes the v0 app shell surface" {
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .windowing) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .fullscreen) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .vsync) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .audio) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .gamepad) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .input) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .local_url_storage) != null);
    try std.testing.expect(std.mem.indexOfScalar(HostFeature, &required_features, .asset_loading) != null);
}

test "host ABI requires webgl and host-call tables to match manifest expectations" {
    var has_angle_create_for_window = false;
    var has_angle_swap_buffers = false;
    for (required_host_calls) |entry| {
        if (std.mem.eql(u8, entry.id, "webgl.createForWindow")) {
            has_angle_create_for_window = true;
        } else if (std.mem.eql(u8, entry.id, "webgl.swapBuffers")) {
            has_angle_swap_buffers = true;
        }
    }
    try std.testing.expect(has_angle_create_for_window);
    try std.testing.expect(has_angle_swap_buffers);
    try std.testing.expectEqual(@as(usize, 30), hylo_host_required_call_count());
}

test "host ABI targets browser and WinterCG surface" {
    try std.testing.expectEqual(@as(u32, 1), hylo_host_abi_version());
    try std.testing.expectEqual(required_features.len, hylo_host_required_feature_count());
}
