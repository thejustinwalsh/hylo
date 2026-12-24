// Times the calls that can stall a frame. A native build enables it with
// --hylo-trace, and the report then lists what each slow frame spent its time on.
import { globals } from "../webgpu/binding.ts";

export interface Span {
  /** -1 while the page loads. */
  frame: number;
  name: string;
  ms: number;
  note?: string;
}

type Method = (this: object, ...args: never[]) => unknown;
type Prototype = Record<string, Method>;

export class Trace {
  frame = -1;
  readonly spans: Span[] = [];
  readonly frames: number[] = [];
  readonly started = performance.now();
  firstFrameAt = 0;

  time<T>(name: string, run: () => T, note?: string): T {
    const start = performance.now();
    try {
      return run();
    } finally {
      this.spans.push({ frame: this.frame, name, ms: performance.now() - start, note });
    }
  }

  wrap(prototype: Prototype, name: string, label: string, note?: (argument: any) => string) {
    const original = prototype[name]!;
    const trace = this;
    prototype[name] = function (this: object, ...args: never[]) {
      return trace.time(label, () => original.apply(this, args), note?.(args[0]));
    };
  }

  /** Call when the page has loaded and the frames begin. */
  start() {
    this.frame = 0;
  }

  /** Call when a frame ends. */
  endFrame(ms: number) {
    if (!this.firstFrameAt) this.firstFrameAt = performance.now();
    this.frames[this.frame++] = ms;
  }

  report(slowMs = 33) {
    const round = (value: number) => +value.toFixed(2);
    const totals: Record<string, { count: number; ms: number }> = {};
    const byFrame = new Map<number, Record<string, { count: number; ms: number }>>();
    for (const { frame, name, ms } of this.spans) {
      const total = (totals[name] ??= { count: 0, ms: 0 });
      total.count++;
      total.ms = round(total.ms + ms);
      let spans = byFrame.get(frame);
      if (!spans) byFrame.set(frame, (spans = {}));
      const span = (spans[name] ??= { count: 0, ms: 0 });
      span.count++;
      span.ms = round(span.ms + ms);
    }
    const slow = this.frames
      .map((ms, frame) => ({ frame, ms: round(ms), spans: byFrame.get(frame) ?? {} }))
      .filter(({ ms }) => ms >= slowMs);
    return {
      firstFrameMs: round(this.firstFrameAt - this.started),
      whileLoading: byFrame.get(-1) ?? {},
      totals,
      slow,
      longest: this.spans
        .toSorted((a, b) => b.ms - a.ms)
        .slice(0, 12)
        .map((span) => ({ ...span, ms: round(span.ms) })),
    };
  }
}

/** Time the GPU calls. Install after every other patch of the binding. */
export function traceGpu(trace: Trace): void {
  const prototype = (name: string) =>
    (globals as unknown as Record<string, { prototype: Prototype }>)[name]!.prototype;
  const device = prototype("GPUDevice");
  const label = (descriptor: { label?: string }) => descriptor?.label ?? "";
  trace.wrap(device, "createShaderModule", "createShaderModule", (d) => d.code.length + " chars");
  trace.wrap(device, "createRenderPipeline", "createRenderPipeline", label);
  trace.wrap(device, "createComputePipeline", "createComputePipeline", label);
  trace.wrap(device, "createTexture", "createTexture");
  trace.wrap(device, "createBuffer", "createBuffer");
  trace.wrap(device, "createBindGroup", "createBindGroup");
  const queue = prototype("GPUQueue");
  trace.wrap(queue, "submit", "submit");
  trace.wrap(queue, "writeTexture", "writeTexture");
  trace.wrap(queue, "writeBuffer", "writeBuffer");
  trace.wrap(queue, "copyExternalImageToTexture", "copyExternalImageToTexture");
}
