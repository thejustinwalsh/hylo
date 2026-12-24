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
  hylo_window_set_opacity: { args: ["ptr", "f32"], returns: "i32" },
  hylo_window_hidden: { args: ["ptr"], returns: "i32" },
  hylo_window_pointer: { args: ["ptr", "ptr"], returns: "u32" },
  hylo_window_next_key: { args: ["ptr", "ptr"], returns: "i32" },
  hylo_window_push_key: { args: ["ptr", "u32", "bool"], returns: "i32" },
  hylo_window_request_adapter: { args: ["ptr"], returns: "ptr" },
  hylo_window_preferred_format: { args: ["ptr"], returns: "u32" },
  hylo_window_configure: { args: ["ptr", "ptr", "u32", "u64", "u32"], returns: "i32" },
  hylo_window_unconfigure: { args: ["ptr"], returns: "i32" },
  hylo_window_acquire: { args: ["ptr", "ptr"], returns: "u32" },
  hylo_window_present: { args: ["ptr"], returns: "i32" },
  hylo_window_discard: { args: ["ptr"], returns: "void" },
} as const satisfies Symbols;
