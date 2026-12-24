// The functions of src/lib.rs, for print-externs.ts.
import { FFIType } from "bun:ffi";
const { f64, ptr, u32, void: none } = FFIType;
export const audioSymbols = {
  hylo_audio_offline: { args: [u32, u32, f64], returns: ptr },
  hylo_audio_silent: { args: [], returns: ptr },
  hylo_audio_time: { args: [ptr], returns: f64 },
  hylo_audio_node: { args: [ptr, u32, f64], returns: ptr },
  hylo_audio_param: { args: [ptr, u32], returns: ptr },
  hylo_audio_value: { args: [ptr], returns: f64 },
  hylo_audio_change: { args: [ptr, u32, f64, f64, f64], returns: none },
  hylo_audio_connect: { args: [ptr, ptr], returns: none },
  hylo_audio_type: { args: [ptr, u32], returns: none },
  hylo_audio_buffer: { args: [ptr, ptr, u32, u32, f64, u32], returns: none },
  hylo_audio_start: { args: [ptr, f64], returns: none },
  hylo_audio_stop: { args: [ptr, f64], returns: none },
  hylo_audio_render: { args: [ptr, ptr], returns: u32 },
  hylo_audio_free_node: { args: [ptr], returns: none },
  hylo_audio_free: { args: [ptr], returns: none },
};
export const tables = [audioSymbols];
