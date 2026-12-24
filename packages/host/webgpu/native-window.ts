import { dlopen, ptr, type Pointer } from "bun:ffi";
import { join } from "node:path";
import { libraryDirectory } from "./host-paths.ts";
import { asPointer } from "./ffi-pointer.ts";
import { keyFromSdl, type NativeKey } from "./keys.ts";

const ffi = dlopen(join(libraryDirectory, "libhylo_webgpu_window.dylib"), {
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
});
const native = ffi.symbols;

export type SurfaceFormat = "bgra8unorm" | "rgba8unorm";
export type AlphaMode = "opaque" | "premultiplied";
export interface Metrics {
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
}
export const acquireStatus = {
  optimal: 1,
  suboptimal: 2,
  timeout: 3,
  outdated: 4,
  lost: 5,
  error: 6,
  occluded: 0x00030001,
} as const;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error(String(native.hylo_window_error()));
}

export class NativeWindow {
  #window: Pointer | null;
  #sizes = new Int32Array(4);
  #xy = new Float32Array(2);
  #texture = new BigUint64Array(1);
  #key = new Uint32Array(5);

  constructor(
    instance: Pointer,
    options: {
      title: string;
      width: number;
      height: number;
      offscreen?: boolean;
      hidden?: boolean;
    },
  ) {
    const title = Buffer.from(options.title + "\0");
    this.#window = asPointer(
      native.hylo_window_create(
        instance,
        ptr(title),
        options.width,
        options.height,
        options.offscreen === true || options.hidden === true,
        options.offscreen === true,
      ),
    );
    check(this.#window);
  }

  get handle(): Pointer {
    if (!this.#window) throw new Error("Window is closed");
    return this.#window;
  }

  pump(): boolean {
    const result = native.hylo_window_pump(this.handle);
    if (result < 0) throw new Error(String(native.hylo_window_error()));
    return result !== 0;
  }

  metrics(): Metrics {
    check(native.hylo_window_metrics(this.handle, ptr(this.#sizes)));
    return {
      width: this.#sizes[0]!,
      height: this.#sizes[1]!,
      pixelWidth: this.#sizes[2]!,
      pixelHeight: this.#sizes[3]!,
    };
  }

  resize(width: number, height: number): void {
    check(native.hylo_window_resize(this.handle, width, height));
  }

  setVisible(visible: boolean): void {
    check(native.hylo_window_set_visible(this.handle, visible));
  }

  setOpacity(opacity: number): void {
    check(native.hylo_window_set_opacity(this.handle, opacity));
  }

  get hidden(): boolean {
    return native.hylo_window_hidden(this.handle) !== 0;
  }

  pointer() {
    const buttons = native.hylo_window_pointer(this.handle, ptr(this.#xy));
    return { clientX: this.#xy[0]!, clientY: this.#xy[1]!, buttons };
  }

  /** Take the keys received by the last pump, oldest first. */
  *keys(): Generator<NativeKey> {
    while (native.hylo_window_next_key(this.handle, ptr(this.#key))) {
      const [scancode, keycode, modifiers, down, repeat] = this.#key;
      yield keyFromSdl(scancode!, keycode!, modifiers!, down !== 0, repeat !== 0);
    }
  }

  /** Queue a key press or release through SDL, for scripted runs. */
  pushKey(scancode: number, down: boolean): void {
    check(native.hylo_window_push_key(this.handle, scancode, down));
  }

  requestAdapter(): Pointer {
    const adapter = asPointer(native.hylo_window_request_adapter(this.handle));
    check(adapter);
    return adapter;
  }

  preferredFormat(): SurfaceFormat {
    const result = native.hylo_window_preferred_format(this.handle);
    if (result === 1) return "bgra8unorm";
    if (result === 2) return "rgba8unorm";
    throw new Error("Window has no supported surface format");
  }

  configure(device: Pointer, format: SurfaceFormat, usage: number, alpha: AlphaMode): void {
    check(
      native.hylo_window_configure(
        this.handle,
        device,
        format === "bgra8unorm" ? 1 : 2,
        BigInt(usage),
        alpha === "premultiplied" ? 1 : 0,
      ),
    );
  }

  unconfigure(): void {
    check(native.hylo_window_unconfigure(this.handle));
  }

  acquire(): { status: number; texture: Pointer | null } {
    this.#texture[0] = 0n;
    const status = native.hylo_window_acquire(this.handle, ptr(this.#texture));
    return { status, texture: asPointer(this.#texture[0]!) };
  }

  present(): void {
    check(native.hylo_window_present(this.handle));
  }

  discard(): void {
    native.hylo_window_discard(this.handle);
  }

  close(): void {
    if (!this.#window) return;
    native.hylo_window_close(this.#window);
    this.#window = null;
  }
}
