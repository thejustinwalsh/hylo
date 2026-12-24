// Opens the host's window and clears it through wgpu-native, with calls that
// Static Hermes compiles to C calls. window.c and surface.c are the ones that the
// macOS app uses.
"use strict";

const createInstance = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuCreateInstance(descriptor: c_ptr): c_ptr { throw 0; });
const getQueue = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuDeviceGetQueue(device: c_ptr): c_ptr { throw 0; });
const createEncoder = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuDeviceCreateCommandEncoder(device: c_ptr, descriptor: c_ptr): c_ptr { throw 0; });
const createView = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuTextureCreateView(texture: c_ptr, descriptor: c_ptr): c_ptr { throw 0; });
const beginPass = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuCommandEncoderBeginRenderPass(encoder: c_ptr, descriptor: c_ptr): c_ptr { throw 0; });
const endPass = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuRenderPassEncoderEnd(pass: c_ptr): void {});
const finish = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuCommandEncoderFinish(encoder: c_ptr, descriptor: c_ptr): c_ptr { throw 0; });
const submit = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuQueueSubmit(queue: c_ptr, count: c_size_t, buffers: c_ptr): void {});
const releasePass = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuRenderPassEncoderRelease(value: c_ptr): void {});
const releaseEncoder = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuCommandEncoderRelease(value: c_ptr): void {});
const releaseBuffer = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuCommandBufferRelease(value: c_ptr): void {});
const releaseView = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuTextureViewRelease(value: c_ptr): void {});
const releaseTexture = $SHBuiltin.extern_c({ include: "webgpu.h" },
  function wgpuTextureRelease(value: c_ptr): void {});

const windowError = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_error(): c_ptr { throw 0; });
const createWindow = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_create(instance: c_ptr, title: c_ptr, width: c_i32, height: c_i32,
    hidden: c_bool, background: c_bool): c_ptr { throw 0; });
const pump = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_pump(window: c_ptr): c_i32 { throw 0; });
const metrics = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_metrics(window: c_ptr, out: c_ptr): c_i32 { throw 0; });
const requestAdapter = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_request_adapter(window: c_ptr): c_ptr { throw 0; });
const preferredFormat = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_preferred_format(window: c_ptr): c_u32 { throw 0; });
const configure = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_configure(window: c_ptr, device: c_ptr, format: c_u32, usage: c_u64,
    alpha: c_u32): c_i32 { throw 0; });
const acquire = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_acquire(window: c_ptr, texture: c_ptr): c_u32 { throw 0; });
const present = $SHBuiltin.extern_c({ include: "window.h" },
  function hylo_window_present(window: c_ptr): c_i32 { throw 0; });
const requestDevice = $SHBuiltin.extern_c({ include: "window.h" },
  function probe_request_device(instance: c_ptr, adapter: c_ptr): c_ptr { throw 0; });
const toText = $SHBuiltin.extern_c({ declared: true, hv: true },
  function _sh_asciiz_to_string(runtime: c_ptr, text: c_ptr, length: c_ptrdiff_t): string { throw 0; });

const NONE: c_ptr = $SHBuiltin.c_null();

function fail(what: string): void {
  throw Error(what + ": " + toText($SHBuiltin.c_native_runtime(), windowError(), -1));
}

const instance: c_ptr = createInstance(NONE);
const title: any = new Uint8Array([72, 121, 108, 111, 0]);
const window: c_ptr = createWindow(instance, ptr(title), 640, 480, 0, 0);
if (window === NONE) fail("window");
const adapter: c_ptr = requestAdapter(window);
if (adapter === NONE) fail("adapter");
const device: c_ptr = requestDevice(instance, adapter);
if (device === NONE) throw Error("no device");
const queue: c_ptr = getQueue(device);
// Texture usage 16 is RENDER_ATTACHMENT.
if (configure(window, device, preferredFormat(window), 16, 0) === 0) fail("configure");

const size: any = new Int32Array(4);
metrics(window, ptr(size));
print("window " + String(size[0]) + "x" + String(size[1]) + ", pixels " + String(size[2]) + "x" +
  String(size[3]));

// WGPURenderPassColorAttachment (72 bytes) and WGPURenderPassDescriptor (64
// bytes). A c_ptr has the address as the bits of a number, so a Float64Array
// stores it unchanged.
const attachment: any = new Float64Array(9);
const attachmentInts: any = new Uint32Array(attachment.buffer);
const pass: any = new Float64Array(8);
const passInts: any = new Uint32Array(pass.buffer);
const texture: any = new Float64Array(1);
const commands: any = new Float64Array(1);
attachmentInts[4] = 0xffffffff; // no depth slice
attachmentInts[8] = 2; // clear
attachmentInts[9] = 1; // store
passInts[6] = 1; // one attachment
pass[4] = ptr(attachment);

function frame(r: number, g: number, b: number): boolean {
  const status: number = acquire(window, ptr(texture));
  if (status !== 1 && status !== 2) return false;
  const view: c_ptr = createView(texture[0], NONE);
  attachment[1] = (view: any);
  attachment[5] = r;
  attachment[6] = g;
  attachment[7] = b;
  attachment[8] = 1;
  const encoder: c_ptr = createEncoder(device, NONE);
  const render: c_ptr = beginPass(encoder, ptr(pass));
  endPass(render);
  releasePass(render);
  const buffer: c_ptr = finish(encoder, NONE);
  commands[0] = (buffer: any);
  submit(queue, 1, ptr(commands));
  releaseBuffer(buffer);
  releaseEncoder(encoder);
  releaseView(view);
  if (present(window) === 0) fail("present");
  releaseTexture(texture[0]);
  return true;
}

let frames: number = 0;
const start: number = performance.now();
const seconds: number = 25;
while (pump(window) === 1 && performance.now() - start < seconds * 1000) {
  if (frame(1, 0.4, 0.1)) frames++;
  if (frames === 60) print("60 frames in " + String(Math.round(performance.now() - start)) + " ms");
}
print("ended after " + String(frames) + " frames");
