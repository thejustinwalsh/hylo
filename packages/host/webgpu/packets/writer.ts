// Render pass packet proof. A packet holds resource indices only, never native addresses.
// The host supplies the original unwrapped pass as the fallback and must flush
// before external state changes, resource release, error scopes or switching passes.
type Offsets = Iterable<number>;
type Format = "uint16" | "uint32";
export interface SlowPass {
  setPipeline(pipeline: object): void;
  setBindGroup(
    slot: number,
    group: object | null,
    offsets?: Offsets,
    start?: number,
    length?: number
  ): void;
  setVertexBuffer(slot: number, buffer: object | null, offset?: number, size?: number): void;
  setIndexBuffer(buffer: object, format: Format, offset?: number, size?: number): void;
  draw(count: number, instances?: number, first?: number, firstInstance?: number): void;
  drawIndexed(
    count: number,
    instances?: number,
    first?: number,
    baseVertex?: number,
    firstInstance?: number
  ): void;
  end(): void;
}

// Both arguments are borrowed for the duration of this synchronous, non-reentrant call.
type FlushPacket = (words: Uint32Array, resources: readonly object[]) => void;
const WORDS = 6;
export const CAPACITY = 256;
const u32 = (n: number) => typeof n === "number" && n >>> 0 === n;
const i32 = (n: number) => typeof n === "number" && (n | 0) === n;
const resource = (value: object | null) => value !== null && typeof value === "object";
const range = (offset: number, size?: number) => u32(offset) && (size === undefined || u32(size));

export class RenderPassWriter implements SlowPass {
  private readonly words = new Uint32Array(WORDS * CAPACITY);
  private readonly resources: object[] = [];
  private used = 0;

  constructor(
    private readonly emit: FlushPacket,
    private readonly slow: SlowPass,
    // A host with a registry can fill a parallel list of resource keys here.
    private readonly bind?: (value: object, position: number) => boolean,
  ) {}

  private accepts(value: object) {
    return resource(value) && (!this.bind || this.bind(value, this.resources.length));
  }

  flush() {
    if (!this.used) return;
    try {
      this.emit(
        this.used === this.words.length ? this.words : this.words.subarray(0, this.used),
        this.resources
      );
    } finally {
      this.used = 0;
      this.resources.length = 0;
    }
  }

  private id(value: object | null) {
    return value === null ? 0 : this.resources.push(value);
  }

  private write(op: number, a: number, b = 0, c = 0, d = 0, e = 0) {
    const at = this.used;
    const words = this.words;
    words[at] = op;
    words[at + 1] = a;
    words[at + 2] = b;
    words[at + 3] = c;
    words[at + 4] = d;
    words[at + 5] = e;
    this.used += WORDS;
    if (this.used === words.length) this.flush();
  }

  setPipeline(pipeline: object) {
    if (this.accepts(pipeline)) return this.write(1, this.id(pipeline));
    this.flush();
    this.slow.setPipeline(pipeline);
  }

  setBindGroup(
    slot: number,
    group: object | null,
    offsets?: Offsets,
    start?: number,
    length?: number
  ) {
    if (
      (group === null || this.accepts(group)) &&
      u32(slot) &&
      offsets === undefined &&
      start === undefined &&
      length === undefined
    )
      return this.write(2, this.id(group), slot);
    this.flush();
    if (start === undefined && length === undefined) this.slow.setBindGroup(slot, group, offsets);
    else this.slow.setBindGroup(slot, group, offsets, start, length);
  }

  setVertexBuffer(slot: number, buffer: object | null, offset = 0, size?: number) {
    if ((buffer === null || this.accepts(buffer)) && u32(slot) && range(offset, size))
      return this.write(3, this.id(buffer), slot, offset, size ?? 0, size === undefined ? 1 : 0);
    this.flush();
    this.slow.setVertexBuffer(slot, buffer, offset, size);
  }

  setIndexBuffer(buffer: object, format: Format, offset = 0, size?: number) {
    if (this.accepts(buffer) && (format === "uint16" || format === "uint32") && range(offset, size))
      return this.write(
        4,
        this.id(buffer),
        format === "uint16" ? 1 : 2,
        offset,
        size ?? 0,
        size === undefined ? 1 : 0
      );
    this.flush();
    this.slow.setIndexBuffer(buffer, format, offset, size);
  }

  draw(count: number, instances = 1, first = 0, firstInstance = 0) {
    if (u32(count) && u32(instances) && u32(first) && u32(firstInstance))
      return this.write(5, count, instances, first, firstInstance);
    this.flush();
    this.slow.draw(count, instances, first, firstInstance);
  }

  drawIndexed(count: number, instances = 1, first = 0, baseVertex = 0, firstInstance = 0) {
    if (u32(count) && u32(instances) && u32(first) && i32(baseVertex) && u32(firstInstance))
      return this.write(6, count, instances, first, baseVertex, firstInstance);
    this.flush();
    this.slow.drawIndexed(count, instances, first, baseVertex, firstInstance);
  }

  end() {
    this.flush();
    this.slow.end();
  }
}
