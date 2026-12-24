# External inputs

The root Bun lockfile records development dependencies. The TypeScript adapter uses TypeScript 5.9.3 and follows the TypeScriptToLua convention of isolating compiler internals. Tests use Vitest, fast-check and Node. Stryker mutates selected source regions during a separate test run.

Fallow and Bombadil use their own lockfile under `tools/quality`. The repository contains source and lockfiles. Local installs may download platform-specific executables. Dependencies retain their own licenses.

## Shader toolchain

The shader compiler follows the three.js r184 TSL implementation. The transfer functions in `native/shader/emit/lower-colorspace.ts` follow ColorSpaceFunctions and `lower-rotate.ts` follows RotateNode. The coverage table enumerates TSL exports. See [optional tools and notices](scripts/optional-tools.md) for LLVM, MLIR and shader translation tools.

## three.js

The headless particle example and math checks use [three.js r184](https://github.com/mrdoob/three.js/tree/r184). The [optional Hermes build](scripts/build-hermes.sh) checks out a pinned revision and keeps the upstream license with the local tools.

```text
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

```

## Native compiler

The [Cargo lockfile](native/Cargo.lock) pins registry dependencies. Inkwell and its macros are Apache-2.0, llvm-sys is MIT, and unicode-ident carries Unicode-3.0 alongside MIT or Apache-2.0. The graph files contain module metadata. The synthetic WebGL and host fixtures check schema behavior. They contain no external implementation.

## μBrowser

Justin Walsh’s portable [μBrowser library](packages/ubrowser/README.md) retains its [BSD 3-Clause notice](packages/ubrowser/LICENSE). The headless host in `examples/ubrowser` is a separate example.

## Perry benchmarks

The [ten synthetic kernels](benchmarks/README.md) are TypeScript ports of the [Perry suite](https://github.com/PerryTS/perry/tree/1d46ef63d309158576d7b16e6a0bec3da0e54bff/benchmarks/suite). Their [MIT license](benchmarks/synthetic/LICENSE) accompanies them.


## Match-3D example

The [Match-3D example](examples/match-3d/README.md) is a modified copy of [Match-3D.js](https://github.com/fecolinhares/match-3djs/tree/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b) by Feco Linhares. Its [MIT license](examples/match-3d/LICENSE) and [list of changes](examples/match-3d/ATTRIBUTION.md) accompany it.

## Optional SDL3 WebGPU host experiments

The [Metal host experiments](examples/ubrowser/webgpu/README.md) use an isolated Bun 1.5.0 executable, three.js r184, a system SDL3 library (zlib license), React 19.3.1 and [React Three Fiber 9.8.2](https://github.com/pmndrs/react-three-fiber) (MIT), and the pinned [wgpu-bun 29.1.0](https://github.com/argon-chat/wgpu) package (MIT). The wgpu-bun platform package includes unmodified wgpu-native v29.0.1.1 (MIT or Apache-2.0) with its license notice and ABI shim. The separate direct Rust Metal bridge uses [wgpu 30.0.2](https://crates.io/crates/wgpu/30.0.2) (MIT or Apache-2.0), pinned by its own Cargo lockfile. Optional setup downloads the dependencies into ignored local installation directories. No SDL or GPU binary is vendored in the source tree. The [WebIDL generator](native/gpu/webidl/AGENTS.md) uses the public [W3C Webref](https://github.com/w3c/webref) IDL package 3.88.1 (MIT) and [WebIDL2](https://github.com/w3c/webidl2.js) 24.5.0 (W3C license). The generated file identifies the exact source digest. Retain each upstream notice when distributing the dependencies.

The optional [native WebAudio provider](examples/ubrowser/webgpu/audio/README.md) uses the pinned `node-web-audio-api` 2.3.0 package (BSD-3-Clause), based on [web-audio-api-rs](https://github.com/orottier/web-audio-api-rs) (MIT). Its prebuilt Node-API libraries are downloaded with their npm integrity lock, outside Git. The upstream Rust engine identifies HRTF impulse-response data from the LISTEN database. A binary distribution requires reviewing the exact transitive licenses and data terms, including that data.

The optional [DOM composition proof](examples/ubrowser/dom-composition/README.md) pins [Blitz](https://github.com/DioxusLabs/blitz), [AnyRender](https://github.com/DioxusLabs/anyrender) and [Vello](https://github.com/linebender/vello) through its Cargo lockfile and pins the HTML and CSS parsers and Vite/Chromium test driver through its npm lockfile. The demo uses the installed browser through Playwright and stores no browser binary or screenshot in the source tree.
