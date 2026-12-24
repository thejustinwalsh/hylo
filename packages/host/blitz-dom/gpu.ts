// Standard WebGPU behavior that wgpu-bun 29.1.0 is missing and three.js uses.
import { globals } from "../webgpu/binding.ts";
import { decodeImage } from "./dom.ts";
import { CanvasElement, ImageElement } from "./media.ts";

type Stage = { module: object; entryPoint?: string };
type Method = (this: object, ...args: never[]) => unknown;
type Command = (pass: GPURenderPassEncoder) => void;

const sources = new WeakMap<object, string>();

/** The entry point is optional when the module has one function for the stage. */
function withEntryPoint<T extends Stage | undefined>(kind: string, stage: T): T {
  if (!stage || stage.entryPoint) return stage;
  const code = sources.get(stage.module) ?? "";
  const names = [...code.matchAll(new RegExp(`@${kind}\\b[^{;]*?\\bfn\\s+(\\w+)`, "g"))];
  return names.length === 1 ? { ...stage, entryPoint: names[0]![1] } : stage;
}

/**
 * Records commands for `executeBundles` to replay into a pass. Each method is
 * written out because a lookup by name stops Bun from trimming the runtime.
 */
class RenderBundleEncoder {
  readonly #commands: Command[] = [];
  setPipeline(...args: Parameters<GPURenderPassEncoder["setPipeline"]>) {
    this.#commands.push((pass) => pass.setPipeline(...args));
  }
  setBindGroup(index: number, group: GPUBindGroup | null, offsets?: Iterable<number>) {
    this.#commands.push((pass) => pass.setBindGroup(index, group, offsets));
  }
  setVertexBuffer(...args: Parameters<GPURenderPassEncoder["setVertexBuffer"]>) {
    this.#commands.push((pass) => pass.setVertexBuffer(...args));
  }
  setIndexBuffer(...args: Parameters<GPURenderPassEncoder["setIndexBuffer"]>) {
    this.#commands.push((pass) => pass.setIndexBuffer(...args));
  }
  draw(...args: Parameters<GPURenderPassEncoder["draw"]>) {
    this.#commands.push((pass) => pass.draw(...args));
  }
  drawIndexed(...args: Parameters<GPURenderPassEncoder["drawIndexed"]>) {
    this.#commands.push((pass) => pass.drawIndexed(...args));
  }
  drawIndirect(...args: Parameters<GPURenderPassEncoder["drawIndirect"]>) {
    this.#commands.push((pass) => pass.drawIndirect(...args));
  }
  drawIndexedIndirect(...args: Parameters<GPURenderPassEncoder["drawIndexedIndirect"]>) {
    this.#commands.push((pass) => pass.drawIndexedIndirect(...args));
  }
  pushDebugGroup(...args: Parameters<GPURenderPassEncoder["pushDebugGroup"]>) {
    this.#commands.push((pass) => pass.pushDebugGroup(...args));
  }
  popDebugGroup(...args: Parameters<GPURenderPassEncoder["popDebugGroup"]>) {
    this.#commands.push((pass) => pass.popDebugGroup(...args));
  }
  insertDebugMarker(...args: Parameters<GPURenderPassEncoder["insertDebugMarker"]>) {
    this.#commands.push((pass) => pass.insertDebugMarker(...args));
  }
  finish() {
    return { commands: this.#commands };
  }
}

type Origin = { x?: number; y?: number };
type Size = { width: number; height?: number } | [number, number?];

/** Uploads a decoded image to an 8-bit RGBA or BGRA texture. */
export function imagePixels(
  image: { width: number; data: Uint8Array },
  { origin: { x = 0, y = 0 } = {}, flipY = false }: { origin?: Origin; flipY?: boolean },
  width: number,
  height: number,
  { premultiply = false, bgra = false },
): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  for (let line = 0; line < height; line++) {
    const from = ((y + (flipY ? height - 1 - line : line)) * image.width + x) * 4;
    pixels.set(image.data.subarray(from, from + width * 4), line * width * 4);
  }
  if (premultiply || bgra)
    for (let i = 0; i < pixels.length; i += 4) {
      const scale = premultiply ? pixels[i + 3]! / 255 : 1;
      const [r, g, b] = [pixels[i]! * scale, pixels[i + 1]! * scale, pixels[i + 2]! * scale];
      pixels[i] = Math.round(bgra ? b : r);
      pixels[i + 1] = Math.round(g);
      pixels[i + 2] = Math.round(bgra ? r : b);
    }
  return pixels;
}

