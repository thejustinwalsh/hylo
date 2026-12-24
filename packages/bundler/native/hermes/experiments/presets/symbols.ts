// The only declaration of the C functions. The Bun preset gives it to bun:ffi.
// externs.ts turns it into Static Hermes externs when the app is built.
type Type = "ptr" | "cstring" | "i32" | "u32" | "u64" | "f32" | "bool" | "void";
const f = <const A extends readonly Type[], const R extends Type>(args: A, returns: R) => ({
  args,
  returns,
});

export const symbols = {
  hylo_window_error: f([], "cstring"),
  hylo_window_create: f(["ptr", "ptr", "i32", "i32", "bool", "bool"], "ptr"),
  hylo_window_pump: f(["ptr"], "i32"),
  hylo_window_metrics: f(["ptr", "ptr"], "i32"),
  hylo_window_request_adapter: f(["ptr"], "ptr"),
  hylo_window_preferred_format: f(["ptr"], "u32"),
  hylo_window_configure: f(["ptr", "ptr", "u32", "u64", "u32"], "i32"),
  hylo_window_acquire: f(["ptr", "ptr"], "u32"),
  hylo_window_present: f(["ptr"], "i32"),
  hylo_request_device: f(["ptr", "ptr"], "ptr"),
  hylo_offscreen_texture: f(["ptr", "u32", "u32", "u32"], "ptr"),
  hylo_read_pixel: f(["ptr", "ptr", "ptr"], "i32"),
  wgpuCreateInstance: f(["ptr"], "ptr"),
  wgpuDeviceGetQueue: f(["ptr"], "ptr"),
  wgpuDeviceCreateCommandEncoder: f(["ptr", "ptr"], "ptr"),
  wgpuTextureCreateView: f(["ptr", "ptr"], "ptr"),
  wgpuTextureViewRelease: f(["ptr"], "void"),
  wgpuTextureRelease: f(["ptr"], "void"),
  wgpuCommandEncoderBeginRenderPass: f(["ptr", "ptr"], "ptr"),
  wgpuCommandEncoderFinish: f(["ptr", "ptr"], "ptr"),
  wgpuCommandEncoderRelease: f(["ptr"], "void"),
  wgpuRenderPassEncoderEnd: f(["ptr"], "void"),
  wgpuRenderPassEncoderRelease: f(["ptr"], "void"),
  wgpuQueueSubmit: f(["ptr", "u64", "ptr"], "void"),
  wgpuCommandBufferRelease: f(["ptr"], "void"),
};

/** An address. Only the runtime preset knows how it is stored. */
export type Pointer = { readonly pointer: unique symbol };
interface Values {
  ptr: Pointer | null;
  cstring: string;
  i32: number;
  u32: number;
  u64: number;
  f32: number;
  bool: boolean;
  void: void;
}
type Table = typeof symbols;
export type Calls = {
  [K in keyof Table]: (
    ...args: { -readonly [I in keyof Table[K]["args"]]: Values[Table[K]["args"][I] & Type] }
  ) => Values[Table[K]["returns"]];
};

/** What each runtime preset implements. Everything native goes through it. */
export interface Native {
  readonly calls: Calls;
  /** The address of a typed array's bytes, valid while the array lives. */
  ptr(view: ArrayBufferView): Pointer;
  /** Write an address into a C struct, and read one from it. null is 0. */
  store(struct: DataView, offset: number, pointer: Pointer | null): void;
  load(struct: DataView, offset: number): Pointer | null;
}
