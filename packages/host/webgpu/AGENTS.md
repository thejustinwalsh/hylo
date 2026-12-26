# μBrowser SDL3 WebGPU prototype

This optional example uses an isolated Bun and wgpu-bun to verify native Metal presentation with the public μBrowser core. It keeps SDL, GPU and JavaScript object lifetimes explicit. The native shim handles only the surface and window; the production Rust WebGPU bridge is separate.

Run setup.sh, then run.sh from this directory to build and exercise the checked three.js scene. Test on the main thread with a visible window. Keep third-party libraries, built binaries and captured pixels in ignored output directories. Use bounded frame, acquisition and callback waits. Close the surface before destroying the SDL Metal view. Run `./verify-executable.sh` to check both standalone compilation modes after path or build changes.

[shaders.m](shaders.m) is part of the window library. It replaces three Metal device methods to record and reuse compiled shaders, because wgpu-native 29 has no pipeline cache on Metal and no shader passthrough in its C API. Every miss must call the original method with the original arguments. Run `./run.sh --shader-cache` after changing it.

When the shaders folder has a `hylo.json`, shaders.m compiles the listed sources in place of naga's for the same key. They come from the [Hylo shader compiler](../../../native/shader/README.md), which writes only libraries that drew the same pixels as naga's. A source that fails its hash, does not compile or lacks its entry point is rejected, and naga's source compiles instead. A recording also lists which libraries each pipeline compiled.

[release-objects.ts](release-objects.ts) gives WebGPU objects the lifetime that browsers give them. wgpu-bun frees one only when something calls its `release()`. Code that makes such an object from a native handle itself must pass it to `releaseWhenUnused`, unless it releases the object on its own, as surface-context.ts does. After a change, run `bun ../blitz-dom/suite.ts <libraries> gpu`, which reads the counts of wgpu-native.

[frame-times.ts](frame-times.ts) measures the GPU with standard WebGPU, in the host and in Chrome, so it must not import anything of the host. After a change, run `bun ../blitz-dom/suite.ts <libraries> times`.

[audio-device.c](audio-device.c) is also part of the window library. It connects to the audio server and loads the first output unit on a background thread while the app loads. See the [audio notes](audio/AGENTS.md).

When adapting this work, cite Justin Walsh's [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes.
