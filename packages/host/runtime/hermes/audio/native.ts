// node-web-audio-api's load-native.js over the C functions of src/lib.rs. The
// bundle takes this file in its place, so the package's classes, their checks and
// their errors are the desktop's. Names that start with Napi are the ones that the
// package asks for.
import { ptr } from "bun:ffi";
import { openLibrary } from "../../hermes.ts";
import { native, onEnd } from "../native.ts";
import { audioSymbols } from "./symbols.ts";

const c = openLibrary("the audio library", audioSymbols);
type Handle = NonNullable<ReturnType<typeof c.hylo_audio_offline>>;
type Dictionary = Record<string, any>;
type Listener = (event: { type: string }) => void;

const text = new Uint8Array(1024);
const lastError = () =>
  new Error(new TextDecoder().decode(text.slice(0, c.hylo_audio_error(ptr(text), text.length))));
/** The package turns the start of the text into the kind of error. */
function check<T>(result: T): NonNullable<T> {
  if (!result) throw lastError();
  return result as NonNullable<T>;
}
const unsupported = (what: string) =>
  new Error(`NotSupportedError - Hylo on Hermes has no ${what}`);

// C memory goes when its object does, or with the page.
const frees = new Set<() => void>();
const registry = new FinalizationRegistry<() => void>((free) => {
  frees.delete(free);
  free();
});
const kept = {
  register(owner: object, free: () => void): void {
    frees.add(free);
    registry.register(owner, free);
  },
};

// Events.

const waiting = new Map<
  number,
  { done: (buffer?: NapiAudioBuffer) => void; fail: (e: Error) => void }
>();
const listeners = new Map<number, () => void>();
const live = new Set<NapiAudioContext>();
// An event of the last page can still come.
let nextId = 1 + native.page * 2 ** 32;
let timer: number | undefined;
const idOut = new Float64Array(1);

/** Looks for events in so many milliseconds, and no longer when it was going to. */
function pollIn(wait: number): void {
  clearTimeout(timer);
  timer = setTimeout(poll, wait) as unknown as number;
}
/** Runs what happened on the other threads. */
function poll(): void {
  timer = undefined;
  for (;;) {
    const kind = c.hylo_audio_next(ptr(idOut));
    if (!kind) break;
    const id = idOut[0]!;
    if (kind >= 3) {
      listeners.get(id)?.();
      continue;
    }
    const work = waiting.get(id);
    waiting.delete(id);
    if (kind === 2) work?.fail(lastError());
    else {
      const buffer = c.hylo_audio_result();
      work?.done(buffer ? new NapiAudioBuffer(buffer) : undefined);
    }
  }
  // An answer that something waits for comes soon. The end of a sound has time.
  if (waiting.size || live.size) pollIn(waiting.size || NapiScriptProcessorNode.used ? 1 : 15);
}
/** `start` gets the id of the event that ends the promise. */
function work(start: (id: number) => void): Promise<NapiAudioBuffer | undefined> {
  return new Promise((done, fail) => {
    const id = nextId++;
    waiting.set(id, { done, fail });
    start(id);
    pollIn(1);
  });
}

// Buffers.

const shape = new Float64Array(3);
class NapiAudioBuffer {
  readonly handle: Handle;
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  /** The channels that the page asked for. It can write to them at any time. */
  readonly #channels: Float32Array[] = [];

