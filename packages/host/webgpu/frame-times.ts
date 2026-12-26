// Measures frames and the GPU's work with WebGPU's "timestamp-query" feature. It needs
// nothing but the standard API, so the same file runs in a native app and in Chrome.
// Install it before the page asks for a GPU adapter.

/** Frames whose queries can be on their way back from the GPU at once. */
const RING = 8;
/** Passes that one frame can time. More are counted, not timed. */
const PASSES = 256;

const ROUNDED =
  "The browser rounds GPU times. Turn on chrome://flags/#enable-webgpu-developer-features, or start it with --enable-webgpu-developer-features";

interface Pass {
  name: string;
  slot: number;
}
interface Frame {
  at: number;
  interval: number;
  cpu: number;
  gpu?: number;
  passes?: { name: string; ms: number }[];
}
interface Slot {
  queries: GPUQuerySet;
  resolved: GPUBuffer;
  read: GPUBuffer;
  busy: boolean;
}
type TimedDescriptor = {
  label?: string;
  timestampWrites?: GPURenderPassTimestampWrites | GPUComputePassTimestampWrites;
};

const round = (value: number) => +value.toFixed(2);
function spread(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (rank: number) => round(sorted[Math.floor((sorted.length - 1) * rank)] ?? 0);
  return { median: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

/**
 * What each pass adds to the time in which the GPU ran. A GPU runs the vertices of one pass
 * beside the pixels of another, so passes overlap. The one that ends first gets the time.
 */
export function ownTimes(spans: readonly (readonly [number, number])[]): number[] {
  const own = spans.map(() => 0);
  /** The times that have a pass, in order and apart from each other. */
  const taken: [number, number][] = [];
  for (const i of spans.map((_, i) => i).sort((a, b) => spans[a]![1] - spans[b]![1])) {
    const [from, to] = spans[i]!;
    let start = from;
    let free = to - from;
    while (taken.length && taken.at(-1)![1] >= from) {
      const [first, last] = taken.pop()!;
      free -= last - Math.max(first, from);
      start = Math.min(start, first);
    }
    taken.push([start, to]);
    own[i] = free;
  }
  return own;
}

/** True when a browser rounds the times. Chrome 159 clears the last 16 bits, and others round to 0.1 ms. */
export const isRounded = (times: readonly bigint[]) =>
  times.length > 0 && [65536n, 100_000n].some((step) => times.every((time) => time % step === 0n));

export class FrameTimes {
  #frames: Frame[] = [];
  #device: GPUDevice | undefined;
  #slots: Slot[] = [];
  #slot: Slot | undefined;
  #passes: Pass[] = [];
  #untimed = 0;
  #dropped = 0;
  /** A time that no rounding made. */
  #exact = false;
  #reads = new Set<Promise<void>>();
  #last: number | undefined;
  #began = 0;
  /** Why there are no GPU times. */
  #missing: string | undefined = "The page made no WebGPU device";

  /** Watch the devices that this GPU object gives out. */
  watch(gpu: GPU): void {
    const requestAdapter = gpu.requestAdapter.bind(gpu);
    const watched = new WeakSet<GPUAdapter>();
    gpu.requestAdapter = async (options) => {
      const adapter = await requestAdapter(options);
      if (!adapter || watched.has(adapter)) return adapter;
      watched.add(adapter);
      const requestDevice = adapter.requestDevice.bind(adapter);
      adapter.requestDevice = async (descriptor) => {
        const timed = adapter.features.has("timestamp-query");
        const device = await requestDevice(
          timed
            ? {
                ...descriptor,
                requiredFeatures: [
                  ...new Set<GPUFeatureName>([
                    ...(descriptor?.requiredFeatures ?? []),
                    "timestamp-query",
                  ]),
                ],
              }
            : descriptor,
        );
        this.#watchDevice(device, timed);
        return device;
      };
      return adapter;
    };
  }

  #watchDevice(device: GPUDevice, timed: boolean): void {
    // A page can make a second device, as for a worker or a test. The first draws the page.
    if (this.#device) return;
    if (!timed) {
      this.#missing = "The GPU has no timestamp-query feature";
      return;
    }
    this.#device = device;
    this.#missing = undefined;
    const bytes = PASSES * 2 * 8;
    // GPUBufferUsage: MAP_READ 1, COPY_SRC 4, COPY_DST 8, QUERY_RESOLVE 512.
    this.#slots = Array.from({ length: RING }, () => ({
      queries: device.createQuerySet({ type: "timestamp", count: PASSES * 2 }),
      resolved: device.createBuffer({ size: bytes, usage: 512 | 4 }),
      read: device.createBuffer({ size: bytes, usage: 8 | 1 }),
      busy: false,
    }));
    this.#slot = this.#slots[0];
    const createCommandEncoder = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (descriptor) => {
      const encoder = createCommandEncoder(descriptor);
      const render = encoder.beginRenderPass.bind(encoder);
      encoder.beginRenderPass = (pass) => this.#timed(pass, "render", render);
      const compute = encoder.beginComputePass.bind(encoder);
      encoder.beginComputePass = (pass) => this.#timed(pass ?? {}, "compute", compute);
      return encoder;
    };
  }

  #timed<D extends TimedDescriptor, P>(descriptor: D, kind: string, begin: (pass: D) => P): P {
    const slot = this.#slot;
    // The page times this pass itself.
    if (!slot || descriptor.timestampWrites || this.#passes.length === PASSES) {
      this.#untimed++;
      return begin(descriptor);
    }
    const at = this.#passes.length * 2;
    this.#passes.push({ name: descriptor.label || kind, slot: at });
    // Pages keep their descriptors, and some are class instances. Put it back as it was.
    const had = "timestampWrites" in descriptor;
    descriptor.timestampWrites = {
      querySet: slot.queries,
      beginningOfPassWriteIndex: at,
      endOfPassWriteIndex: at + 1,
    };
    try {
      return begin(descriptor);
    } finally {
      if (had) descriptor.timestampWrites = undefined;
      else delete descriptor.timestampWrites;
    }
  }

  /**
   * Time passes that code outside JavaScript makes in `run`. `begin` gets the queries that
   * it can use, and `finish` returns the first that it did not use.
   */
  outside<T>(
    name: string,
    begin: (queries: GPUQuerySet, first: number, end: number) => void,
    finish: () => number,
    run: () => T,
  ): T {
    const slot = this.#slot;
    if (!slot) return run();
    const first = this.#passes.length * 2;
    begin(slot.queries, first, PASSES * 2);
    try {
      return run();
    } finally {
      const end = finish();
      for (let at = first; at < end; at += 2) this.#passes.push({ name, slot: at });
    }
  }

  /** Forget what was measured, as when the page has loaded. */
  reset(): void {
    this.#frames = [];
    this.#passes = [];
    this.#untimed = this.#dropped = 0;
    this.#last = undefined;
    this.#began = performance.now();
  }

  /** Call at the end of each frame, with the time that its scripts took. */
  frame(now: number, cpu: number): void {
    const frame: Frame = { at: now - this.#began, interval: now - (this.#last ?? now), cpu };
    // The first frame has no frame before it.
    if (this.#last !== undefined) this.#frames.push(frame);
    this.#last = now;
    this.#resolve(frame);
  }

  #resolve(frame: Frame): void {
    const passes = this.#passes;
    this.#passes = [];
    const device = this.#device;
    if (!device) return;
    const slot = this.#slot;
    if (slot && passes.length) {
      slot.busy = true;
      // Copy the times when the frame is done. The released wgpu-native copies them on Metal
      // before the last pass has ended.
      const read = device.queue
        .onSubmittedWorkDone()
        .then(() => {
          const encoder = device.createCommandEncoder();
          encoder.resolveQuerySet(slot.queries, 0, passes.length * 2, slot.resolved, 0);
          encoder.copyBufferToBuffer(slot.resolved, 0, slot.read, 0, passes.length * 16);
          device.queue.submit([encoder.finish()]);
          return slot.read.mapAsync(1, 0, passes.length * 16);
        })
        .then(() => {
          const times = new BigInt64Array(slot.read.getMappedRange(0, passes.length * 16));
          const spans: [number, number][] = [];
          const names: string[] = [];
          const base = times[0]!;
          for (const { name, slot: at } of passes) {
            const from = Number(times[at]! - base) / 1e6;
            const to = Number(times[at + 1]! - base) / 1e6;
            // A pass that drew nothing has no end, and one that was not submitted no times.
            if (!times[at] || !times[at + 1] || to < from) continue;
            spans.push([from, to]);
            names.push(name);
          }
          this.#exact ||= !isRounded([...times].filter(Boolean));
          slot.read.unmap();
          const own = ownTimes(spans);
          frame.gpu = own.reduce((sum, ms) => sum + ms, 0);
          frame.passes = names.map((name, i) => ({ name, ms: own[i]! }));
        })
        // The device can be lost, or gone at the end of the run.
        .catch(() => {})
        .finally(() => {
          slot.busy = false;
          this.#reads.delete(read);
        });
      this.#reads.add(read);
    } else if (!slot) this.#dropped++;
    this.#slot = this.#slots.find(({ busy }) => !busy);
  }

  async report(): Promise<FrameReport> {
    await Promise.race([
      Promise.all(this.#reads),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    const frames = this.#frames;
    const measured = frames.filter(({ gpu }) => gpu !== undefined);
    const passes = new Map<string, number[]>();
    for (const { passes: list } of measured) {
      const sums = new Map<string, number>();
      for (const { name, ms } of list!) sums.set(name, (sums.get(name) ?? 0) + ms);
      for (const [name, ms] of sums) passes.set(name, [...(passes.get(name) ?? []), ms]);
    }
    const intervals = spread(frames.map(({ interval }) => interval));
    return {
      frames: frames.length,
      intervalMs: intervals,
      cpuMs: spread(frames.map(({ cpu }) => cpu)),
      gpuMs: measured.length ? spread(measured.map(({ gpu }) => gpu!)) : undefined,
      gpuFrames: measured.length,
      passes: [...passes]
        .map(([name, ms]) => ({ name, frames: ms.length, ...spread(ms) }))
        .sort((a, b) => b.median * b.frames - a.median * a.frames)
        .slice(0, 12),
      late: frames
        .filter(({ interval }) => interval > intervals.median * 1.5 + 1)
        .sort((a, b) => b.interval - a.interval)
        .slice(0, 20)
        .map(({ at, interval, cpu, gpu }) => ({
          at: Math.round(at),
          interval: round(interval),
          cpu: round(cpu),
          gpu: gpu === undefined ? undefined : round(gpu),
        })),
      ...(this.#untimed && { untimedPasses: this.#untimed }),
      ...(this.#dropped && { droppedFrames: this.#dropped }),
      ...(measured.length && !this.#exact && { rounded: ROUNDED }),
      ...(this.#missing && { noGpuTimes: this.#missing }),
    };
  }
}

type Spread = ReturnType<typeof spread>;
export interface FrameReport {
  frames: number;
  /** From the end of one frame to the end of the next. */
  intervalMs: Spread;
  /** The page's own work on its main thread. */
  cpuMs: Spread;
  /** The time in which the GPU ran at least one pass of the frame. */
  gpuMs: Spread | undefined;
  /** Frames with a GPU time. A frame without a pass has none. */
  gpuFrames: number;
  /** What the passes with the same label add to the GPU time of a frame. */
  passes: ({ name: string; frames: number } & Spread)[];
  /** The longest of the frames that came late, and what they spent. */
  late: { at: number; interval: number; cpu: number; gpu?: number }[];
  untimedPasses?: number;
  droppedFrames?: number;
  noGpuTimes?: string;
  /** Set when the browser rounds the GPU times, so they are of no use. */
  rounded?: string;
}

/** Measure a page in a browser. Give this to the page before its own scripts. */
export function measurePage(): FrameTimes {
  const times = new FrameTimes();
  if (navigator.gpu) times.watch(navigator.gpu);
  const request = window.requestAnimationFrame.bind(window);
  let cpu = 0;
  window.requestAnimationFrame = (callback) =>
    request((time) => {
      const before = performance.now();
      try {
        callback(time);
      } finally {
        cpu += performance.now() - before;
      }
    });
  // The browser runs the callbacks of a frame in the order in which it got them, so this
  // one closes the frame before.
  const tick = (time: number) => {
    times.frame(time, cpu);
    cpu = 0;
    request(tick);
  };
  request(tick);
  return times;
}
