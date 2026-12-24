// Web Audio's objects over the C functions, as far as match-3d's sounds need them.
import { dlopen, ptr } from "bun:ffi";
import { audioSymbols } from "./symbols.ts";

const c = dlopen("audio", audioSymbols).symbols as unknown as Record<
  string,
  (...args: unknown[]) => any
>;
const { hylo_audio_change: change } = c;
type Handle = number;

class Param {
  constructor(readonly handle: Handle) {}
  get value(): number {
    return c.hylo_audio_value!(this.handle);
  }
  set value(value: number) {
    change!(this.handle, 0, value, 0, 0);
  }
  setValueAtTime(value: number, time: number): this {
    return (change!(this.handle, 1, value, time, 0), this);
  }
  linearRampToValueAtTime(value: number, time: number): this {
    return (change!(this.handle, 2, value, time, 0), this);
  }
  exponentialRampToValueAtTime(value: number, time: number): this {
    return (change!(this.handle, 3, value, time, 0), this);
  }
  setTargetAtTime(value: number, time: number, constant: number): this {
    return (change!(this.handle, 4, value, time, constant), this);
  }
  cancelScheduledValues(time: number): this {
    return (change!(this.handle, 5, 0, time, 0), this);
  }
}
class Node {
  readonly handle: Handle;
  constructor(
    readonly context: Context,
    kind: number,
    params: string[] = [],
    value = 0,
  ) {
    this.handle = c.hylo_audio_node!(context.handle, kind, value);
    params.forEach((name, index) =>
      Object.assign(this, { [name]: new Param(c.hylo_audio_param!(this.handle, index)) }),
    );
  }
  connect<T extends { handle: Handle }>(to: T): T {
    c.hylo_audio_connect!(this.handle, to.handle);
    return to;
  }
}
class Typed extends Node {
  #type = "";
  constructor(
    context: Context,
    kind: number,
    params: string[],
    readonly types: string[],
  ) {
    super(context, kind, params);
    this.#type = types[0]!;
  }
  get type(): string {
    return this.#type;
  }
  set type(type: string) {
    const index = this.types.indexOf(type);
    if (index < 0) return;
    this.#type = type;
    c.hylo_audio_type!(this.handle, index);
  }
  start(when = 0): void {
    c.hylo_audio_start!(this.handle, when);
  }
  stop(when = 0): void {
    c.hylo_audio_stop!(this.handle, when);
  }
}
export class Buffer {
  readonly samples: Float32Array;
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.samples = new Float32Array(numberOfChannels * length);
  }
  getChannelData(channel: number): Float32Array {
    return this.samples.subarray(channel * this.length, (channel + 1) * this.length);
  }
}
class Source extends Node {
  loop = false;
  #buffer: Buffer | null = null;
  constructor(context: Context) {
    super(context, 3, ["playbackRate", "detune"]);
  }
  get buffer(): Buffer | null {
    return this.#buffer;
  }
  set buffer(buffer: Buffer | null) {
    this.#buffer = buffer;
  }
  start(when = 0): void {
    const b = this.#buffer;
    if (b)
      c.hylo_audio_buffer!(
        this.handle,
        ptr(b.samples),
        b.numberOfChannels,
        b.length,
        b.sampleRate,
        Number(this.loop),
      );
    c.hylo_audio_start!(this.handle, when);
  }
  stop(when = 0): void {
    c.hylo_audio_stop!(this.handle, when);
  }
}
const waves = ["sine", "square", "sawtooth", "triangle"];
const filters = [
  "lowpass",
  "highpass",
  "bandpass",
  "lowshelf",
  "highshelf",
  "peaking",
  "notch",
  "allpass",
];
class Context {
  readonly destination: Node;
  constructor(
    readonly handle: Handle,
    readonly sampleRate: number,
  ) {
    this.destination = new Node(this, 0);
  }
  get currentTime(): number {
    return c.hylo_audio_time!(this.handle);
  }
  createGain = () => new Node(this, 1, ["gain"]);
  createOscillator = () => new Typed(this, 2, ["frequency", "detune"], waves);
  createBufferSource = () => new Source(this);
  createBiquadFilter = () => new Typed(this, 4, ["frequency", "detune", "Q", "gain"], filters);
  createDelay = (most = 1) => new Node(this, 5, ["delayTime"], most);
  createBuffer = (channels: number, length: number, rate: number) =>
    new Buffer(channels, length, rate);
  close(): void {
    c.hylo_audio_free!(this.handle);
  }
}
export class OfflineAudioContext extends Context {
  constructor(
    readonly channels: number,
    readonly length: number,
    rate: number,
  ) {
    super(c.hylo_audio_offline!(channels, length, rate), rate);
  }
  async startRendering(): Promise<Buffer> {
    const buffer = new Buffer(this.channels, this.length, this.sampleRate);
    if (!c.hylo_audio_render!(this.handle, ptr(buffer.samples))) throw new Error("not rendered");
    return buffer;
  }
}
/** A context with a clock and no sound. */
export const silentContext = () => new Context(c.hylo_audio_silent!(), 0);
