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
