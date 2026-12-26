import type { NativeDevice, NativeTexture } from "../webgpu/types/wgpu-bun";
import type { CanvasBox } from "./canvas-box.ts";
import type { Backdrop, DomDocument } from "./dom.ts";

const shader = `
@group(0) @binding(0) var page: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return textureLoad(page, vec2u(at.xy), 0);
}`;

// Fills the viewport with a part of a picture, as a page's canvas fills its box.
const stretch = `
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var edges: sampler;
@group(0) @binding(2) var<uniform> part: vec4f;
struct Corner { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) i: u32) -> Corner {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Corner(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), part.xy + uv * part.zw);
}
@fragment fn fragment(corner: Corner) -> @location(0) vec4f {
  return textureSampleLevel(picture, edges, corner.uv, 0.0);
}`;

// Reads `step` x `step` texels for each pixel.
const shrink = `
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(2) var<uniform> step: vec4u;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let last = textureDimensions(picture) - 1u;
  var sum = vec3f(0.0);
  for (var y = 0u; y < step.x; y++) {
    for (var x = 0u; x < step.x; x++) {
      sum += textureLoad(picture, min(vec2u(at.xy) * step.x + vec2u(x, y), last), 0).rgb;
    }
  }
  return vec4f(sum / f32(step.x * step.x), 1.0);
}`;
const blur = `
struct Blur { direction: vec2f, deviation: f32, radius: f32 }
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var mirrored: sampler;
@group(0) @binding(2) var<uniform> blur: Blur;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(picture));
  var sum = vec4f(0.0);
  for (var i = -blur.radius; i <= blur.radius; i += 1.0) {
    let weight = exp(-0.5 * i * i / (blur.deviation * blur.deviation));
    let texel = (at.xy + i * blur.direction) / size;
    sum += vec4f(textureSampleLevel(picture, mirrored, texel, 0.0).rgb * weight, weight);
  }
  return vec4f(sum.rgb / sum.a, 1.0);
}`;
// Puts the filtered picture back over its area.
const restore = `
struct Restore {
  origin: vec2f, size: vec2f, color: mat4x4f, constant: vec3f, opacity: f32,
  shape: vec4f, radii: vec4f, axes: vec4f, offset: vec2f,
}
@group(0) @binding(0) var picture: texture_2d<f32>;
@group(0) @binding(1) var mirrored: sampler;
@group(0) @binding(2) var<uniform> restore: Restore;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let source = textureSampleLevel(picture, mirrored, (at.xy - restore.origin) / restore.size, 0.0);
  let color = (restore.color * vec4f(source.rgb, 1.0)).rgb + restore.constant;
  // The distance to the element's rounded border box.
  let local = restore.axes.xy * at.x + restore.axes.zw * at.y + restore.offset;
  let half = (restore.shape.zw - restore.shape.xy) * 0.5;
  let middle = local - restore.shape.xy - half;
  let side = select(restore.radii.wz, restore.radii.xy, middle.y < 0.0);
  let radius = select(side.y, side.x, middle.x < 0.0);
  let edge = abs(middle) - half + radius;
  let away = length(max(edge, vec2f(0.0))) + min(max(edge.x, edge.y), 0.0) - radius;
  let cover = saturate(0.5 - away / max(fwidth(away), 1e-6)) * restore.opacity;
  return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)) * cover, cover);
}`;

const over: GPUBlendState = {
  color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
};

/** The shaders that only some pages and window sizes need. */
const occasional: [code: string, blend?: GPUBlendState][] = [
  [stretch],
  [shrink],
  [blur],
  [restore, over],
];

interface Step {
  pipeline: GPURenderPipeline;
  group: GPUBindGroup;
  view: GPUTextureView;
}

interface Pipelines {
  shrink: GPURenderPipeline;
  blur: GPURenderPipeline;
  restore: GPURenderPipeline;
  sampler: GPUSampler;
}

