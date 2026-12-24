// An AudioContext that does not open the output device inside its constructor.
//
// The native constructor is synchronous. Its first call in a process costs
// 100 to 190 ms: about 60 ms builds a table once, about 80 ms connects to the
// audio server, and about 50 ms creates and starts the output unit. A game
// makes its context on the first click, so that time landed in one frame.
//
// prepareAudio pays the first two costs while the app loads. The constructor
// here then starts on the silent sink, suspended, and moves to the real device
// on the library's own background task. Until the device is open the context
// reads as a new Web Audio context does: state "suspended", currentTime 0.
import { dlopen, ptr } from "bun:ffi";
import { join } from "node:path";
import * as native from "node-web-audio-api";
import { libraryDirectory } from "../host-paths.ts";

type Handler = ((event: Event) => void) | null;
interface NativeContext extends EventTarget {
  readonly state: string;
  readonly sinkId: unknown;
  readonly destination: object;
  onstatechange: Handler;
  onsinkchange: Handler;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  setSinkId(sinkId: unknown): Promise<void>;
}
interface Options {
  latencyHint?: unknown;
  sampleRate?: number;
  sinkId?: unknown;
}
const Native = native.AudioContext as unknown as new (options?: Options) => NativeContext;

function openDevice() {
  try {
    return dlopen(join(libraryDirectory, "libhylo_webgpu_window.dylib"), {
      hylo_audio_prepare: { args: [], returns: "void" },
      hylo_audio_output: { args: ["ptr", "ptr"], returns: "i32" },
    }).symbols;
  } catch {
    // An older window library. Contexts then open the device in the constructor.
    return undefined;
  }
}
const device = openDevice();
const rate = new Float64Array(1);
const channels = new Uint32Array(1);

/** The default output device, once the audio server is connected. */
function output(): { sampleRate: number; channels: number } | undefined {
  if (!device?.hylo_audio_output(ptr(rate), ptr(channels))) return undefined;
  return { sampleRate: rate[0]!, channels: channels[0]! };
}

let prepared = false;
/** Pay the once-per-process audio costs now. Call while the app loads, not in a frame. */
export function prepareAudio(): void {
  if (prepared) return;
  prepared = true;
  device?.hylo_audio_prepare();
  // The first context of a process builds a table for about 60 ms. A context
  // on the silent sink builds the same table and touches no device.
  void new Native({ sinkId: { type: "none" } }).close().catch(() => {});
}

export class AudioContext extends Native {
  // True from construction until the device is open.
  #opening = false;
  #opened: Promise<void> = Promise.resolve();
  // What the caller last asked for. A context starts by itself, as it did before.
  #run = true;
  // The move to the device reports itself a little after it is done.
  #sinkEvent = false;
  #settling = false;

  constructor(options?: Options) {
    // A caller that names a sink gets exactly the library's behaviour.
    const plain = options === undefined || (typeof options === "object" && options !== null);
    const found = plain && options?.sinkId === undefined ? output() : undefined;
    super(
      found
        ? {
            ...options,
            sampleRate: options?.sampleRate ?? found.sampleRate,
            sinkId: { type: "none" },
          }
        : options,
    );
    if (!found) return;
    this.#opening = true;
    // The silent sink reports 32 channels. Report the device's, as before.
    Object.defineProperty(this.destination, "maxChannelCount", {
      configurable: true,
      enumerable: true,
      get: () => found.channels,
    });
    this.#opened = this.#open();
  }

  async #open(): Promise<void> {
    try {
      // Suspended, so nothing scheduled meanwhile is rendered into the silent sink.
      await super.suspend();
      await super.setSinkId("");
      this.#sinkEvent = true;
    } catch (error) {
      console.warn(`[audio] the output device did not open: ${String(error)}`);
    }
    this.#settling = true;
    this.#opening = false;
    if (this.#run && super.state === "suspended") await super.resume().catch(() => {});
  }

  override get state(): string {
    return this.#opening ? "suspended" : super.state;
  }

  override get sinkId(): unknown {
    return this.#opening ? "" : super.sinkId;
  }

  override async resume(): Promise<void> {
    this.#run = true;
    if (this.#opening) return this.#opened;
    return super.resume();
  }

  override async suspend(): Promise<void> {
    this.#run = false;
    if (this.#opening) return this.#opened;
    return super.suspend();
  }

  override async close(): Promise<void> {
    this.#run = false;
    await this.#opened;
    return super.close();
  }

  override async setSinkId(sinkId: unknown): Promise<void> {
    await this.#opened;
    return super.setSinkId(sinkId);
  }

  // Moving to the device makes state and sink events of its own. They are not
  // changes the page can see, so neither listeners nor handlers receive them.
  #hidesState(): boolean {
    return this.#opening || (this.#settling && super.state === "suspended");
  }

  #hidesSink(): boolean {
    return this.#opening || this.#sinkEvent;
  }

  override dispatchEvent(event: Event): boolean {
    if (event.type === "statechange") {
      if (this.#hidesState()) return true;
      this.#settling = false;
    } else if (event.type === "sinkchange" && this.#hidesSink()) {
      if (!this.#opening) this.#sinkEvent = false;
      return true;
    }
    return super.dispatchEvent(event);
  }

  // The library reads a handler through these getters just before it calls it
  // and dispatches the event, so a handler reads as null for a hidden event.
  override get onstatechange(): Handler {
    return this.#hidesState() ? null : super.onstatechange;
  }

  override set onstatechange(value: Handler) {
    super.onstatechange = value;
  }

  override get onsinkchange(): Handler {
    return this.#hidesSink() ? null : super.onsinkchange;
  }

  override set onsinkchange(value: Handler) {
    super.onsinkchange = value;
  }
}
