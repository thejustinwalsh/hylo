# μBrowser SDL3 WebGPU host

This optional host runs ordinary three.js r184 WebGPURenderer code inside a native SDL3 window using the Metal backend. The application uses μBrowser's existing browser-style animation and input contract. SDL owns the window and its drawable. WebGPU owns the device, queue and surface.

## Native window verification

The checked cube experiment requests its own surface-compatible adapter and device through `navigator.gpu`. It renders into the actual swapchain and captures pixels before presenting the frame. The observed Apple M4 result includes 360 presented frames, a resize from 640 × 480 to 800 × 600 backing pixels, a skipped hidden frame and resumed presentation. Every recorded center pixel was RGBA [255, 32, 32, 255] and every corner pixel was [16, 32, 48, 255]. All Three.js context requests were for WebGPU. The acquired surface texture and its views were retired after each final submission.

The React Three Fiber experiment mounts an ordinary React mesh component via the public createRoot API. It runs 60 useFrame callbacks and presents 60 native WebGPU frames with the same checked red and blue pixels. The host selects R3F’s shipped ESM distribution so Three.js and the renderer share one Color class; the CommonJS entry duplicates the class and misapplies literal color props. The scene uses flat tone mapping to match the plain Three.js reference.

A third experiment calls the separate Rust/wgpu bridge through Bun FFI, driving SDL3 directly. It clears and reads a real surface pixel, configures a new size, suspends and resumes the drawable, destroys and recreates a context, then rejects the stale context handle. The observed clear pixel is RGBA [51, 153, 204, 255]. It then writes a 32-byte GPU buffer, copies bytes 8–23 through the native queue and polls the asynchronous map ticket to retrieve the exact 16 bytes. Cross-context buffer ownership, invalid usage/alignment, short output, duplicate map, pending context destruction, cancellation and stale handles are checked. Both live buffer and pending-ticket counts return to zero. This exercises native GPU ownership without the intermediate wgpu-native JavaScript binding.

## Run the experiments

Requirements: macOS arm64 with an actual Metal display session, Xcode Command Line Tools, Rust/Cargo, Node and the repository's Bun 1.3.14. Install SDL3 and pkg-config separately (for example, `brew install sdl3 pkg-config`). The optional setup installs the exact isolated Bun 1.5.0 and wgpu-bun 29.1.0 packages from the checked npm lockfile. The repository's existing Bun stays pinned.

From the repository root:

```sh
bun run bootstrap
bun run verify:webgpu:metal
```

All three proofs open a visible window and exit after a bounded sequence. This includes the 360-frame Three.js run, the 60-frame React Three Fiber run and the Rust bridge smoke test. A missing display or unavailable surface causes a clear failure or a bounded skip and recovery. The script builds optional local binaries and writes screenshots and JSON observations under `.reports/`. To run only the Three.js prototype, use `examples/ubrowser/webgpu/run.sh --frames=360` after setup. For the React Three Fiber scene, use `examples/ubrowser/webgpu/run.sh --r3f`. For the direct Rust experiment, use `examples/ubrowser/webgpu/run-rust-clear.sh`.

The [recorded Metal evidence](reference-metal.json) contains the actual results including frame, pixel, resource and buffer-transfer checks.

## Implementation boundaries

- [window.c](window.c) bridges the experimental JavaScript binding to a real SDL/Metal surface on its existing instance. [native-window.ts](native-window.ts) is the small Bun FFI boundary.
- [surface-context.ts](surface-context.ts) implements configuration, frame acquisition, presentation, and retirement of the borrowed surface texture and its views. [host.ts](host.ts) installs the compatible GPU, live canvas dimensions and host event pump. [cube.ts](cube.ts) runs the actual Three.js renderer and tests the output.
- [fiber.tsx](fiber.tsx) mounts a React Three Fiber scene and drives its useFrame callbacks. The package’s Three.js Clock deprecation warning is expected at this revision.
- [rust-clear.ts](rust-clear.ts) uses the standalone [Rust GPU crate](../../../native/gpu/README.md). Its limited direct Metal API checks context identity, manages a surface and device, clears, copies a pixel, presents, resizes and destroys.
- [package-lock.json](package-lock.json) pins the optional prototype packages and their integrity hashes. The [third-party notices](../../../THIRD_PARTY.md) identify dependency terms.

The wgpu-bun experiment remains a comparison and feasibility harness. Its surface-resource counts cover resources owned by this canvas context; other transient GPU resource lifetimes in the binding need further work. The visible host currently supplies polled mouse state and resize/close events. The direct Rust bridge has the first WebIDL-derived buffer descriptor, buffer transfer and polled copy-out readback. Remaining resource descriptors, browser mapped-range semantics, encoder recording, general queue submission and complete JavaScript resource wrappers will enable the unchanged Three.js application to use that backend. Subsequent renderer integration can validate images, input, audio, the same R3F tree on the direct Rust bridge, Linux/Vulkan and Windows/D3D12 with their own device proofs.

## Compile the Three.js app into a native executable

Bun 1.5.0 can compile the Three.js application and its JavaScript dependencies to machine code ahead of time. From the repository root:

```sh
bash examples/ubrowser/webgpu/setup.sh
bash examples/ubrowser/webgpu/build-executable.sh aot
examples/ubrowser/webgpu/.reports/standalone-aot/hylo-three --frames=360
```

The executable and the four adjacent `lib/` dynamic libraries form the local macOS arm64 application. The build copies SDL3, wgpu-native, its ABI shim and the Hylo window bridge into this directory and links the bridge using relative library paths. No Bun installation or project source is needed to launch it. Keep the adjacent libraries with the executable. Screenshots and result JSON are written to `.reports/` in the launcher's working directory.

`bun run verify:webgpu:executable` builds the same source using Bun's `--aot` and `--no-aot` modes and copies each result to a temporary directory outside the checkout. Both modes presented 360 Metal frames, matched the reference pixels through resize and hide/show, and retired all 360 surface textures and 362 texture views. See the [actual executable results](reference-executable.json). The AOT build uses Bun's experimental machine-code compiler. No performance comparison was run. The bundle uses the prototype's wgpu-bun bridge and is a local experiment.

The optional [WebAudio provider and animated scene](audio/README.md) add native audio and the standard Three.js `AudioListener` and `PositionalAudio` graph to the same SDL3 host.