/** Draws the painted document over the window's frame. */
export class Overlay {
  #device: GPUDevice;
  #format: GPUTextureFormat;
  #pipeline: GPURenderPipeline;
  #filters?: Pipelines;
  #stretch?: {
    pipeline: GPURenderPipeline;
    part: GPUBuffer;
    from?: GPUTexture;
    sharp?: boolean;
    group?: GPUBindGroup;
  };
  #pixels = new Uint8Array(0);
  /** The document that paints straight into the textures of the layers. */
  #document?: DomDocument;
  #direct = false;
  #size = "";
  #layers: { texture: GPUTexture; group: GPUBindGroup; backdrop?: Backdrop }[] = [];
  #count = 0;
  /** What one backdrop needs, for the filter and area that `key` names. */
  #scratch: {
    key: string;
    copy: GPUTexture;
    owned: { destroy(): void }[];
    steps: Step[];
    last: GPUBindGroup;
  }[] = [];

  constructor(native: NativeDevice, format: string) {
    // The checked binding types cover only what the window host uses.
    this.#device = native as unknown as GPUDevice;
    this.#format = format as GPUTextureFormat;
    this.#pipeline = this.#makePipeline(shader, this.#format, over);
  }

  /**
   * Make every pipeline once, for a build that records them. The page may need
   * some only on a player's screen.
   */
  makeAll(): void {
    for (const [code, blend] of occasional) this.#makePipeline(code, this.#format, blend);
  }

  #makePipeline(code: string, format: GPUTextureFormat, blend?: GPUBlendState) {
    const module = this.#device.createShaderModule({ code });
    return this.#device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format, ...(blend && { blend }) }] },
      primitive: { topology: "triangle-list" },
    });
  }

  /** Copy a texture that has the COPY_SRC usage to one of the same size. */
  copy(from: GPUTexture, to: GPUTexture): void {
    const encoder = this.#device.createCommandEncoder();
    encoder.copyTextureToTexture({ texture: from }, { texture: to }, [from.width, from.height]);
    this.#device.queue.submit([encoder.finish()]);
  }

  /**
   * Draw `from`, which needs the TEXTURE_BINDING usage, over `to` or in a box of it. The rest
   * gets the color `clear`.
   */
  stretch(from: GPUTexture, to: GPUTexture, box?: CanvasBox, clear?: () => GPUColorDict): void {
    const device = this.#device;
    const own = (this.#stretch ??= {
      pipeline: this.#makePipeline(stretch, this.#format),
      part: device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
    });
    const sharp = box?.sharp ?? false;
    if (own.from !== from || own.sharp !== sharp) {
      own.from = from;
      own.sharp = sharp;
      const filter = sharp ? "nearest" : "linear";
      own.group = device.createBindGroup({
        layout: own.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: from.createView() },
          { binding: 1, resource: device.createSampler({ minFilter: filter, magFilter: filter }) },
          { binding: 2, resource: { buffer: own.part } },
        ],
      });
    }
    const [width, height] = box ? [box.right - box.left, box.bottom - box.top] : [to.width, to.height];
    const { picture } = box ?? {};
    device.queue.writeBuffer(
      own.part,
      0,
      new Float32Array(
        picture
          ? [
              (box!.left - picture.left) / picture.width,
              (box!.top - picture.top) / picture.height,
              width / picture.width,
              height / picture.height,
            ]
          : [0, 0, 1, 1],
      ),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      label: "canvas to window",
      colorAttachments: [
        {
          view: to.createView(),
          loadOp: "clear",
          storeOp: "store",
          ...(box && clear && { clearValue: clear() }),
        },
      ],
    });
    // The box can be out of the window, or have no size.
    if (width > 0 && height > 0) {
      pass.setPipeline(own.pipeline);
      pass.setBindGroup(0, own.group!);
      if (box) pass.setViewport(box.left, box.top, width, height, 0, 1);
      pass.draw(3);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Returns true when the document was repainted. The target needs the
   * COPY_SRC usage if the document has a `backdrop-filter`.
   */
  draw(
    document: DomDocument,
    time: number,
    target: NativeTexture,
    clear?: boolean | GPUColorDict,
    /** What `document.paint` gave, when the caller has painted it. */
    layers?: number,
  ): boolean {
    const { width, height } = target;
    const device = this.#device;
    if (this.#document !== document) {
      this.#document = document;
      this.#size = "";
      this.#direct = document.share(device as unknown as NativeDevice);
    }
    if (this.#size !== width + "x" + height) {
      this.#size = width + "x" + height;
      for (const { texture } of this.#layers.splice(0)) texture.destroy();
      this.#count = 0;
      this.#pixels = new Uint8Array(this.#direct ? 0 : width * height * 4);
    }
    const painted = layers ?? document.paint(time);
    if (painted) this.#count = painted;
    let changed = false;
    for (let i = 0; i < painted; i++) {
      const layer = (this.#layers[i] ??= this.#layer(width, height));
      const result = document.layer(
        i,
        this.#direct ? (layer.texture as unknown as NativeTexture) : this.#pixels,
      );
      layer.backdrop = result.backdrop;
      if (!result.changed) continue;
      changed = true;
      if (this.#direct) continue;
      device.queue.writeTexture(
        { texture: layer.texture },
        this.#pixels,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height },
      );
    }
    const encoder = device.createCommandEncoder();
    const picture = target as unknown as GPUTexture;
    const view = picture.createView();
    for (let i = 0; i < this.#count; i++) {
      const { group, backdrop } = this.#layers[i]!;
      const filtered = backdrop && this.#filter(encoder, picture, backdrop, i);
      const loadOp = clear && !i ? "clear" : "load";
      const pass = encoder.beginRenderPass({
        label: "HTML over the game",
        colorAttachments: [
          { view, loadOp, storeOp: "store", ...(typeof clear === "object" && { clearValue: clear }) },
        ],
      });
      if (filtered) {
        const { x, y, width, height } = filtered;
        pass.setPipeline(this.#filters!.restore);
        pass.setBindGroup(0, filtered.group);
        pass.setScissorRect(x, y, width, height);
        pass.draw(3);
        pass.setScissorRect(0, 0, target.width, target.height);
      }
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    return changed;
  }

  #layer(
    width: number,
    height: number,
  ): { texture: GPUTexture; group: GPUBindGroup; backdrop?: Backdrop } {
    const texture = this.#device.createTexture({
      size: { width, height },
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        (this.#direct ? GPUTextureUsage.RENDER_ATTACHMENT : GPUTextureUsage.COPY_DST),
    });
    const group = this.#device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: texture.createView() }],
    });
    return { texture, group };
  }

  #filter(encoder: GPUCommandEncoder, picture: GPUTexture, backdrop: Backdrop, index: number) {
    const device = this.#device;
    const filters = (this.#filters ??= {
      shrink: this.#makePipeline(shrink, this.#format),
      blur: this.#makePipeline(blur, this.#format),
      restore: this.#makePipeline(restore, this.#format, over),
      sampler: device.createSampler({
        addressModeU: "mirror-repeat",
        addressModeV: "mirror-repeat",
        minFilter: "linear",
        magFilter: "linear",
      }),
    });
    const x = Math.round(backdrop.area.left);
    const y = Math.round(backdrop.area.top);
    const width = Math.min(picture.width, Math.round(backdrop.area.right)) - x;
    const height = Math.min(picture.height, Math.round(backdrop.area.bottom)) - y;
    if (width < 1 || height < 1) return undefined;
    // A wide blur has no detail, so do it on a smaller picture.
    const step = backdrop.blur >= 12 ? 4 : backdrop.blur >= 6 ? 2 : 1;
    const small = { width: Math.ceil(width / step), height: Math.ceil(height / step) };

    const key = JSON.stringify([backdrop, width, height]);
    if (this.#scratch[index]?.key !== key) {
      for (const old of this.#scratch[index]?.owned ?? []) old.destroy();
      const owned: { destroy(): void }[] = [];
      const make = (size: GPUExtent3DDict, usage: number) => {
        const texture = device.createTexture({
          size,
          format: this.#format,
          usage: GPUTextureUsage.TEXTURE_BINDING | usage,
        });
        owned.push(texture);
        return texture;
      };
      const bind = (
        pipeline: GPURenderPipeline,
        from: GPUTexture,
        values: Float32Array | Uint32Array,
      ) => {
        const buffer = device.createBuffer({
          size: values.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        owned.push(buffer);
        device.queue.writeBuffer(buffer, 0, values as Float32Array<ArrayBuffer>);
        const sampler = { binding: 1, resource: filters.sampler };
        return device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: from.createView() },
            ...(pipeline === filters.shrink ? [] : [sampler]),
            { binding: 2, resource: { buffer } },
          ],
        });
      };
      const copy = make({ width, height }, GPUTextureUsage.COPY_DST);
      const one = make(small, GPUTextureUsage.RENDER_ATTACHMENT);
      const steps: Step[] = [
        {
          pipeline: filters.shrink,
          group: bind(filters.shrink, copy, new Uint32Array([step, 0, 0, 0])),
          view: one.createView(),
        },
      ];
      const deviation = backdrop.blur / step;
      if (deviation > 0) {
        const two = make(small, GPUTextureUsage.RENDER_ATTACHMENT);
        const radius = Math.ceil(deviation * 3);
        const blurred = (from: GPUTexture, to: GPUTexture, x: number, y: number) =>
          steps.push({
            pipeline: filters.blur,
            group: bind(filters.blur, from, new Float32Array([x, y, deviation, radius])),
            view: to.createView(),
          });
        blurred(one, two, 1, 0);
        blurred(two, one, 0, 1);
      }
      const c = backdrop.color;
      const values = new Float32Array([
        ...[x, y, small.width * step, small.height * step],
        // WGSL stores a matrix by column. The picture is opaque.
        ...[0, 1, 2, 3].flatMap((column) => [0, 1, 2, 3].map((row) => c[row * 5 + column]!)),
        ...[c[4]!, c[9]!, c[14]!, backdrop.opacity],
        ...[...backdrop.shape, ...backdrop.radii, ...backdrop.inverse, 0, 0],
      ]);
      this.#scratch[index] = { key, copy, owned, steps, last: bind(filters.restore, one, values) };
    }
    const { copy, steps, last } = this.#scratch[index]!;
    encoder.copyTextureToTexture(
      { texture: picture, origin: { x, y } },
      { texture: copy },
      { width, height },
    );
    for (const { pipeline, group, view } of steps) {
      const pass = encoder.beginRenderPass({
        label: "backdrop-filter",
        colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
    }
    return { x, y, width, height, group: last };
  }
}
