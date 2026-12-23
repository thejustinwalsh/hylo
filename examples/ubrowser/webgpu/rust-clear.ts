// Direct Rust/wgpu bring-up. SDL3 is called through Bun FFI. No wgpu-bun
// objects or wgpu-native shared library participate in this process.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { dlopen, ptr, type Pointer } from "bun:ffi";
import { asPointer } from "./ffi-pointer.ts";
import { metalSymbols, MetalStatus } from "../../../native/gpu/generated/metal-ffi.ts";
import { checkBuffers } from "./buffer-proof.ts";

const sdlPath = process.env.HYLO_SDL3_LIB;
const gpuPath = process.env.HYLO_GPU_LIB;
if (!sdlPath || !gpuPath) throw new Error("Run ./run-rust-clear.sh");
const sdl = dlopen(sdlPath, {
  SDL_Init: { args: ["u32"], returns: "bool" },
  SDL_QuitSubSystem: { args: ["u32"], returns: "void" },
  SDL_GetError: { args: [], returns: "cstring" },
  SDL_GetVersion: { args: [], returns: "i32" },
  SDL_SetHint: { args: ["ptr", "ptr"], returns: "bool" },
  SDL_CreateWindow: { args: ["ptr", "i32", "i32", "u64"], returns: "ptr" },
  SDL_DestroyWindow: { args: ["ptr"], returns: "void" },
  SDL_Metal_CreateView: { args: ["ptr"], returns: "ptr" },
  SDL_Metal_GetLayer: { args: ["ptr"], returns: "ptr" },
  SDL_Metal_DestroyView: { args: ["ptr"], returns: "void" },
  SDL_ShowWindow: { args: ["ptr"], returns: "bool" },
  SDL_RaiseWindow: { args: ["ptr"], returns: "bool" },
  SDL_SetWindowSize: { args: ["ptr", "i32", "i32"], returns: "bool" },
  SDL_GetWindowSizeInPixels: { args: ["ptr", "ptr", "ptr"], returns: "bool" },
  SDL_PumpEvents: { args: [], returns: "void" },
  SDL_HasEvent: { args: ["u32"], returns: "bool" },
  SDL_FlushEvents: { args: ["u32", "u32"], returns: "void" },
}).symbols;
const rust = dlopen(gpuPath, metalSymbols).symbols;

// SDL3 public header constants (SDL_init.h, SDL_video.h, SDL_events.h).
const video = 0x20;
const flags = 0x20000000n | 0x20n | 0x2000n; // Metal | resizable | high pixel density
const quit = 0x100;
const windowCloseRequested = 0x210;
const string = (value: string) => Buffer.from(value + "\0");
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error(String(sdl.SDL_GetError()));
}
function gpuCheck(status: number) {
  if (status !== MetalStatus.OK) throw new Error("hylo_gpu_metal status " + status);
}
function pump() {
  sdl.SDL_PumpEvents();
  const closing = sdl.SDL_HasEvent(quit) || sdl.SDL_HasEvent(windowCloseRequested);
  sdl.SDL_FlushEvents(0, 0xffff);
  assert.ok(!closing, "Window was closed during the bounded proof");
}
function size(window: Pointer): [number, number] {
  const width = new Int32Array(1);
  const height = new Int32Array(1);
  check(sdl.SDL_GetWindowSizeInPixels(window, ptr(width), ptr(height)));
  return [width[0]!, height[0]!];
}
const pixel = new Uint8Array(4);
function clear(handle: number) {
  const status = rust.hylo_gpu_metal_clear(handle, 0.2, 0.6, 0.8, 1, ptr(pixel), 4n);
  if (status === MetalStatus.SKIP) return false;
  gpuCheck(status);
  assert.deepEqual([...pixel], [51, 153, 204, 255]);
  return true;
}
function createContext(layer: Pointer, dimensions: [number, number]) {
  const handle = rust.hylo_gpu_metal_create(layer, ...dimensions);
  if (!handle)
    throw new Error("Metal context creation failed: " + rust.hylo_gpu_metal_last_status());
  return handle;
}

