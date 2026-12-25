import type { Symbols } from "../runtime/symbols.ts";

/** The C functions of window.c and surface.c. */
export const windowSymbols = {
  hylo_window_error: { args: [], returns: "cstring" },
  hylo_window_create: { args: ["ptr", "ptr", "i32", "i32", "bool", "bool"], returns: "ptr" },
  hylo_window_close: { args: ["ptr"], returns: "void" },
  hylo_window_pump: { args: ["ptr"], returns: "i32" },
  hylo_window_metrics: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_resize: { args: ["ptr", "i32", "i32"], returns: "i32" },
  hylo_window_set_visible: { args: ["ptr", "bool"], returns: "i32" },
  hylo_window_set_icon: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_set_opacity: { args: ["ptr", "f32"], returns: "i32" },
  hylo_window_hidden: { args: ["ptr"], returns: "i32" },
  hylo_window_next_pointer: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_state: { args: ["ptr"], returns: "u32" },
  hylo_window_set_title: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_take_drop: { args: ["ptr", "ptr"], returns: "u32" },
  hylo_window_dropped: { args: ["ptr", "ptr"], returns: "ptr" },
  hylo_window_choose_files: { args: ["ptr", "ptr", "bool", "bool"], returns: "i32" },
  hylo_window_chosen: { args: ["ptr", "ptr"], returns: "ptr" },
  hylo_window_set_fullscreen: { args: ["ptr", "bool"], returns: "i32" },
  hylo_window_lock_pointer: { args: ["ptr", "bool"], returns: "i32" },
  hylo_window_set_cursor: { args: ["ptr", "i32"], returns: "i32" },
  hylo_window_set_image_cursor: {
    args: ["ptr", "ptr", "i32", "i32", "i32", "i32"],
    returns: "i32",
  },
  hylo_window_start_gamepads: { args: ["ptr"], returns: "i32" },
  hylo_window_gamepad: { args: ["ptr", "u32", "ptr"], returns: "u32" },
  hylo_window_gamepad_name: { args: ["ptr", "u32"], returns: "cstring" },
  hylo_window_shake_gamepad: { args: ["ptr", "u32", "f32", "f32", "u32"], returns: "i32" },
  hylo_window_next_key: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_text_input: { args: ["ptr", "bool", "i32", "i32", "i32", "i32"], returns: "i32" },
  hylo_window_clipboard: { args: ["ptr"], returns: "cstring" },
  hylo_window_open_url: { args: ["ptr"], returns: "i32" },
  hylo_window_start_program: { args: ["ptr"], returns: "i32" },
  hylo_window_set_clipboard: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_push_key: { args: ["ptr", "u32", "bool"], returns: "i32" },
  hylo_window_request_adapter: { args: ["ptr"], returns: "ptr" },
  hylo_window_preferred_format: { args: ["ptr"], returns: "u32" },
  hylo_window_configure: { args: ["ptr", "ptr", "u32", "u64", "u32"], returns: "i32" },
  hylo_window_unconfigure: { args: ["ptr"], returns: "i32" },
  hylo_window_acquire: { args: ["ptr", "ptr"], returns: "u32" },
  hylo_window_present: { args: ["ptr"], returns: "i32" },
  hylo_window_discard: { args: ["ptr"], returns: "void" },
} as const satisfies Symbols;

/** The C functions of shaders.m. Only the macOS library has them. */
export const shaderSymbols = {
  hylo_shaders_open: { args: ["ptr", "i32"], returns: "i32" },
  hylo_shaders_counts: { args: ["ptr"], returns: "void" },
  hylo_shaders_note: { args: [], returns: "cstring" },
  hylo_shaders_save: { args: [], returns: "i32" },
} as const satisfies Symbols;

/** The C functions of audio-device.c. Only the macOS library has them. */
export const audioSymbols = {
  hylo_audio_prepare: { args: [], returns: "void" },
  hylo_audio_output: { args: ["ptr", "ptr"], returns: "i32" },
} as const satisfies Symbols;

/** The C functions of window.c. */
export const pipelineSymbols = {
  hylo_pipeline_start: { args: ["ptr", "ptr", "bool"], returns: "ptr" },
  hylo_pipeline_done: { args: ["ptr"], returns: "bool" },
  hylo_pipeline_error: { args: ["ptr"], returns: "cstring" },
  hylo_pipeline_take: { args: ["ptr"], returns: "ptr" },
} as const satisfies Symbols;
