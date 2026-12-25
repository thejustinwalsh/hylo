import type { Symbols } from "../../symbols.ts";

/** The C functions of window-phone.c. Only the libraries for phones have them. */
export const phoneSymbols = {
  hylo_phone_open: { args: ["u32"], returns: "void" },
  hylo_phone_fit: { args: ["bool", "u32", "bool"], returns: "void" },
  hylo_phone_frame_wait: { args: [], returns: "f64" },
  hylo_phone_jobs_later: { args: ["u32"], returns: "void" },
  hylo_phone_pipeline_now: { args: ["ptr"], returns: "void" },
  hylo_phone_end_jobs: { args: [], returns: "void" },
  hylo_phone_keep_window: { args: [], returns: "void" },
  hylo_phone_paused: { args: [], returns: "i32" },
  hylo_phone_leave: { args: [], returns: "void" },
  hylo_phone_safe_area: { args: ["ptr"], returns: "void" },
  hylo_phone_visible_area: { args: ["ptr"], returns: "i32" },
  hylo_phone_open_url: { args: ["ptr"], returns: "i32" },
  hylo_phone_audio: { args: [], returns: "void" },
  hylo_phone_next_touch: { args: ["ptr"], returns: "i32" },
  hylo_phone_text_before: { args: ["ptr"], returns: "void" },
  hylo_phone_text_type: { args: ["u32", "bool"], returns: "void" },
  hylo_phone_types: { args: [], returns: "i32" },
} as const satisfies Symbols;
