import { create, globals } from "./binding.ts";
import type { NativeDevice as Device, NativeAdapter as Adapter } from "./types/wgpu-bun";
import {
  makeEventTarget,
  makeRaf,
  pointerFromState,
  type CanvasModule,
  type Optional,
  type Platform,
  type Session,
} from "../../../packages/ubrowser/core.ts";
import { configureNativeLibraries } from "./host-paths.ts";
import { NativeWindow, type Metrics } from "./native-window.ts";
import { SurfaceContext } from "./surface-context.ts";

// The application host owns SDL, the WebGPU instance, the compatible adapter,
// and the single requested device. μBrowser owns the browser-style event loop.
export function createHost(options = { title: "Hylo WebGPU", width: 320, height: 240 }) {
  configureNativeLibraries();
  const gpu = create(["backend=metal"]);
  let window: NativeWindow | undefined;
  let adapter: Adapter | undefined;
  let device: Device | undefined;
  let devicePending = false;
  let context: SurfaceContext | undefined;
  let closed = false;
  try {
    window = new NativeWindow(gpu.instance, options);
    adapter = new globals.GPUAdapter(window.requestAdapter(), gpu);
    // Both requests pass through the surface-compatible native adapter.
    const compatible = adapter;
    const originalRequestDevice = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async (descriptor) => {
      if (closed || device || devicePending)
        throw new Error("The prototype supports one device per window");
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
        (options?.backendType && options.backendType !== "metal")
      )
        return null;
      return compatible;
    };
    gpu.getPreferredCanvasFormat = () => window!.preferredFormat();
    const nativeWindow = window;
    const surface = new SurfaceContext(nativeWindow, (candidate) => candidate === device);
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
      ...makeEventTarget(),
      body: {},
      createElement: () => unsupported("DOM element creation"),
      createElementNS: () => unsupported("DOM element creation"),
    };
    const requests: string[] = [];
    const canvas: CanvasModule & { ownerDocument: typeof doc; getRootNode(): typeof doc } = {
      ...makeEventTarget(),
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
      raf: makeRaf(),
      window: {
        ...makeEventTarget(),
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
        ProgressEvent: class {},
      },
    };
    const optional: Optional = {
      input: {
        pointer: pointerFromState(() => nativeWindow.pointer()),
        keyboard: {
          drain(emit) {
            for (const { down, ...key } of nativeWindow.keys()) {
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
      resize(width: number, height: number) {
        nativeWindow.resize(width, height);
      },
      pushKey(scancode: number, down: boolean) {
        nativeWindow.pushKey(scancode, down);
      },
      setVisible(visible: boolean) {
        nativeWindow.setVisible(visible);
      },
      step(session: Session, time: number): "presented" | "skipped" | "closed" {
        if (closed || !nativeWindow.pump()) return "closed";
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
        if (nativeWindow.hidden || metrics.pixelWidth <= 0 || metrics.pixelHeight <= 0)
          return "skipped";
        if (surface.configured && !surface.prepareFrame()) return "skipped";
        const before = surface.presented;
        try {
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
