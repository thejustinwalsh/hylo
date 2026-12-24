// The small part of WebGPU that the game uses, on wgpu-native and window.c.
// Shared: it knows neither the runtime nor the system.
import type { Native, Pointer } from "./symbols.ts";

const CLEAR = 2;
const STORE = 1;
const COPY_SRC = 0x01;
const RENDER_ATTACHMENT = 0x10;

export function openWindow(
  { calls, ptr, store, load }: Native,
  options: { width: number; height: number; hidden: boolean },
) {
  const text = (value: string) =>
    Uint8Array.from([...value, "\0"], (letter) => letter.charCodeAt(0));
  const need = <T>(value: T | null, what: string): T => {
    if (value === null || value === (0 as never))
      throw new Error(`${what}: ${calls.hylo_window_error()}`);
    return value;
  };
  const instance = need(calls.wgpuCreateInstance(null), "instance");
  const window = need(
    calls.hylo_window_create(
      instance,
      ptr(text("Hylo")),
      options.width,
      options.height,
      options.hidden,
      options.hidden,
    ),
    "window",
  );
  const size = new Int32Array(4);
  const metrics = () => {
    need(calls.hylo_window_metrics(window, ptr(size)), "size");
    return { width: size[0]!, height: size[1]!, pixelWidth: size[2]!, pixelHeight: size[3]! };
  };

  // WGPURenderPassColorAttachment, WGPURenderPassDescriptor and two addresses.
  const attachment = new DataView(new ArrayBuffer(72));
  const pass = new DataView(new ArrayBuffer(64));
  const list = new DataView(new ArrayBuffer(8));
  const slot = new DataView(new ArrayBuffer(8));
  const created = (handle: Pointer | null, what: string) => ({ handle: need(handle, what) });

  let device: Pointer | null = null;
  let texture: Pointer | null = null;
  const views: Pointer[] = [];
  const pixel = new Uint8Array(4);

  const queue = {
    submit(buffers: { handle: Pointer }[]) {
      const queue = calls.wgpuDeviceGetQueue(device);
      for (const { handle } of buffers) {
        store(list, 0, handle);
        calls.wgpuQueueSubmit(queue, 1, ptr(list));
        calls.wgpuCommandBufferRelease(handle);
      }
    },
  };
  const createCommandEncoder = () => {
    const { handle } = created(calls.wgpuDeviceCreateCommandEncoder(device, null), "encoder");
    return {
      beginRenderPass({ colorAttachments: [color] }: any) {
        const { r, g, b, a } = color.clearValue;
        store(attachment, 8, color.view.handle);
        attachment.setUint32(16, 0xffffffff, true);
        attachment.setUint32(32, CLEAR, true);
        attachment.setUint32(36, STORE, true);
        [r, g, b, a].forEach((value, index) => attachment.setFloat64(40 + index * 8, value, true));
        pass.setUint32(24, 1, true);
        store(pass, 32, ptr(attachment));
        const render = created(calls.wgpuCommandEncoderBeginRenderPass(handle, ptr(pass)), "pass");
        return {
          end() {
            calls.wgpuRenderPassEncoderEnd(render.handle);
            calls.wgpuRenderPassEncoderRelease(render.handle);
          },
        };
      },
      finish() {
        const buffer = created(calls.wgpuCommandEncoderFinish(handle, null), "commands");
        calls.wgpuCommandEncoderRelease(handle);
        return buffer;
      },
    };
  };
  const adapter = need(calls.hylo_window_request_adapter(window), "adapter");
  let format = 0;
  const context = {
    configure(configuration: { format: string }) {
      format = configuration.format === "bgra8unorm" ? 1 : 2;
      if (options.hidden) return;
      need(
        calls.hylo_window_configure(window, device, format, RENDER_ATTACHMENT | COPY_SRC, 0),
        "configure",
      );
    },
    getCurrentTexture() {
      if (!texture && options.hidden) {
        texture = need(calls.hylo_offscreen_texture(device, size[2]!, size[3]!, format), "texture");
      } else if (!texture) {
        const status = calls.hylo_window_acquire(window, ptr(slot));
        texture = need(load(slot, 0), "surface status " + status);
      }
      const current = texture;
      return {
        createView() {
          const view = created(calls.wgpuTextureCreateView(current, null), "view");
          views.push(view.handle);
          return view;
        },
      };
    },
  };
  return {
    metrics,
    context,
    gpu: {
      requestAdapter: async () => ({
        requestDevice: async () => {
          device = need(calls.hylo_request_device(instance, adapter), "device");
          return { queue, createCommandEncoder };
        },
      }),
      getPreferredCanvasFormat: () =>
        calls.hylo_window_preferred_format(window) === 1 ? "bgra8unorm" : "rgba8unorm",
    },
    pump: () => calls.hylo_window_pump(window) === 1,
    /** Returns the first pixel of the frame as bytes, or null when nothing was drawn. */
    present(read: boolean): Uint8Array | null {
      if (!texture) return null;
      if (read) need(calls.hylo_read_pixel(device, texture, ptr(pixel)), "pixel");
      for (const view of views.splice(0)) calls.wgpuTextureViewRelease(view);
      if (!options.hidden) need(calls.hylo_window_present(window), "present");
      calls.wgpuTextureRelease(texture);
      texture = null;
      return pixel;
    },
  };
}
