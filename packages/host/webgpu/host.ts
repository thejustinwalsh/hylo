import { create, globals } from "./binding.ts";
import type { NativeDevice as Device, NativeAdapter as Adapter } from "./types/wgpu-bun";
import {
  makeEventTarget,
  makeRaf,
  type CanvasModule,
  type Optional,
  type Platform,
  type Session,
} from "ubrowser/core";
import { configureNativeLibraries, platform as native } from "./host-paths.ts";
import { Gamepads } from "./gamepads.ts";
import { NativeWindow, type Metrics } from "./native-window.ts";
import { ProgressEvent } from "./progress-event.ts";
import { installObjectRelease } from "./release-objects.ts";
import { SurfaceContext } from "./surface-context.ts";

// The application host owns SDL, the WebGPU instance, the compatible adapter,
// and the single requested device. μBrowser owns the browser-style event loop.
export function createHost(
  options: {
    title: string;
    width: number;
    height: number;
    /** Never show the window. The page still runs, and draws to its own textures. */
    offscreen?: boolean;
    /** Open the window at the first `setVisible(true)`. Until then the page runs without it. */
    hidden?: boolean;
    /** A PNG file for the window's icon. */
    icon?: string;
    /** Gets the errors of frame callbacks and window listeners. Without it, they end the frame. */
    report?: (error: unknown) => void;
  } = { title: "Hylo WebGPU", width: 320, height: 240 },
) {
  configureNativeLibraries();
  const gpu = create(["backend=" + native.backend]);
  let window: NativeWindow | undefined;
  let adapter: Adapter | undefined;
  let device: Device | undefined;
  let devicePending = false;
  let warnedDeviceLimit = false;
  let splashDevice: Device | undefined;
  let context: SurfaceContext | undefined;
  let closed = false;
  let shown = !options.offscreen && !options.hidden;
  try {
    window = new NativeWindow(gpu.instance, options);
    installObjectRelease();
    adapter = new globals.GPUAdapter(window.requestAdapter(), gpu);
    // Both requests pass through the surface-compatible native adapter.
    const compatible = adapter;
    const nativeRequestDevice = adapter.requestDevice.bind(adapter);
    // The standard has a feature that says an adapter is more than a
    // compatibility one. wgpu does not list it, and three.js then turns off
    // multisampling. wgpu's Metal, Vulkan and D3D12 backends implement core
    // WebGPU, and the host accepts no adapter of another backend. Only wgpu's
    // OpenGL backend is a compatibility one.
    const core = "core-features-and-limits" as GPUFeatureName;
    const markCore = (owner: unknown) =>
      void (owner as { features: Set<GPUFeatureName> }).features.add(core);
    markCore(adapter);
    const originalRequestDevice: typeof nativeRequestDevice = async (descriptor) => {
      const required = [...((descriptor?.requiredFeatures ?? []) as Iterable<GPUFeatureName>)];
      const made = await nativeRequestDevice({
        ...descriptor,
        requiredFeatures: required.filter((name) => name !== core),
      } as typeof descriptor);
      markCore(made);
      return made;
    };
    adapter.requestDevice = async (descriptor) => {
      if (closed || device || devicePending) {
        if (!closed && !warnedDeviceLimit) {
          warnedDeviceLimit = true;
          console.warn("Hylo supports one WebGPU device per window. Reuse the existing device.");
        }
        throw new Error("The prototype supports one device per window");
      }
      devicePending = true;
      try {
        device = await originalRequestDevice(descriptor);
        return device;
      } finally {
        devicePending = false;
      }
    };
    gpu.requestAdapter = async (options) => {
      if (closed) return null;
      if (
        options?.forceFallbackAdapter ||
        (options?.backendType && options.backendType !== native.backend)
      )
        return null;
      return compatible;
    };
    gpu.getPreferredCanvasFormat = () => window!.preferredFormat();
    const nativeWindow = window;
    const surface = new SurfaceContext(
      nativeWindow,
      (candidate) => candidate === device || candidate === splashDevice,
    );
    context = surface;
    let metrics: Metrics = nativeWindow.metrics();
    let resized = false;
    const dpr = () => (metrics.width > 0 ? metrics.pixelWidth / metrics.width : 1);
    const unsupported = (service: string): never => {
      throw new Error(service + " is outside this prototype's host services");
    };
    class UnsupportedImage {
      src = "";
      width = 0;
      height = 0;
      complete = false;
      crossOrigin = null;
      onload = null;
      onerror = null;
      addEventListener = () => unsupported("Image decoding");
      removeEventListener = () => unsupported("Image decoding");
      constructor() {
        unsupported("Image decoding");
      }
    }
    class UnsupportedXhr {
      constructor() {
        unsupported("XMLHttpRequest");
      }
    }
    const doc: Platform["document"] = {
      ...makeEventTarget(options.report),
      body: {},
      createElement: () => unsupported("DOM element creation"),
      createElementNS: () => unsupported("DOM element creation"),
    };
    const requests: string[] = [];
    const canvas: CanvasModule & { ownerDocument: typeof doc; getRootNode(): typeof doc } = {
      ...makeEventTarget(options.report),
      ownerDocument: doc,
      getRootNode: () => doc,
      width: metrics.pixelWidth,
      height: metrics.pixelHeight,
      clientWidth: metrics.width,
      clientHeight: metrics.height,
      style: {},
      getContext(type) {
        requests.push(type);
        return type === "webgpu" ? surface : null;
      },
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: metrics.width,
        bottom: metrics.height,
        width: metrics.width,
        height: metrics.height,
        x: 0,
        y: 0,
      }),
      setPointerCapture() {},
      releasePointerCapture() {},
      hasPointerCapture: () => false,
      present: () => {
        surface.presentFrame();
      },
    };
    const navigator = { userAgent: "Hylo Bun host", platform: process.platform, gpu };
    const platform: Platform = {
      raf: makeRaf(options.report),
      window: {
        ...makeEventTarget(options.report),
        get innerWidth() {
          return metrics.width;
        },
        get innerHeight() {
          return metrics.height;
        },
        get devicePixelRatio() {
          return dpr();
        },
      },
      document: doc,
      navigator,
      canvas,
      images: {
        Image: UnsupportedImage,
        createImageBitmap: async () => unsupported("Image decoding"),
      },
      net: {
        fetch: fetch as Platform["net"]["fetch"],
        TextDecoder,
        XMLHttpRequest: UnsupportedXhr,
        ProgressEvent,
      },
    };
    const optional: Optional = {
      input: {
        pointer: {
          drain(emit) {
            for (const { kind, dx, dy, ...at } of nativeWindow.pointerEvents()) {
              const event = { ...at, pointerId: 1, pointerType: "mouse" as const };
              if (kind === "wheel") emit.wheel({ ...at, deltaX: dx, deltaY: dy, deltaMode: 0 });
              else if (kind === "leave") emit.leave?.();
              else if (kind === "move") emit.move({ ...event, button: -1, movementX: dx, movementY: dy });
              else if (kind) emit[kind](event);
            }
          },
        },
        gamepad: new Gamepads(nativeWindow),
        keyboard: {
          drain(emit) {
            for (const event of nativeWindow.keys()) {
              if ("text" in event) continue;
              const { down, ...key } = event;
              if (down) emit.down(key);
              else emit.up(key);
            }
          },
        },
        resize: {
          drain(emit) {
            if (resized) {
              resized = false;
              emit.resize(metrics.width, metrics.height);
            }
          },
        },
      },
    };
    /** Set while the open window is transparent, until its first frames are on the screen. */
    let reveal: { presented: number; deadline: number } | undefined;
    /** Take the window's events. Returns false when it was closed. */
    const pump = () => {
      if (closed || !nativeWindow.pump()) return false;
      const next = nativeWindow.metrics();
      if (
        next.width !== metrics.width ||
        next.height !== metrics.height ||
        next.pixelWidth !== metrics.pixelWidth ||
        next.pixelHeight !== metrics.pixelHeight
      ) {
        metrics = next;
        resized = true;
      }
      if (
        reveal &&
        (surface.presented >= reveal.presented || performance.now() > reveal.deadline)
      ) {
        reveal = undefined;
        nativeWindow.setOpacity(1);
      }
      return true;
    };
    return {
      platform,
      optional,
      canvas,
      gpu,
      context: surface,
      requests,
      globals: { ...globals, GPUCanvasContext: SurfaceContext },
      get device() {
        return device;
      },
      get metrics() {
        return metrics;
      },
      pump,
      /**
       * A device for a splash screen, with everything that the adapter supports.
       * The caller destroys it when the page's own first frame is ready.
       */
      async requestSplashDevice(): Promise<Device> {
        const { features, limits } = compatible as unknown as GPUAdapter;
        const requiredLimits: Record<string, number> = {};
        for (const name in limits) {
          const value = limits[name as keyof GPUSupportedLimits];
          if (typeof value === "number") requiredLimits[name] = value;
        }
        splashDevice = await originalRequestDevice({
          requiredFeatures: [...features] as GPUFeatureName[],
          requiredLimits,
        });
        return splashDevice;
      },
      resize(width: number, height: number) {
        nativeWindow.resize(width, height);
      },
      /** The window's keys, typed text and clipboard. */
      window: nativeWindow,
      pushKey(scancode: number, down: boolean) {
        nativeWindow.pushKey(scancode, down);
      },
      setVisible(visible: boolean) {
        // A window is black until macOS shows its first frame. Keep it transparent until then.
        if (visible && !shown) {
          nativeWindow.setOpacity(0);
          reveal = { presented: surface.presented + 3, deadline: performance.now() + 1000 };
        }
        shown = true;
        nativeWindow.setVisible(visible);
      },
      /** Run one frame. `behind` is for a session that does not draw to the window yet. */
      step(session: Session, time: number, behind = false): "presented" | "skipped" | "closed" {
        if (!pump()) return "closed";
        if (behind) {
          // It must run even while macOS shows no part of the window.
          session.update(time);
          gpu.processEvents();
          return "skipped";
        }
        if ((nativeWindow.hidden && shown) || metrics.pixelWidth <= 0 || metrics.pixelHeight <= 0)
          return "skipped";
        // Waiting for the desktop drawable can take most of a refresh. Collect
        // events that arrived during that wait before the game samples input.
        // Phones manage background transitions around acquisition separately.
        const desktop = native.os !== "ios" && native.os !== "android";
        const acquiring = desktop && surface.configured;
        const start = acquiring ? performance.now() : 0;
        if (surface.configured && !surface.prepareFrame()) return "skipped";
        const before = surface.presented;
        try {
          if (acquiring && performance.now() - start >= 1) {
            const size = metrics;
            if (!pump()) {
              surface.discardFrame();
              return "closed";
            }
            if (metrics !== size || (shown && nativeWindow.hidden)) {
              surface.discardFrame();
              return "skipped";
            }
          }
          session.update(time);
        } catch (error) {
          surface.discardFrame();
          throw error;
        }
        gpu.processEvents();
        return surface.presented > before ? "presented" : "skipped";
      },
      close(): void {
        if (closed) return;
        if (devicePending) throw new Error("Wait for the device request before closing");
        closed = true;
        try {
          surface.unconfigure();
        } finally {
          nativeWindow.close();
          try {
            device?.destroy();
          } finally {
            try {
              compatible.release();
            } finally {
              gpu.destroy();
            }
          }
        }
      },
    };
  } catch (error) {
    try {
      context?.unconfigure();
    } finally {
      window?.close();
      try {
        device?.destroy();
      } finally {
        try {
          adapter?.release();
        } finally {
          gpu.destroy();
        }
      }
    }
    throw error;
  }
}