  constructor(from: Dictionary | Handle) {
    this.handle =
      typeof from === "object"
        ? check(c.hylo_audio_buffer(from.numberOfChannels, from.length, from.sampleRate))
        : (from as Handle);
    c.hylo_audio_buffer_shape(this.handle, ptr(shape));
    [this.numberOfChannels, this.length, this.sampleRate] = shape as unknown as [
      number,
      number,
      number,
    ];
    const { handle } = this;
    kept.register(this, () => c.hylo_audio_buffer_free(handle));
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData(channel: number): Float32Array {
    if (channel >= this.numberOfChannels)
      throw new Error(
        `IndexSizeError - Invalid channel number ${channel} (number of channels: ${this.numberOfChannels})`,
      );
    const known = this.#channels[channel];
    if (known) return known;
    const samples = new Float32Array(this.length);
    c.hylo_audio_buffer_read(this.handle, channel, ptr(samples));
    return (this.#channels[channel] = samples);
  }
  copyFromChannel(to: Float32Array, channel: number, offset: number): void {
    to.set(this.getChannelData(channel).subarray(offset, offset + to.length));
  }
  copyToChannel(from: Float32Array, channel: number, offset: number): void {
    const data = this.getChannelData(channel);
    if (offset < this.length) data.set(from.subarray(0, this.length - offset), offset);
  }
  /** The handle, with what the page wrote. */
  content(): Handle {
    this.#channels.forEach((samples, channel) =>
      c.hylo_audio_buffer_write(this.handle, channel, ptr(samples)),
    );
    return this.handle;
  }
}
const empty = new Float32Array(1);
/** An address for a list, which is never empty for C. */
const address = (list: Float32Array | Float64Array | undefined | null) =>
  ptr(list?.length ? list : empty);
const count = (list: ArrayLike<number> | undefined | null) => (list ? list.length : -1);

class NapiPeriodicWave {
  readonly handle: Handle;
  constructor(context: NapiContext, { real, imag, disableNormalization }: Dictionary) {
    const handle = check(
      c.hylo_audio_wave(
        context.handle,
        address(real),
        count(real),
        address(imag),
        count(imag),
        Number(!!disableNormalization),
      ),
    );
    this.handle = handle;
    kept.register(this, () => c.hylo_audio_wave_free(handle));
  }
}

// Nodes and parameters.

class NapiAudioParam {
  constructor(readonly handle: Handle) {
    kept.register(this, () => c.hylo_audio_node_free(handle));
  }
  #set(how: number, value: number, time = 0, constant = 0): void {
    check(c.hylo_audio_param_set(this.handle, how, value, time, constant));
  }
  get value(): number {
    return c.hylo_audio_param_get(this.handle, 0);
  }
  set value(value: number) {
    this.#set(0, value);
  }
  get defaultValue(): number {
    return c.hylo_audio_param_get(this.handle, 1);
  }
  get minValue(): number {
    return c.hylo_audio_param_get(this.handle, 2);
  }
  get maxValue(): number {
    return c.hylo_audio_param_get(this.handle, 3);
  }
  get automationRate(): string {
    return c.hylo_audio_param_get(this.handle, 4) ? "a-rate" : "k-rate";
  }
  set automationRate(rate: string) {
    this.#set(7, Number(rate === "a-rate"));
  }
  setValueAtTime(value: number, time: number): void {
    this.#set(1, value, time);
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.#set(2, value, time);
  }
  exponentialRampToValueAtTime(value: number, time: number): void {
    this.#set(3, value, time);
  }
  setTargetAtTime(value: number, time: number, constant: number): void {
    this.#set(4, value, time, constant);
  }
  cancelScheduledValues(time: number): void {
    this.#set(5, 0, time);
  }
  cancelAndHoldAtTime(time: number): void {
    this.#set(6, 0, time);
  }
  setValueCurveAtTime(values: Float32Array, start: number, duration: number): void {
    check(c.hylo_audio_param_curve(this.handle, address(values), values.length, start, duration));
  }
}

