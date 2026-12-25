import { CString, openLibrary, ptr, type Pointer } from "../runtime/bun.ts";
import { windowLibrary } from "./host-paths.ts";
import { asPointer } from "./ffi-pointer.ts";
import { keyFromSdl, modifiersFromSdl, type NativeKey } from "./keys.ts";
import { windowSymbols } from "./window-symbols.ts";

const native = openLibrary(windowLibrary(), windowSymbols);

export type SurfaceFormat = "bgra8unorm" | "rgba8unorm";
export type AlphaMode = "opaque" | "premultiplied";
export interface Metrics {
  /** The part that the page can show, when something such as a keyboard covers the rest. */
  visible?: { left: number; top: number; width: number; height: number };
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

const pointerKinds = ["", "move", "down", "up", "wheel", "leave"] as const;
export interface NativePointer {
  kind: (typeof pointerKinds)[number];
  clientX: number;
  clientY: number;
  /** How far the pointer moved, or how far the page scrolls. */
  dx: number;
  dy: number;
  button: number;
  buttons: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** SDL_SystemCursor by the name in CSS. Any other name gets the default pointer. */
const cursors: Record<string, number> = {
  text: 1,
  "vertical-text": 1,
  wait: 2,
  crosshair: 3,
  cell: 3,
  progress: 4,
  "nwse-resize": 5,
  "nesw-resize": 6,
  "ew-resize": 7,
  "col-resize": 7,
  "ns-resize": 8,
  "row-resize": 8,
  move: 9,
  "all-scroll": 9,
  grab: 9,
  grabbing: 9,
  "not-allowed": 10,
  "no-drop": 10,
  pointer: 11,
  "nw-resize": 12,
  "n-resize": 13,
  "ne-resize": 14,
  "e-resize": 15,
  "se-resize": 16,
  "s-resize": 17,
  "sw-resize": 18,
  "w-resize": 19,
};

export class NativeWindow {
  #window: Pointer | null;
  #sizes = new Int32Array(4);
  #pointer = new Float32Array(9);
  #gamepad = new Float32Array(21);
  #cursor: string | object = "default";
  #texture = new BigUint64Array(1);
  #key = new Uint32Array(18);
  #typing = "undefined";