type DrawingLookup = (key: string) => Uint8Array | undefined;
type Pixels = { width: number; height: number; data: Uint8Array };

function uploadSource(source: unknown, find: DrawingLookup): Pixels {
  if (source instanceof ImageElement && source.data) return source as Pixels;
  const drawing = source instanceof CanvasElement ? source.drawing : undefined;
  if (!drawing) throw new TypeError("copyExternalImageToTexture needs a loaded image or 2D canvas");
  const png = find(drawing + ".png");
  if (!png)
    throw new Error(
      `2D canvas ${drawing} was not baked. Run bake.mjs on this build. ` +
        "Drawings that change between runs need an image or a shader instead.",
    );
  return decodeImage(png);
}

export function patchWgpuBun(find: DrawingLookup): void {
  const prototype = (name: string) =>
    (globals as unknown as Record<string, { prototype: Record<string, Method> }>)[name]!.prototype;
  const device = prototype("GPUDevice");
  const wrap = (
    name: string,
    around: (next: (...args: unknown[]) => unknown, d: any) => unknown,
  ) => {
    const original = device[name]!;
    device[name] = function (this: object, descriptor: never) {
      return around((...args) => original.apply(this, args as never[]), descriptor);
    };
  };
  wrap("createShaderModule", (next, descriptor) => {
    const module = next(descriptor) as object;
    sources.set(module, descriptor.code);
    return module;
  });
  for (const name of ["createRenderPipeline", "createRenderPipelineAsync"])
    wrap(name, (next, descriptor) =>
      next({
        ...descriptor,
        vertex: withEntryPoint("vertex", descriptor.vertex),
        fragment: withEntryPoint("fragment", descriptor.fragment),
      }),
    );
  for (const name of ["createComputePipeline", "createComputePipelineAsync"])
    wrap(name, (next, descriptor) =>
      next({ ...descriptor, compute: withEntryPoint("compute", descriptor.compute) }),
    );
  Object.assign(device, { createRenderBundleEncoder: () => new RenderBundleEncoder() });
  Object.assign(prototype("GPURenderPassEncoder"), {
    executeBundles(this: GPURenderPassEncoder, bundles: { commands: Command[] }[]) {
      for (const { commands } of bundles) for (const command of commands) command(this);
    },
  });
  Object.assign(prototype("GPUQueue"), {
    copyExternalImageToTexture(
      this: { writeTexture(...args: unknown[]): void },
      source: { source: unknown; origin?: Origin; flipY?: boolean },
      destination: { texture: { format: string }; premultipliedAlpha?: boolean },
      size: Size,
    ) {
      const image = uploadSource(source.source, find);
      const { format } = destination.texture;
      if (!/^(rgba|bgra)8unorm(-srgb)?$/.test(format))
        throw new TypeError("copyExternalImageToTexture cannot write " + format);
      const [width, height = 1] = Array.isArray(size) ? size : [size.width, size.height];
      const pixels = imagePixels(image, source, width, height, {
        premultiply: destination.premultipliedAlpha,
        bgra: format.startsWith("bgra"),
      });
      this.writeTexture(
        destination,
        pixels,
        { offset: 0, bytesPerRow: width * 4, rowsPerImage: height },
        { width, height, depthOrArrayLayers: 1 },
      );
    },
  });
}
