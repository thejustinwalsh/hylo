// wgpu-bun does not export this table. bun-ffi.ts compares the one that
// wgpu-bun asks for with this one, so a difference is an error at the start.
import type { Table } from "./externs.ts";

export const shimSymbols: Table = {
  wgpu_bun_shim_instance_request_adapter: { args: ["ptr", "ptr", "ptr"], returns: "u64" },
  wgpu_bun_shim_adapter_request_device: { args: ["ptr", "ptr", "ptr"], returns: "u64" },
  wgpu_bun_shim_buffer_map_async: { args: ["ptr", "u64", "u64", "u64", "ptr"], returns: "u64" },
  wgpu_bun_shim_device_pop_error_scope: { args: ["ptr", "ptr"], returns: "u64" },
  wgpu_bun_shim_queue_on_submitted_work_done: { args: ["ptr", "ptr"], returns: "u64" },
  wgpu_bun_shim_adapter_info_free_members: { args: ["ptr"], returns: "void" },
  wgpu_bun_shim_supported_features_free_members: { args: ["ptr"], returns: "void" },
  wgpu_bun_shim_abi_version: { args: [], returns: "u32" },
  wgpu_bun_shim_target_generation: { args: [], returns: "u32" },
  wgpu_bun_shim_sizeof: { args: ["u32"], returns: "u64" },
  wgpu_bun_shim_open: { args: ["ptr", "u64"], returns: "i32" },
  wgpu_bun_shim_is_open: { args: [], returns: "i32" },
  wgpu_bun_shim_last_error: { args: ["ptr", "u64"], returns: "u64" },
  wgpu_bun_shim_set_callback: { args: ["u32", "ptr"], returns: "i32" },
  wgpu_bun_shim_trampoline: { args: ["u32"], returns: "ptr" },
};

// Private render pass operations available in kits with the packet transport.
export const packetSymbols: Table = {
  hylo_packets_enabled: { args: [], returns: "u32" },
  hylo_packets_open: { args: [], returns: "ptr" },
  hylo_packets_close: { args: ["ptr"], returns: "void" },
  hylo_packets_bind: { args: ["ptr", "u32", "ptr"], returns: "u32" },
  hylo_packets_unbind: { args: ["ptr", "u32"], returns: "void" },
  hylo_packets_play: { args: ["ptr", "ptr", "ptr", "u32", "ptr", "u32"], returns: "i32" },
};