const modes = ["max", "clamped-max", "explicit"];
const interpretations = ["speakers", "discrete"];
const given = (value: number | undefined) => value ?? NaN;
/** The place of a name, or NaN for none. A wrong one fails as it does in the package. */
function place(names: readonly string[], name: string | undefined): number {
  if (name === undefined) return NaN;
  const index = names.indexOf(name);
  if (index < 0) throw new TypeError(`'${name}' is not one of ${names.join(", ")}`);
  return index;
}
interface Lists {
  first?: Float64Array | null;
  second?: Float64Array | null;
  buffer?: NapiAudioBuffer | null;
  wave?: NapiPeriodicWave | null;
}
class NapiNode {
  readonly handle: Handle;
  protected readonly id: number;
  constructor(context: NapiContext, kind: number, o: Dictionary, own: number[], lists: Lists = {}) {
    const numbers = new Float64Array([
      given(o.channelCount),
      place(modes, o.channelCountMode),
      place(interpretations, o.channelInterpretation),
      ...own,
    ]);
    const { first, second, buffer, wave } = lists;
    const id = nextId++;
    const handle = check(
      c.hylo_audio_node(
        context.handle,
        kind,
        ptr(numbers),
        numbers.length,
        address(first),
        count(first),
        address(second),
        count(second),
        buffer ? buffer.content() : null,
        wave ? wave.handle : null,
        id,
      ),
    );
    this.handle = handle;
    this.id = id;
    kept.register(this, () => {
      c.hylo_audio_node_free(handle);
      listeners.delete(id);
    });
  }
  protected get(what: number): number {
    return c.hylo_audio_get(this.handle, what);
  }
  protected set(what: number, value: number): void {
    check(c.hylo_audio_set(this.handle, what, value));
  }
  get numberOfInputs(): number {
    return this.get(0);
  }
  get numberOfOutputs(): number {
    return this.get(1);
  }
  get channelCount(): number {
    return this.get(2);
  }
  set channelCount(value: number) {
    this.set(2, value);
  }
  get channelCountMode(): string {
    return modes[this.get(3)]!;
  }
  set channelCountMode(value: string) {
    this.set(3, place(modes, value));
  }
  get channelInterpretation(): string {
    return interpretations[this.get(4)]!;
  }
  set channelInterpretation(value: string) {
    this.set(4, place(interpretations, value));
  }
  connect(to: { handle: Handle }, output: number, input: number): void {
    check(c.hylo_audio_connect(this.handle, to.handle, output, input));
  }
  disconnect(to?: { handle: Handle } | number, output = -1, input = -1): void {
    const node = typeof to === "object" ? to.handle : null;
    const from = typeof to === "number" ? to : output;
    check(c.hylo_audio_disconnect(this.handle, node, from, input));
  }
}

type Constructor<T> = new (...args: any[]) => T;
/** Adds a getter for each parameter, in the order of hylo_audio_param. */
function withParams<T extends NapiNode>(owner: Constructor<T>, names: string[]): void {
  for (const [index, name] of names.entries())
    Object.defineProperty(owner.prototype, name, {
      get(this: T) {
        return new NapiAudioParam(check(c.hylo_audio_param(this.handle, index)));
      },
    });
}
/** Adds properties, in the order of hylo_audio_get. A list has the names of an enum. */
function withValues<T extends NapiNode>(
  owner: Constructor<T>,
  values: Record<string, "number" | "boolean" | readonly string[]>,
): void {
  for (const [index, [name, type]] of Object.entries(values).entries())
    Object.defineProperty(owner.prototype, name, {
      get(this: T) {
        const value = c.hylo_audio_get(this.handle, index + 5);
        return type === "number" ? value : type === "boolean" ? value !== 0 : type[value];
      },
      set(this: T, value: number | boolean | string) {
        const number = typeof type === "object" ? place(type, value as string) : Number(value);
        check(c.hylo_audio_set(this.handle, index + 5, number));
      },
    });
}

class NapiAudioDestinationNode extends NapiNode {
  constructor(context: NapiContext) {
    super(context, 0, {}, []);
  }
}
withValues(NapiAudioDestinationNode, { maxChannelCount: "number" });

