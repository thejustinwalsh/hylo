# Hylo

Hylo is an experimental TypeScript and JavaScript compiler and runtime toolkit. Use the [README](README.md) for the product, supported use cases and installation, and [Architecture](docs/architecture.md) for the compiler flow.

## Repository map

| Folder | Responsibility |
| --- | --- |
| [packages/core](packages/core/AGENTS.md) | Compiler input, analysis, optimization passes, JavaScript emission and executable IR. |
| [packages/oracle-strada](packages/oracle-strada/AGENTS.md) | TypeScript program and checker adapter used by the core. |
| [packages/plugin-vite](packages/plugin-vite/AGENTS.md), [packages/plugin-bun](packages/plugin-bun/AGENTS.md) | Build-system adapters. They use the core's default JavaScript pass pipeline and return transformed modules. |
| [packages/cli](packages/cli/AGENTS.md) | Builds native executables and compares native results with Node. |
| [packages/bundler](packages/bundler/AGENTS.md) | Builds a WebGPU web game into a native app, and records its shaders. |
| [native](native/AGENTS.md) | LLVM backend, Zig runtime, and ahead-of-time shader compiler. |
| [native/gpu](native/gpu/AGENTS.md) | Standalone Rust GPU host handles, completions, direct Metal experiments and generated ABI. |
| [packages/ubrowser](packages/ubrowser/AGENTS.md) | Browser-style animation, input and canvas APIs for host runtimes. |
| [packages/test262](packages/test262/AGENTS.md) | Inventory and analysis of test paths and existing results. |
| [examples](examples) | Runnable examples using the compiler, plugins, three.js and μBrowser. |
| [benchmarks](benchmarks/AGENTS.md) | Reference workloads, parity checks and measured results. |
| [scripts/research](scripts/research) | Runs public compiler experiments and generates the static documentation in `docs/`. |
| [scripts](scripts) | Toolchain setup, native and shader builds, package creation and verification. |
| [tools/quality](tools/quality/AGENTS.md) | Mutation, code health and browser test support. |

Read the nearest AGENTS.md before changing a package or tool.

## Work and verify

Use Bun 1.3.14, Node 26.9.0 and `bun run bootstrap` to install workspace dependencies. Use Node as the JavaScript reference. Preserve observable program behavior, source maps, decision records and generic fallbacks. Keep failures and excluded cases visible. See [Contributing](CONTRIBUTING.md) for the full matrix.

- Changes to the compiler, plugins or shared code: run `bun run verify`.
- Bundler changes: also run `bun run test:plugins` and `bun run test:three`.
- Public package changes: run `bun run package:optimizer` and `bun run test:optimizer-package`. The latter installs the tarball into an independent project and tests both adapters.
- Public website changes: edit the generator in `scripts/research/` or styles in `docs/`, then run `bun run docs:build` and `bun run docs:check`. Verify page links and controls.
- For native or shader changes, follow the corresponding folder's toolchain and focused test commands.
- Canvas and DOM composition experiments: run `bun run test:dom-composition` on a wgpu compute-capable adapter.
- GPU ownership and generated ABI changes: run `bun run test:gpu-foundation`. On a macOS arm64 display session, `bun run verify:webgpu:metal` installs optional pinned tools and exercises the native window proofs. Run `bun run verify:webgpu:executable` to compare the standalone Bun AOT and JIT Three.js executables. Run `bun run verify:webgpu:audio` for the optional Rust WebAudio integration. Run `bun run verify:webgpu:shaders` after changing the precompiled Metal shaders.

Keep private data and downloaded binaries out of Git. Cite Justin Walsh's [Hylo](https://github.com/thejustinwalsh/hylo) beside code or claims derived from this work, using the exact source revision. Preserve license notices. Reproduce bugs on the current release branch and open an upstream PR with a regression test or issue for an unresolved defect.
