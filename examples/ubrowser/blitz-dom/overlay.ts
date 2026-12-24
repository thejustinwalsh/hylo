import type { NativeDevice, NativeTexture } from "../webgpu/types/wgpu-bun";
import type { DomDocument } from "./dom.ts";

const shader = `
@group(0) @binding(0) var page: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fragment(@builtin(position) at: vec4f) -> @location(0) vec4f {
  return textureLoad(page, vec2u(at.xy), 0);
}`;

/** Blends the painted document over the window's frame. */
export class Overlay {
  #device: GPUDevice;
  #pipeline: GPURenderPipeline;
  #pixels = new Uint8Array(0);
  #texture?: GPUTexture;
  #group?: GPUBindGroup;

  constructor(native: NativeDevice, format: string) {
    // The checked binding types cover only what the window host uses.
    const device = (this.#device = native as unknown as GPUDevice);
    const module = device.createShaderModule({ code: shader });
    this.#pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: {
        module,
        entryPoint: "fragment",
        targets: [
          {
            format: format as GPUTextureFormat,
            blend: {
              color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
              alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
            },
          },
        ],
      },
      primitive: { topology: "triangle-list" },
    });
  }

  /** Returns true when the document was repainted. */
  draw(document: DomDocument, time: number, target: NativeTexture): boolean {
    const { width, height } = target;
    const device = this.#device;
    if (this.#texture?.width !== width || this.#texture.height !== height) {
      this.#texture?.destroy();
      this.#pixels = new Uint8Array(width * height * 4);
      this.#texture = device.createTexture({
        size: { width, height },
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#group = device.createBindGroup({
        layout: this.#pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: this.#texture.createView() }],
      });
    }
    const painted = document.paint(time, this.#pixels);
    if (painted)
      device.queue.writeTexture(
        { texture: this.#texture! },
        this.#pixels,
        { bytesPerRow: width * 4, rowsPerImage: height },
        { width, height },
      );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: (target as unknown as GPUTexture).createView(),
          loadOp: "load",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#group!);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    return painted;
  }
}