  constructor(
    instance: Pointer,
    options: {
      title: string;
      width: number;
      height: number;
      offscreen?: boolean;
      hidden?: boolean;
      /** A PNG file for the window's icon. */
      icon?: string;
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
    if (options.icon && !native.hylo_window_set_icon(this.handle, ptr(Buffer.from(options.icon + "\0"))))
      console.warn(String(native.hylo_window_error()));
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

  get state(): { hidden: boolean; focused: boolean; fullscreen: boolean; dark: boolean } {
    const bits = native.hylo_window_state(this.handle);
    const [hidden, focused, fullscreen, dark] = [1, 2, 4, 8].map((bit) => (bits & bit) !== 0);
    return { hidden: hidden!, focused: focused!, fullscreen: fullscreen!, dark: dark! };
  }

  setTitle(title: string): void {
    check(native.hylo_window_set_title(this.handle, ptr(Buffer.from(title + "\0"))));
  }

  /** What the player dragged over the window since the last call, in order. */
  *drops(): Generator<{ kind: "over" | "leave" | "drop"; x: number; y: number; files: string[] }> {
    const bits = native.hylo_window_take_drop(this.handle, ptr(this.#pointer));
    const [x, y] = this.#pointer as unknown as [number, number];
    if (bits & 1) yield { kind: "over", x, y, files: [] };
    if (bits & 4)
      yield { kind: "drop", x, y, files: this.#paths(native.hylo_window_dropped) ?? [] };
    else if (bits & 2) yield { kind: "leave", x, y, files: [] };
  }
  /** Let the player choose files, of `types` such as `png` or of any type. */
  chooseFiles(types: string[], many: boolean, folder = false): void {
    const list = ptr(Buffer.from(types.join(";") + "\0"));
    check(native.hylo_window_choose_files(this.handle, list, many, folder));
  }
  /** The files that the player chose, which can be none, or undefined until then. */
  chosenFiles(): string[] | undefined {
    return this.#paths(native.hylo_window_chosen);
  }
  #paths(read: (window: Pointer, size: Pointer) => Pointer | bigint | null): string[] | undefined {
    const size = new BigUint64Array(1);
    const data = asPointer(read(this.handle, ptr(size)));
    if (!data) return undefined;
    const length = Number(size[0]);
    return length ? new CString(data, 0, length - 1).toString().split("\0") : [];
  }

  setFullscreen(on: boolean): void {
    check(native.hylo_window_set_fullscreen(this.handle, on));
  }

  /** Hide the pointer and keep it in place. Its events still tell how far it moves. */
  lockPointer(on: boolean): void {
    check(native.hylo_window_lock_pointer(this.handle, on));
  }

  /** Show the pointer in a shape of CSS. The page asks in each frame. */
  setCursor(name: string): void {
    if (name === this.#cursor) return;
    this.#cursor = name;
    check(native.hylo_window_set_cursor(this.handle, name === "none" ? -1 : (cursors[name] ?? 0)));
  }

  /** Show an image as the pointer. The page asks in each frame, with the same object. */
  setImageCursor(image: { width: number; height: number; data: Uint8Array; x: number; y: number }) {
    if (image === this.#cursor) return;
    this.#cursor = image;
    const { width, height, data, x, y } = image;
    check(native.hylo_window_set_image_cursor(this.handle, data, width, height, x, y));
  }

  startGamepads(): void {
    check(native.hylo_window_start_gamepads(this.handle));
  }
  /** The buttons and axes of the gamepad in a place. They change with the next call. */
  gamepad(index: number): { number: number; values: Float32Array } | undefined {
    const number = native.hylo_window_gamepad(this.handle, index, ptr(this.#gamepad));
    return number ? { number, values: this.#gamepad } : undefined;
  }
  gamepadName(index: number): string {
    return String(native.hylo_window_gamepad_name(this.handle, index));
  }
  shakeGamepad(index: number, strong: number, weak: number, millis: number): boolean {
    const time = Math.min(5000, Math.max(0, Math.round(millis)));
    return native.hylo_window_shake_gamepad(this.handle, index, strong, weak, time) !== 0;
  }

  /** Take the pointer events received by the last pump, oldest first. */
  *pointerEvents(): Generator<NativePointer> {
    while (native.hylo_window_next_pointer(this.handle, ptr(this.#pointer))) {
      const [kind, clientX, clientY, dx, dy, button, buttons, modifiers] = this.#pointer;
      yield {
        kind: pointerKinds[kind!]!,
        clientX: clientX!,
        clientY: clientY!,
        dx: dx!,
        dy: dy!,
        button: button!,
        buttons: buttons!,
        ...modifiersFromSdl(modifiers!),
      };
    }
  }

  /** Take the keys received by the last pump, oldest first. */
  *keys(): Generator<NativeKey | { text: string; caret?: [number, number] }> {
    for (let kind; (kind = native.hylo_window_next_key(this.handle, ptr(this.#key))); ) {
      if (kind >= 2) {
        const text = new TextDecoder().decode(new Uint8Array(this.#key.buffer, 4, this.#key[0]));
        const [start, length] = [this.#key[16]! | 0, this.#key[17]! | 0];
        yield kind === 2 ? { text } : { text, caret: [start, start + Math.max(0, length)] };
        continue;
      }
      const [scancode, keycode, modifiers, down, repeat] = this.#key;
      yield keyFromSdl(scancode!, keycode!, modifiers!, down !== 0, repeat !== 0);
    }
  }

  /** Receive typed text, for a field at `area`, or stop. */
  setTextInput(area?: { x: number; y: number; width: number; height: number }): void {
    const values = area && [area.x, area.y, area.width, area.height].map(Math.round);
    // The page asks in each frame.
    if (String(values) === this.#typing) return;
    this.#typing = String(values);
    const [x, y, width, height] = values ?? [0, 0, 0, 0];
    check(native.hylo_window_text_input(this.handle, !!area, x!, y!, width!, height!));
  }

  get clipboard(): string {
    return String(native.hylo_window_clipboard(this.handle));
  }
  set clipboard(text: string) {
    check(native.hylo_window_set_clipboard(this.handle, ptr(Buffer.from(text + "\0"))));
  }

  /** Open an address in the player's browser. */
  openUrl(url: string): void {
    check(native.hylo_window_open_url(ptr(Buffer.from(url + "\0"))));
  }
  /** Start a program that goes on without this one. */
  startProgram(...command: string[]): void {
    check(native.hylo_window_start_program(ptr(Buffer.from(command.join("\n") + "\0"))));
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