class NapiAudioListener extends NapiNode {
  constructor(context: NapiContext) {
    super(context, 1, {}, []);
  }
  setPosition(x: number, y: number, z: number): void {
    setAll(this, ["positionX", "positionY", "positionZ"], [x, y, z]);
  }
  setOrientation(...values: number[]): void {
    setAll(this, ["forwardX", "forwardY", "forwardZ", "upX", "upY", "upZ"], values);
  }
}
function setAll(node: NapiNode, names: string[], values: number[]): void {
  const params = node as unknown as Record<string, NapiAudioParam>;
  names.forEach((name, i) => (params[name]!.value = values[i]!));
}
withParams(NapiAudioListener, [
  "positionX",
  "positionY",
  "positionZ",
  "forwardX",
  "forwardY",
  "forwardZ",
  "upX",
  "upY",
  "upZ",
]);

class NapiGainNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 2, o, [o.gain]);
  }
}
withParams(NapiGainNode, ["gain"]);

/** A node that starts and stops. */
class Scheduled extends NapiNode {
  start(when: number, offset?: number | null, duration?: number | null): void {
    check(c.hylo_audio_start(this.handle, when, offset ?? NaN, duration ?? NaN));
  }
  stop(when: number): void {
    check(c.hylo_audio_stop(this.handle, when));
  }
  onended(call: Listener): void {
    // The package's listener holds its node weakly, and so must this one.
    const { id } = this;
    listeners.set(id, () => {
      listeners.delete(id);
      call({ type: "ended" });
    });
  }
}
const waves = ["sine", "square", "sawtooth", "triangle", "custom"];
class NapiOscillatorNode extends Scheduled {
  constructor(context: NapiContext, o: Dictionary) {
    const own = [place(waves, o.type), o.frequency, o.detune];
    super(context, 3, o, own, { wave: o.periodicWave });
  }
  setPeriodicWave(wave: NapiPeriodicWave): void {
    check(c.hylo_audio_set_wave(this.handle, wave.handle));
  }
}
withParams(NapiOscillatorNode, ["frequency", "detune"]);
withValues(NapiOscillatorNode, { type: waves });

class NapiAudioBufferSourceNode extends Scheduled {
  constructor(context: NapiContext, o: Dictionary) {
    const own = [o.detune, Number(o.loop), o.loopStart, o.loopEnd, o.playbackRate];
    super(context, 4, o, own, { buffer: o.buffer });
  }
  set buffer(buffer: NapiAudioBuffer | null) {
    check(c.hylo_audio_set_buffer(this.handle, buffer ? buffer.content() : null));
  }
}
withParams(NapiAudioBufferSourceNode, ["playbackRate", "detune"]);
withValues(NapiAudioBufferSourceNode, { loop: "boolean", loopStart: "number", loopEnd: "number" });

/** The response of a filter at some frequencies. */
function response(this: NapiNode, hertz: Float32Array, size: Float32Array, phase: Float32Array) {
  if (hertz.length !== size.length || size.length !== phase.length)
    throw new Error("InvalidAccessError - Parameter lengths must match");
  check(
    c.hylo_audio_response(this.handle, address(hertz), address(size), address(phase), hertz.length),
  );
}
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
class NapiBiquadFilterNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 5, o, [place(filters, o.type), o.Q, o.detune, o.frequency, o.gain]);
  }
  getFrequencyResponse = response;
}
withParams(NapiBiquadFilterNode, ["frequency", "detune", "Q", "gain"]);
withValues(NapiBiquadFilterNode, { type: filters });

class NapiDelayNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 6, o, [o.maxDelayTime, o.delayTime]);
  }
}
withParams(NapiDelayNode, ["delayTime"]);

class NapiDynamicsCompressorNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 7, o, [o.attack, o.knee, o.ratio, o.release, o.threshold]);
  }
}
withParams(NapiDynamicsCompressorNode, ["threshold", "knee", "ratio", "attack", "release"]);
withValues(NapiDynamicsCompressorNode, { reduction: "number" });

class NapiAnalyserNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 8, o, [o.fftSize, o.maxDecibels, o.minDecibels, o.smoothingTimeConstant]);
  }
  get frequencyBinCount(): number {
    return this.get(5) / 2;
  }
  #read(what: number, into: Float32Array | Uint8Array): void {
    if (into.length) check(c.hylo_audio_analyse(this.handle, what, ptr(into), into.length));
  }
  getFloatTimeDomainData(into: Float32Array): void {
    this.#read(0, into);
  }
  getByteTimeDomainData(into: Uint8Array): void {
    this.#read(1, into);
  }
  getFloatFrequencyData(into: Float32Array): void {
    this.#read(2, into);
  }
  getByteFrequencyData(into: Uint8Array): void {
    this.#read(3, into);
  }
}
withValues(NapiAnalyserNode, {
  fftSize: "number",
  minDecibels: "number",
  maxDecibels: "number",
  smoothingTimeConstant: "number",
});

class NapiChannelMergerNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 9, o, [o.numberOfInputs]);
  }
}
class NapiChannelSplitterNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 10, o, [o.numberOfOutputs]);
  }
}
class NapiConstantSourceNode extends Scheduled {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 11, o, [o.offset]);
  }
}
withParams(NapiConstantSourceNode, ["offset"]);

class NapiConvolverNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 12, o, [Number(o.disableNormalization)], { buffer: o.buffer });
  }
  set buffer(buffer: NapiAudioBuffer | null) {
    check(c.hylo_audio_set_buffer(this.handle, buffer ? buffer.content() : null));
  }
}
withValues(NapiConvolverNode, { normalize: "boolean" });

class NapiIIRFilterNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 13, o, [], { first: o.feedforward, second: o.feedback });
  }
  getFrequencyResponse = response;
}

const pannings = ["equalpower", "HRTF"];
const distances = ["linear", "inverse", "exponential"];
class NapiPannerNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 14, o, [
      place(pannings, o.panningModel),
      place(distances, o.distanceModel),
      o.positionX,
      o.positionY,
      o.positionZ,
      o.orientationX,
      o.orientationY,
      o.orientationZ,
      o.refDistance,
      o.maxDistance,
      o.rolloffFactor,
      o.coneInnerAngle,
      o.coneOuterAngle,
      o.coneOuterGain,
    ]);
  }
  setPosition(x: number, y: number, z: number): void {
    setAll(this, ["positionX", "positionY", "positionZ"], [x, y, z]);
  }
  setOrientation(x: number, y: number, z: number): void {
    setAll(this, ["orientationX", "orientationY", "orientationZ"], [x, y, z]);
  }
}
withParams(NapiPannerNode, [
  "positionX",
  "positionY",
  "positionZ",
  "orientationX",
  "orientationY",
  "orientationZ",
]);
withValues(NapiPannerNode, {
  panningModel: pannings,
  distanceModel: distances,
  refDistance: "number",
  maxDistance: "number",
  rolloffFactor: "number",
  coneInnerAngle: "number",
  coneOuterAngle: "number",
  coneOuterGain: "number",
});

class NapiStereoPannerNode extends NapiNode {
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 15, o, [o.pan]);
  }
}
withParams(NapiStereoPannerNode, ["pan"]);

const oversamples = ["none", "2x", "4x"];
class NapiWaveShaperNode extends NapiNode {
  #curve: Float32Array | null;
  constructor(context: NapiContext, o: Dictionary) {
    const first = o.curve && Float64Array.from(o.curve as Float32Array);
    super(context, 16, o, [place(oversamples, o.oversample)], { first });
    this.#curve = o.curve ?? null;
  }
  get curve(): Float32Array | null {
    return this.#curve && this.#curve.slice();
  }
  set curve(curve: Float32Array | null) {
    if (!curve) return;
    check(c.hylo_audio_set_curve(this.handle, address(curve), curve.length));
    this.#curve = curve.slice();
  }
}
withValues(NapiWaveShaperNode, { oversample: oversamples });

