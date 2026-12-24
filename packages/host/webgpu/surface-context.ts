import { globals } from "./binding.ts";
import type {
  NativeDevice as Device,
  NativeTexture as Texture,
  NativeTextureView as View,
} from "./types/wgpu-bun";
import {
  NativeWindow,
  acquireStatus,
  type SurfaceFormat,
  type AlphaMode,
} from "./native-window.ts";

type Configuration = {
  device: Device;
  format: SurfaceFormat;
  usage?: number;
  alphaMode?: AlphaMode;
};
type SurfaceConfig = Required<Configuration>;

// The binding exposes native handles as ordinary JS properties. Guard the
// access after retirement so a retained swapchain wrapper cannot address a
// released texture through the binding. Native resources are still owned by
// wgpu-bun, so this is deliberately a prototype-only adapter.
function guardHandle<T extends Texture | View>(resource: T) {
  const handle = resource.handle;
  const release = resource.release.bind(resource);
  let live = true;
  Object.defineProperty(resource, "handle", {
    get() {
      if (!live) throw new Error("Surface frame resource has expired");
      return handle;
    },
  });
  Object.defineProperty(resource, "release", {
    value: () => {
      throw new Error("Surface resources are owned by the canvas context");
    },
  });
  return () => {
    if (!live) return;
    try {
      release();
    } finally {
      live = false;
    }
  };
}

type Frame = {
  texture: Texture;
  retire: () => void;
  views: (() => void)[];
  used: boolean;
};

export class SurfaceContext {
  #config: SurfaceConfig | null = null;
  #nativeSize = "";
  #frame: Frame | null = null;
  #presented = 0;
  #acquired = 0;
  #retired = 0;
  #viewsCreated = 0;
  #viewsRetired = 0;
  #acquireStatuses = new Map<number, number>();

  constructor(
    private readonly window: NativeWindow,
    private readonly ownsDevice: (device: Device) => boolean,
  ) {}

  get configured() {
    return this.#config !== null;
  }

  get presented() {
    return this.#presented;
  }

  get resources() {
    return {
      acquired: this.#acquired,
      retired: this.#retired,
      viewsCreated: this.#viewsCreated,
      viewsRetired: this.#viewsRetired,
      liveFrames: Number(this.#frame !== null),
    };
  }

  get acquisitions() {
    return Object.fromEntries(this.#acquireStatuses);
  }

  configure(configuration: Configuration): void {
    if (!this.ownsDevice(configuration.device))
      throw new Error("Canvas device is not owned by this window's adapter");
    if (configuration.format !== this.window.preferredFormat())
      throw new Error("Unsupported canvas format");
    const config: SurfaceConfig = {
      device: configuration.device,
      format: configuration.format,
      usage: configuration.usage ?? globals.GPUTextureUsage.RENDER_ATTACHMENT,
      alphaMode: configuration.alphaMode ?? "opaque",
    };
    if (config.alphaMode !== "opaque" && config.alphaMode !== "premultiplied")
      throw new Error("Unsupported canvas alpha mode");
    const previous = this.#config;
    if (
      previous &&
      Object.keys(config).every(
        (key) => config[key as keyof SurfaceConfig] === previous[key as keyof SurfaceConfig],
      )
    )
      return;
    this.discardFrame();
    this.#config = config;
    this.#nativeSize = "";
    // Do not configure a zero-sized or hidden drawable.
    this.#ensureNativeConfig();
  }

  #ensureNativeConfig(): boolean {
    const config = this.#config;
    if (!config || this.window.hidden) return false;
    const { pixelWidth, pixelHeight } = this.window.metrics();
    if (pixelWidth <= 0 || pixelHeight <= 0) return false;
    const size = pixelWidth + "x" + pixelHeight;
    if (size !== this.#nativeSize) {
      this.discardFrame();
      this.window.configure(config.device.handle, config.format, config.usage, config.alphaMode);
      this.#nativeSize = size;
    }
    return true;
  }

  // The host calls this before running a frame callback when the context is
  // configured. Treat transient drawable unavailability as a skipped frame.
  prepareFrame(): boolean {
    if (this.#frame) return true;
    if (!this.#ensureNativeConfig()) return false;
    const result = this.window.acquire();
    this.#acquireStatuses.set(result.status, (this.#acquireStatuses.get(result.status) ?? 0) + 1);
    if (!result.texture) {
      if (result.status === acquireStatus.outdated) {
        this.#nativeSize = "";
        return false;
      }
      if (result.status === acquireStatus.timeout || result.status === acquireStatus.occluded)
        return false;
      throw new Error("Surface acquisition failed: " + result.status);
    }
    const texture = new globals.GPUTexture(result.texture, "SDL surface frame");
    this.#acquired++;
    const frame: Frame = { texture, retire: guardHandle(texture), views: [], used: false };
    // The surface owns the image. It is presented or discarded by its context.
    texture.destroy = () => {
      throw new Error("Surface textures are retired by their context");
    };
    const createView = texture.createView.bind(texture);
    texture.createView = (descriptor) => {
      const view = createView(descriptor);
      frame.views.push(guardHandle(view));
      this.#viewsCreated++;
      return view;
    };
    this.#frame = frame;
    return true;
  }

  getCurrentTexture(): Texture {
    if (!this.prepareFrame() || !this.#frame)
      throw new Error("No drawable surface texture is available");
    this.#frame.used = true;
    return this.#frame.texture;
  }

  #retireFrame(frame: Frame): void {
    const errors: unknown[] = [];
    for (const retireView of frame.views) {
      try {
        retireView();
        this.#viewsRetired++;
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      frame.retire();
      this.#retired++;
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "Surface resources could not be retired");
  }

  presentFrame(): boolean {
    const frame = this.#frame;
    if (!frame) return false;
    if (!frame.used) {
      this.discardFrame();
      return false;
    }
    this.#frame = null;
    try {
      this.window.present();
      this.#presented++;
      return true;
    } finally {
      this.#retireFrame(frame);
    }
  }

  discardFrame(): void {
    const frame = this.#frame;
    if (!frame) return;
    this.#frame = null;
    try {
      this.#retireFrame(frame);
    } finally {
      this.window.discard();
    }
  }

  unconfigure(): void {
    this.discardFrame();
    this.window.unconfigure();
    this.#nativeSize = "";
    this.#config = null;
  }
}
