// A page can draw to any number of textures on its existing device. No second
// adapter, window or presentation queue is needed for an offscreen surface.
import type { Pixels } from "./bitmaps.ts";
import type { OffscreenCanvas } from "./offscreen.ts";

type Read = (
  device: GPUDevice,
  texture: GPUTexture,
) => Promise<{
  pixels: Uint8Array;
  width: number;
  height: number;
  format: string;
}>;

function unsupported(message: string): never {
  throw new DOMException(message, "NotSupportedError");
}

export class OffscreenGPU {
  #config?: GPUCanvasConfiguration;
  #texture?: GPUTexture;
  constructor(
    readonly canvas: OffscreenCanvas,
    private readonly owns: (device: GPUDevice) => boolean,
    private readonly read: Read,
  ) {}
  get [Symbol.toStringTag]() {
    return "GPUCanvasContext";
  }
  configure(config: GPUCanvasConfiguration) {
    if (!config?.device || !this.owns(config.device))
      throw new TypeError("OffscreenCanvas needs the page's WebGPU device");
    const {
      format,
      device,
      usage = GPUTextureUsage.RENDER_ATTACHMENT,
      colorSpace = "srgb",
      alphaMode = "opaque",
    } = config;
    const viewFormats = Array.from(config.viewFormats ?? []);
    if (format !== "bgra8unorm" && format !== "rgba8unorm")
      unsupported("OffscreenCanvas needs bgra8unorm or rgba8unorm");
    if (viewFormats.some((view) => view !== format && view !== format + "-srgb"))
      unsupported("The view format must match the offscreen texture");
    if (colorSpace !== "srgb" || config.toneMapping?.mode === "extended")
      unsupported("OffscreenCanvas supports standard sRGB color");
    if (alphaMode !== "opaque" && alphaMode !== "premultiplied")
      throw new TypeError("Invalid alphaMode");
    if (!Number.isInteger(usage) || usage < 1 || usage > 31)
      throw new TypeError("Invalid offscreen texture usage");
    if (
      usage & GPUTextureUsage.STORAGE_BINDING &&
      format === "bgra8unorm" &&
      !device.features.has("bgra8unorm-storage")
    )
      unsupported("Configure rgba8unorm storage or enable bgra8unorm-storage");
    this.discard();
    this.#config = { device, format, usage, colorSpace, alphaMode, viewFormats };
  }
  getConfiguration() {
    const config = this.#config;
    return config ? { ...config, viewFormats: Array.from(config.viewFormats ?? []) } : null;
  }
  discard() {
    this.#texture?.destroy();
    this.#texture = undefined;
  }
  unconfigure() {
    this.discard();
    this.#config = undefined;
  }
  getCurrentTexture() {
    const config = this.#config;
    if (!config) throw new DOMException("Configure the OffscreenCanvas first", "InvalidStateError");
    if (this.#texture) return this.#texture;
    const { width, height } = this.canvas;
    const max = config.device.limits.maxTextureDimension2D;
    if (!width || !height || width > max || height > max)
      throw new DOMException("Invalid offscreen texture dimensions", "InvalidStateError");
    return (this.#texture = config.device.createTexture({
      label: "OffscreenCanvas",
      size: { width, height },
      format: config.format,
      viewFormats: config.viewFormats,
      usage: config.usage! | GPUTextureUsage.COPY_SRC,
    }));
  }
  /** Only an explicit snapshot reads the texture back. The copy is submitted
   * before the first await, so later drawing cannot change the captured image. */
  async snapshot(): Promise<Pixels> {
    const texture = this.getCurrentTexture();
    const { device, alphaMode } = this.#config!;
    const { pixels: data, width, height, format } = await this.read(device, texture);
    const bgra = format === "bgra8unorm";
    for (let i = 0; i < data.length; i += 4) {
      if (bgra) [data[i], data[i + 2]] = [data[i + 2]!, data[i]!];
      if (alphaMode === "opaque") data[i + 3] = 255;
      else {
        const alpha = data[i + 3]!;
        if (alpha !== 255)
          for (let c = 0; c < 3; c++)
            data[i + c] = alpha ? Math.min(255, Math.round((data[i + c]! * 255) / alpha)) : 0;
      }
    }
    return { data, width, height };
  }
}
