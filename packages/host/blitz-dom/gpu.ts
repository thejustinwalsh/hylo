// Standard WebGPU behavior that wgpu-bun 29.1.0 is missing and three.js uses.
import { makeEvent, makeEventTarget } from "ubrowser/core";
import { globals } from "../webgpu/binding.ts";
import { type DrawingLookup, type Pixels, sourcePixels } from "./images.ts";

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

function uploadSource(source: unknown, find: DrawingLookup): Pixels {
  const pixels = sourcePixels(source, find);
  if (pixels) return pixels;
  throw new TypeError(
    "copyExternalImageToTexture needs a loaded image, ImageBitmap, ImageData or 2D canvas",
  );
}

type ErrorHandler = ((event: object) => void) | null;
interface PatchedDevice {
  onuncapturederror: ErrorHandler;
  addEventListener: ReturnType<typeof makeEventTarget>["addEventListener"];
}

/**
 * An error that no error scope catches goes to the listeners of the device, then to its
 * handler, and then to `uncaught`, unless the page prevents that.
 */
function patchErrors(
  device: Record<string, Method>,
  report: (error: unknown) => void,
  uncaught: (device: object, message: string) => boolean,
) {
  const targets = new WeakMap<object, ReturnType<typeof makeEventTarget>>();
  const targetOf = (own: object) => {
    let target = targets.get(own);
    if (!target) targets.set(own, (target = makeEventTarget(report)));
    return target;
  };
  type Listen = PatchedDevice["addEventListener"];
  const handle = device.handleUncapturedError!;
  Object.assign(device, {
    addEventListener(this: object, ...args: Parameters<Listen>) {
      targetOf(this).addEventListener(...args);
    },
    removeEventListener(this: object, ...args: Parameters<Listen>) {
      targetOf(this).removeEventListener(...args);
    },
    dispatchEvent(this: object, event: { type: string }) {
      return targetOf(this).dispatchEvent(event as never);
    },
    handleUncapturedError(this: PatchedDevice, ...args: never[]) {
      const page = this.onuncapturederror;
      // The original gives its event to the handler, or logs the error without one.
      const own = ({ error }: { error: { message: string } }) => {
        this.onuncapturederror = page;
        const event = makeEvent(
          "uncapturederror",
          {
            error,
            defaultPrevented: false,
            preventDefault() {
              event.defaultPrevented = true;
            },
          },
          this,
        ) as { defaultPrevented: boolean } & ReturnType<typeof makeEvent>;
        targetOf(this).dispatchEvent(event);
        try {
          page?.call(this, event);
        } catch (thrown) {
          report(thrown);
        }
        if (!event.defaultPrevented && !uncaught(this, error.message) && !page)
          console.error("Uncaught WebGPU error: " + error.message);
      };
      this.onuncapturederror = own as unknown as ErrorHandler;
      try {
        handle.apply(this, args);
      } finally {
        if (this.onuncapturederror === (own as unknown as ErrorHandler))
          this.onuncapturederror = page;
      }
    },
  });
}

/** wgpu ends the app for a usage it does not know. For none it gives an error, as browsers do. */
function knownUsage(kind: string, usage: number, known: number): number {
  if (!(usage & ~known)) return usage;
  console.warn(`A ${kind} has the unknown usage 0x${(usage & ~known).toString(16)}`);
  return 0;
}

export function patchWgpuBun(
  find: DrawingLookup,
  report: (error: unknown) => void,
  /** Returns whether it has shown the error. */
  uncaught: (device: object, message: string) => boolean,
): void {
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
  patchErrors(device, report, uncaught);
  wrap("createBuffer", (next, descriptor) =>
    next({ ...descriptor, usage: knownUsage("buffer", descriptor.usage, 0x3ff) }),
  );
  // TRANSIENT_ATTACHMENT, 0x20, only saves memory, and wgpu does not have it.
  wrap("createTexture", (next, descriptor) =>
    next({ ...descriptor, usage: knownUsage("texture", descriptor.usage & ~0x20, 0x1f) }),
  );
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