async function verifyBufferOwnership(owner: number, primaryWindow: Pointer) {
  let window: Pointer | null = null;
  let view: Pointer | null = null;
  let context = 0;
  try {
    window = asPointer(
      sdl.SDL_CreateWindow(ptr(string("Hylo GPU ownership check")), 160, 120, flags),
    );
    check(window);
    view = asPointer(sdl.SDL_Metal_CreateView(window));
    check(view);
    const layer = asPointer(sdl.SDL_Metal_GetLayer(view));
    check(layer);
    check(sdl.SDL_ShowWindow(window));
    context = createContext(layer, size(window));
    return await checkBuffers(rust, owner, context);
  } finally {
    if (context) gpuCheck(rust.hylo_gpu_metal_destroy(context));
    if (view) sdl.SDL_Metal_DestroyView(view);
    if (window) sdl.SDL_DestroyWindow(window);
    check(sdl.SDL_RaiseWindow(primaryWindow));
  }
}
let window: Pointer | null = null;
let view: Pointer | null = null;
let handle = 0;
let initialized = false;
try {
  check(sdl.SDL_Init(video));
  initialized = true;
  check(sdl.SDL_SetHint(ptr(string("SDL_VIDEO_METAL_AUTO_RESIZE_DRAWABLE")), ptr(string("0"))));
  window = asPointer(sdl.SDL_CreateWindow(ptr(string("Hylo direct Rust WebGPU")), 320, 240, flags));
  check(window);
  view = asPointer(sdl.SDL_Metal_CreateView(window));
  check(view);
  const layer = asPointer(sdl.SDL_Metal_GetLayer(view));
  check(layer);
  check(sdl.SDL_ShowWindow(window));
  check(sdl.SDL_RaiseWindow(window));
  const initial = size(window);
  handle = createContext(layer, initial);
  let current = initial;
  let presented = 0;
  let skips = 0;
  let resizeRequested = false;
  const deadline = performance.now() + 30000;
  for (let attempts = 0; attempts < 360 && presented < 60; attempts++) {
    assert.ok(performance.now() < deadline, "Surface frame deadline exceeded");
    pump();
    const next = size(window);
    if (next.some((dimension, i) => dimension !== current[i])) {
      gpuCheck(rust.hylo_gpu_metal_resize(handle, ...next));
      current = next;
    }
    if (clear(handle)) presented++;
    else skips++;
    if (!resizeRequested && presented >= 20) {
      resizeRequested = true;
      check(sdl.SDL_SetWindowSize(window, 400, 300));
    }
    await Bun.sleep(12);
  }
  assert.equal(presented, 60);
  assert.ok(resizeRequested && current[0] !== initial[0]);
  gpuCheck(rust.hylo_gpu_metal_resize(handle, 0, 0));
  pixel.fill(9);
  assert.equal(rust.hylo_gpu_metal_clear(handle, 0.2, 0.6, 0.8, 1, ptr(pixel), 4n), 0);
  assert.deepEqual([...pixel], [9, 9, 9, 9]);
  gpuCheck(rust.hylo_gpu_metal_resize(handle, ...current));
  let resumedAfterSuspend = false;
  for (let attempts = 0; attempts < 60 && !resumedAfterSuspend; attempts++) {
    pump();
    resumedAfterSuspend = clear(handle);
    if (!resumedAfterSuspend) await Bun.sleep(30);
  }
  assert.ok(resumedAfterSuspend);
  pixel.fill(7);
  assert.equal(
    rust.hylo_gpu_metal_clear(handle, 0.2, 0.6, 0.8, 1, ptr(pixel), 3n),
    MetalStatus.INVALID_ARGUMENT,
  );
  assert.deepEqual([...pixel], [7, 7, 7, 7]);
  const bufferTransfer = await verifyBufferOwnership(handle, window);
  const retired = handle;
  gpuCheck(rust.hylo_gpu_metal_destroy(handle));
  handle = 0;
  assert.equal(
    rust.hylo_gpu_metal_clear(retired, 0.2, 0.6, 0.8, 1, ptr(pixel), 4n),
    MetalStatus.INVALID_HANDLE,
  );
  // Reuse the same SDL Metal layer with a new Rust context. The retired handle
  // remains invalid while the new device/queue/surface is live.
  handle = createContext(layer, current);
  assert.notEqual(handle, retired);
  let reopened = false;
  for (let attempts = 0; attempts < 60 && !reopened; attempts++) {
    pump();
    reopened = clear(handle);
    if (!reopened) await Bun.sleep(30);
  }
  assert.ok(reopened, "A newly created context must present");
  assert.equal(
    rust.hylo_gpu_metal_clear(retired, 0.2, 0.6, 0.8, 1, ptr(pixel), 4n),
    MetalStatus.INVALID_HANDLE,
  );
  gpuCheck(rust.hylo_gpu_metal_destroy(handle));
  handle = 0;
  const evidence = {
    runtime: Bun.version,
    sdl: sdl.SDL_GetVersion(),
    backend: "Rust wgpu Metal",
    presented,
    skips,
    initial,
    resized: current,
    centerRgba: [...pixel],
    reopened,
    staleHandleRejected: true,
    suspendedSkip: true,
    resumedAfterSuspend,
    shortOutputRejected: true,
    bufferTransfer,
  };
  writeFileSync(
    import.meta.dir + "/.reports/rust-clear.json",
    JSON.stringify(evidence, null, 2) + "\n",
  );
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  // Rust's surface borrows the layer, so it must go away before SDL's view.
  // If native teardown fails, terminate without freeing the borrowed layer.
  if (handle) gpuCheck(rust.hylo_gpu_metal_destroy(handle));
  if (view) sdl.SDL_Metal_DestroyView(view);
  if (window) sdl.SDL_DestroyWindow(window);
  if (initialized) sdl.SDL_QuitSubSystem(video);
}
