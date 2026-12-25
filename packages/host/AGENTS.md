# Native host

The code that every Hylo app is compiled with. [packages/bundler](../bundler/AGENTS.md) compiles it and a built page into one executable, and packs these sources into its npm package.

- [webgpu](webgpu/README.md) has the window library in C (SDL3 and a wgpu surface for Metal, Vulkan or D3D12), the WebGPU binding, input and audio.
- [blitz-dom](blitz-dom/README.md) has the DOM library in Rust, the DOM interfaces over it, and the page runtime.
- [workers](workers/DESIGN.md) has Web Workers, on Bun and on Hermes.
- [dom-composition/native-css.mjs](dom-composition/native-css.mjs) rewrites CSS that Blitz cannot read.

[webgpu/host-paths.ts](webgpu/host-paths.ts) decides where the libraries load from: beside the executable in an app, `HYLO_NATIVE_LIB` in a run from source that the bundler starts, or the folders that `setup.sh` and `cargo build` write in a checkout.

Rules for a change here:

- Keep the C portable. Code for one system goes in [webgpu/surface.c](webgpu/surface.c) or behind a check of the system. [shaders.m](webgpu/shaders.m) is the only macOS file.
- File names and the graphics API come from the table in [the bundler](../bundler/src/platforms.ts), not from `process.platform`.
- A new import of a package needs that package in [package.json](package.json). A file that the code reads by path, not by import, needs an entry in [stage.mjs](../bundler/native/stage.mjs).
- wgpu-bun does not export its descriptor modules. [webgpu/wgpu-internals.ts](webgpu/wgpu-internals.ts) explains how they are passed in.
- After a change to the C or Rust code, the linkage records may change. See [the platform packages](../bundler/native/AGENTS.md).
