# One wgpu for the game and the page

This crate puts wgpu-native and the [Blitz DOM library](../blitz-dom) into one library, so an app has one copy of wgpu, and Blitz paints on the game's own GPU device. The page's picture then never goes through memory.

This is the default build, and needs libclang:

```bash
bash packages/bundler/native/build.sh
```

The platform package has this `libwgpu_native` and no `libhylo_blitz_dom`. With `HYLO_ONE_WGPU=0` the build makes `libhylo_blitz_dom` alone, and the app loads the released wgpu-native beside it. The bundler and the host look at which files the package has.

## How it works

- The sources are those of blitz-dom, with the feature `shared-gpu`. It adds [shared.rs](../blitz-dom/src/shared.rs) with two C functions: `dom_share_device` takes a `WGPUDevice`, and `dom_layer_texture` paints a layer into a `WGPUTexture`.
- [fetch.sh](fetch.sh) gets the pinned sources of wgpu and wgpu-native and applies our patches. Nothing of them is committed.
- [wgpu.patch](wgpu.patch) adds `Device::from_core_shared`. wgpu-native and the wgpu crate are both thin layers over wgpu-core objects that have ids in a shared `Global`. The function makes a `wgpu::Device` from the ids of an existing device. The wrapper frees nothing, and holds a reference to the handle that does.
  `Device::time_passes` makes the passes of the painter write their times to a query set of the page.
- [wgpu-core.patch](wgpu-core.patch) moves command pool resets off the Android page thread once a submission fence has passed. Each encoder travels with all its command buffers. The worker returns the encoder to the device allocator after reset. It can queue two batches. If the worker is unavailable or busy with a full queue, the submitting thread performs the reset. Resource trackers, mapping and submission callbacks stay on the caller. Queue teardown drains the worker before releasing the device.
- [wgpu-hal.patch](wgpu-hal.patch) fixes timestamps on Metal. wgpu copies them without waiting for the passes that write them, so the last pass had no end time, or that of an earlier frame.
- [wgpu-native.patch](wgpu-native.patch) makes the port build with wgpu 30.0.2 from crates.io, and lets Rust code read the ids behind a handle. It also gives timestamps in nanoseconds, as WebGPU says, and not in the GPU's own unit.

The other way round, `wgpu-native` on version 29 for both, is not possible: vello_gpu needs wgpu 30.

## The port of wgpu-native

wgpu-native has no release for wgpu 30. The source is the head of [gfx-rs/wgpu-native#630](https://github.com/gfx-rs/wgpu-native/pull/630) by Inner-Daemons and Matt Hargett, which is not merged. It targets a development version between wgpu 30 and 31, and needs four small changes for 30.0.2.

Our patch also gives each thread its own stack of error scopes. wgpu-native has one for the device, in version 29 too, so pipelines that are made on several threads at once can get each other's errors. `../webgpu/run.sh --async-pipelines` checks it.

## Differences in the C interface

wgpu-bun 29.1.0 is written for wgpu-native 29 and refuses version 30 unless `WGPU_BUN_ALLOW_UNTESTED_GENERATION=1` is set. The host sets it for this library only. The headers and exported functions of 29.0.1.1 and the port were compared for that:

- `webgpu.h` is the same file, so its structs, enums and functions are too.
- `wgpu.h` keeps the value of every constant.
- `wgpuDevicePoll` got a fourth parameter and another result. wgpu-bun calls it with three, so the fourth would be whatever is in the register. The patch keeps the old function and calls the new one `wgpuDevicePollTimeout`.
- `WGPUDeviceExtras`, `WGPUNativeLimits`, `WGPUBindGroupEntryExtras` and `WGPUSurfaceConfigurationExtras` got more fields at the end. Neither wgpu-bun nor our C code makes one. Code that starts to must use the new header.
- `wgpuDeviceCreateShaderModuleSpirV` is gone. Nothing here calls it.

Compare them again after a change of either version.

## Retained layers

The overlay owns the contents of each layer texture between frames. When only
bounded text or fills change near the top of a single layer, the host draws a
rectangle from the original top-left corner. It includes the old and new ink
and keeps extra sampling space to the right and below each overlapping filter.
The copy back to the retained layer excludes that extra space. Resizing,
changing targets, missing a paint or encountering an unsupported effect forces
a complete draw.

Eligible patches can replay their drawing commands on a worker while the host
prepares the canvas. The host waits for the current frame before encoding GPU
commands. It retains control of input, image uploads and submission.

## Check

[proof.ts](proof.ts) draws a game texture and a document in one frame. Run it with the pinned Bun and `HYLO_NATIVE_LIB` set to a folder with all the libraries of an app:

```bash
bun proof.ts pixels out        # both ways to paint give the same pixels
bun proof.ts retained          # compare consecutive partial paints with full redraws
bun proof.ts bench direct 2560 1600
bun proof.ts bench copy 2560 1600
```

`HYLO_BLITZ_COPY=1` makes the host copy the picture through memory with this library too.

## As a static library

For an app that links everything into itself, as on iOS and Android:

```bash
bash build-static.sh ios
bash build-static.sh ios-simulator
ANDROID_NDK_HOME=... bash build-static.sh android
```

Each writes `libhylo_one_wgpu.a` for arm64 to `target/static/`, with the functions of wgpu-native and the `dom_` functions of Blitz, and prints the system libraries to link with it. The Rust targets are `aarch64-apple-ios`, `aarch64-apple-ios-sim` and `aarch64-linux-android`.

## What is tested

- On GitHub's runners for macOS, Linux (x64 and arm64) and Windows: the package builds, the test game runs, and `proof.ts pixels` finds no different pixel. Linux and Windows have only software GPUs there.
- For iOS, the iOS Simulator and Android: the static library builds, and a small program links with it. Nothing has run.
- Not tested: a visible window, a lost device, and Linux and Windows with a real GPU.