class NapiScriptProcessorNode extends NapiNode {
  static used = false;
  readonly bufferSize: number;
  readonly #inputs: number;
  readonly #outputs: number;
  constructor(context: NapiContext, o: Dictionary) {
    super(context, 17, o, [o.bufferSize, o.numberOfInputChannels, o.numberOfOutputChannels]);
    this.bufferSize = o.bufferSize;
    this.#inputs = o.numberOfInputChannels;
    this.#outputs = o.numberOfOutputChannels;
    NapiScriptProcessorNode.used = true;
  }
  /** The package reads the time and the input from one buffer, and returns the output. */
  onaudioprocess(call: (input: Uint8Array) => ArrayBufferView | ArrayBuffer): void {
    const input = new Uint8Array(8 + this.#inputs * this.bufferSize * 4);
    const outputs = this.#outputs * this.bufferSize;
    listeners.set(this.id, () => {
      c.hylo_audio_input(ptr(input), ptr(input, 8));
      let output = new Float32Array(outputs || 1);
      try {
        const made = call(input);
        const bytes = made instanceof ArrayBuffer ? made : made.buffer;
        output = new Float32Array(bytes as ArrayBuffer, 0, outputs);
      } finally {
        // The context may wait for this, also after an error of the page.
        c.hylo_audio_output(address(output));
      }
    });
  }
}

// Contexts.

const states = ["suspended", "running", "closed"];
class NapiContext {
  readonly workletId = 0;
  #destination: NapiAudioDestinationNode | undefined;
  #listener: NapiAudioListener | undefined;
  constructor(
    readonly handle: Handle,
    readonly id: number,
  ) {
    kept.register(this, () => c.hylo_audio_context_free(handle));
  }
  get destination(): NapiAudioDestinationNode {
    return (this.#destination ??= new NapiAudioDestinationNode(this));
  }
  get listener(): NapiAudioListener {
    return (this.#listener ??= new NapiAudioListener(this));
  }
  protected get(what: number): number {
    return c.hylo_audio_context_get(this.handle, what);
  }
  get currentTime(): number {
    return this.get(0);
  }
  get sampleRate(): number {
    return this.get(1);
  }
  get state(): string {
    return states[this.get(2)]!;
  }
  get renderQuantumSize(): number {
    return this.get(3);
  }
  onstatechange(call: Listener): void {
    listeners.set(this.id, () => call({ type: "statechange" }));
  }
  decodeAudioData(file: ArrayBuffer): Promise<NapiAudioBuffer | undefined> {
    const bytes = new Uint8Array(file.byteLength ? file : new ArrayBuffer(1));
    return work((id) => c.hylo_audio_decode(this.handle, ptr(bytes), file.byteLength, id));
  }
  protected async do(what: number, time = 0): Promise<NapiAudioBuffer | undefined> {
    return work((id) => c.hylo_audio_do(this.handle, what, time, id));
  }
}
class NapiOfflineAudioContext extends NapiContext {
  constructor(channels: number, length: number, rate: number) {
    const id = nextId++;
    super(check(c.hylo_audio_offline(id, channels, length, rate)), id);
  }
  get length(): number {
    return this.get(4);
  }
  startRendering = async () => {
    try {
      return await this.do(3);
    } finally {
      // Its events came first. Without this the context would never go.
      listeners.delete(this.id);
    }
  };
  resume = () => this.do(0);
  suspend = (time: number) => this.do(1, time);
}

class NapiAudioRenderCapacity {
  onupdate(): void {}
  start(): void {
    throw unsupported("AudioRenderCapacity");
  }
  stop(): void {}
}
class NapiAudioPlaybackStats {
  constructor(
    readonly read: (what: number) => number,
    readonly resetLatency: () => void,
  ) {}
  toJSON(): Record<string, number> {
    return Object.fromEntries(
      stats.map((name) => [name, (this as unknown as Record<string, number>)[name]!]),
    );
  }
}
const stats = [
  "underrunDuration",
  "underrunEvents",
  "totalDuration",
  "averageLatency",
  "minimumLatency",
  "maximumLatency",
];
for (const [index, name] of stats.entries())
  Object.defineProperty(NapiAudioPlaybackStats.prototype, name, {
    get(this: NapiAudioPlaybackStats) {
      return this.read(index + 7);
    },
  });

const hints: Record<string, number> = { interactive: -1, balanced: -2, playback: -3 };
class NapiAudioContext extends NapiContext {
  readonly renderCapacity = new NapiAudioRenderCapacity();
  readonly playbackStats = new NapiAudioPlaybackStats(
    (what) => this.get(what),
    () => c.hylo_audio_reset_latency(this.handle),
  );
  readonly #silent: boolean;
  constructor({ latencyHint, sampleRate, sinkId }: Dictionary) {
    if (sinkId && sinkId !== "none") throw new Error(`NotFoundError - No device ${sinkId}`);
    const id = nextId++;
    const silent = sinkId === "none";
    const hint = typeof latencyHint === "number" ? latencyHint : hints[latencyHint as string]!;
    super(check(c.hylo_audio_live(id, sampleRate ?? 0, hint, Number(silent))), id);
    this.#silent = silent;
    live.add(this);
    pollIn(1);
  }
  get baseLatency(): number {
    return this.get(5);
  }
  get outputLatency(): number {
    return this.get(6);
  }
  onsinkchange(): void {}
  /** Whether the page wants it to play. It also takes a moment to start. */
  plays = true;
  resume = () => {
    this.plays = true;
    return this.do(0);
  };
  suspend = () => {
    this.plays = false;
    return this.do(1);
  };
  async close(): Promise<void> {
    await this.do(2);
    live.delete(this);
    // `statechange` is in the queue before the end of close.
    listeners.delete(this.id);
  }
  /** The crate can stop for good when a playing context changes its device. */
  async setSinkId(sink: string): Promise<void> {
    if (sink !== (this.#silent ? "none" : "")) throw unsupported("way to change the audio device");
  }
  runDiagnostics(): void {
    throw new Error("diagnostic feature not activated");
  }
}

onEnd(() => {
  for (const context of live)
    if (context.state !== "closed") c.hylo_audio_do(context.handle, 2, 0, nextId++);
  for (const free of frees) free();
});

let paused: NapiAudioContext[] = [];
/** Stops every context that plays, or starts the same ones again. */
export function pauseAudio(pause: boolean): void {
  if (pause) paused.push(...[...live].filter((context) => context.plays));
  for (const context of paused)
    if (context.state !== "closed" && !c.hylo_audio_pause(context.handle, Number(pause)))
      console.warn("The audio did not " + (pause ? "stop" : "start") + ": " + lastError().message);
  if (!pause) paused = [];
}

const missing = (name: string) =>
  class {
    constructor() {
      throw unsupported(name);
    }
  };
export default {
  NapiAudioContext,
  NapiOfflineAudioContext,
  NapiAudioBuffer,
  NapiPeriodicWave,
  NapiGainNode,
  NapiOscillatorNode,
  NapiAudioBufferSourceNode,
  NapiBiquadFilterNode,
  NapiDelayNode,
  NapiDynamicsCompressorNode,
  NapiAnalyserNode,
  NapiChannelMergerNode,
  NapiChannelSplitterNode,
  NapiConstantSourceNode,
  NapiConvolverNode,
  NapiIIRFilterNode,
  NapiPannerNode,
  NapiStereoPannerNode,
  NapiWaveShaperNode,
  NapiScriptProcessorNode,
  NapiAudioWorkletNode: missing("AudioWorklet"),
  NapiMediaStreamAudioSourceNode: missing("microphone"),
  napiEnumerateDevices: () => [],
  napiGetUserMedia: () => {
    throw unsupported("microphone");
  },
};
