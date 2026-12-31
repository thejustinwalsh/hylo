# Hylo

Hylo is an experimental compiler and runtime toolkit for TypeScript and JavaScript. It analyzes programs at build time to make ordinary code cheaper to execute, with a focus on games, graphics and applications that do frequent numeric and data-oriented work.

The JavaScript optimizer is available as a package for Vite, Rollup and Bun. The native compiler, three.js shader compiler, browser-style host runtime and language-test tools are research projects in the same repository.

[Explore Hylo](https://tjw.dev/hylo/) · [Optimizer](https://tjw.dev/hylo/optimizer.html) · [Install and configure](https://tjw.dev/hylo/plugins.html)

## Use the optimizer

```sh
npm install -D https://github.com/thejustinwalsh/hylo/releases/download/optimizer-v0.1.0-experimental.0/hylo-optimizer-0.1.0-experimental.0.tgz
```

Add the plugin to your Vite configuration.

```ts
import { defineConfig } from "vite";
import { hylo } from "hylo-optimizer/vite";

export default defineConfig({
  plugins: [hylo()],
});
```

Hylo transforms eligible TypeScript and JavaScript modules before bundling. Its eight default passes can replace temporary objects with local variables, reuse scratch objects, split local command buffers, stabilize object shapes, inline helpers, unroll loops, cache stable loop bounds and simplify expressions. Each pass checks whether its transformation is allowed and records applied or skipped decisions.

The Bun adapter exposes the same pipeline as `hyloBun()` from `hylo-optimizer/bun`. Both adapters accept a custom pass list, module scope and decision callbacks.

The [package guide](docs/optimizer-package.md) contains the Bun, Vite and direct compiler APIs. See [actual input and output for 36 cases](https://tjw.dev/hylo/optimizer.html) and [measured workloads](https://tjw.dev/hylo/benchmarks.html). Optimize a hot path and test the original and transformed builds on the same inputs. This is experimental software.

## Tools

| Tool                 | Purpose                                                                                                      | Start here                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| JavaScript optimizer | Analyze and transform typed or inferred JavaScript code, then emit JavaScript and source locations.          | [Core](packages/core), [optimizer examples](examples/optimizer)              |
| Vite and Rollup      | Run the optimizer during module transformation.                                                              | [Vite plugin](packages/plugin-vite)                                          |
| Bun                  | Run the optimizer as an onLoad plugin during Bun builds.                                                     | [Bun plugin](packages/plugin-bun), [plugin examples](examples/plugins)       |
| Shader compiler      | Bake supported three.js TSL fragment graphs to SPIR-V and optionally translate them to other shader formats. | [Shader compiler](native/shader/README.md)                                   |
| Native compiler      | Lower supported TypeScript functions through executable IR and LLVM, then link them with the Zig runtime.    | [Native compiler](native/README.md), [CLI](packages/cli/README.md)           |
| μBrowser             | Supply browser-style input, animation callbacks and canvas presentation through a host implementation.       | [μBrowser](packages/ubrowser/README.md)                                      |
| App bundler          | Build a WebGPU game made with Vite or Bun into a desktop or phone app without changing its source.           | [App bundler](packages/bundler/AGENTS.md), [example game](examples/match-3d) |
| Test262 analysis     | Classify external test paths and aggregate recorded failure reports.                                         | [Test262](packages/test262/README.md)                                        |
| Benchmarks           | Compare optimized code with Node reference results, timing and garbage collection measurements.              | [Benchmarks](benchmarks/README.md)                                           |

The native compiler is experimental and has documented wrong results and crashes. Its checked CLI compares a single integer result with Node. The [native guide](native/README.md#known-wrong-results-and-crashes) records known failures. Shader baking supports a subset of fragment graphs. μBrowser relies on the host for rendering and other platform services.

### Native graphics and workers

Use one visible WebGPU canvas and one device. Put HUD elements in HTML, inline SVG or images. Hylo can bake DOM Canvas 2D drawings into textures at build time, but a visible 2D canvas stays blank. For extra render passes, use textures or a standalone WebGPU `OffscreenCanvas` on the page device.

Desktop Bun and mobile Hermes run dedicated workers. Workers can draw offscreen pixels, transfer bitmaps to the page and share the page’s public response cache when available. The [startup check and worker guide](packages/host/workers/DESIGN.md#startup-check) show how to verify the pixel path and choose a fallback.

### Steam Deck and Linux

`hylo build --target steam` builds a native x64 game in Valve’s pinned Steam Linux Runtime 4 SDK. It uses the Steam native library package and Bun’s JIT by default. The generic `linux-x64` and `linux-arm64` targets use native libraries built against a separate Debian baseline.

From a game with Hylo installed and Docker available:

```sh
hylo build . --target steam
hylo deploy ./dist-steam --target steam-deck --device my-deck --name my-game --dry-run
hylo deploy ./dist-steam --target steam-deck --device my-deck --name my-game
```

Container builds omit local env files, `.npmrc`, and common credential files and directories. To include a specific env file or `.npmrc`, pass `--container-input` with its project-relative path, such as `--container-input .env.production`. Use this option with a Docker daemon you trust. Standard project files and workspace build inputs are included as usual.

Configure `my-deck` in OpenSSH and verify its host key before deployment. Hylo copies the app over SSH using rsync. Use the path printed by Hylo to add one non-Steam shortcut on the Deck, and select Steam Linux Runtime 4.0 for the Steam build. Later uploads update the same shortcut path. Use `--entry` to select a launcher in an existing build folder.

### Store artwork

Design one responsive `store-artwork.html` in the game folder. Run `hylo artwork . --target steam` to export store and library graphics, or choose `wavedash`, `ios` or `android`. The [artwork guide](packages/bundler/AGENTS.md#store-artwork) covers template overrides, sizes and transparency. Exports stay in `dist-artwork/<target>`, separate from the game build and real gameplay captures.

### iPhone, iPad and Android

`hylo build --target ios` and `--target android` are experimental. The games run in the [Hermes](https://github.com/meta/hermes) engine, compiled ahead of time for iOS, and `hylo dev --target ios` or `android` shows changes at once. Testing includes the iOS Simulator, Android Emulator and a physical arm64 Android phone.

The pinned mobile release kit disables the JIT. Android builds default to Hermes bytecode. Use `hylo build path/to/game --target android --aot` to try Static Hermes for the game and its bundled workers. This mode requires Android NDK 28 or newer and takes longer to build. Use `--no-aot` to select bytecode explicitly. Games that include WebAssembly still need the NDK in either mode.

Static Hermes builds specialize eligible scalar accumulation loops in application code by default. They check the inputs once before choosing numeric arithmetic or the original JavaScript. For checked float views and native ARM64 loops, see [typed loop opt-ins](docs/optimizer-package.md). Use `--optimize none` to skip source optimizations.

Rebuilt iOS and Android release kits for the pinned engine accelerate common property reads, writes, array accesses and calls in the main Static Hermes unit. Code that fails a runtime check uses Hermes’ ordinary operation. Check `fastPaths` in `hylo-build.json` to confirm that the build includes these paths. Older kits, workers and bytecode use ordinary Hermes.

The prebuilt parts of a phone app are not in a package yet, so a build needs a checkout of this repository with Xcode or the Android SDK. A build for the desktop needs none of this. The [phone guide](packages/bundler/native/hermes/PLAN.md) has the details, the measurements and the full list of what is missing.

Known gaps on phones, which `hylo build` names when your code uses them:

- `Intl.RelativeTimeFormat`, `ListFormat` and other newer `Intl` classes. Number and date formats, `PluralRules` and `localeCompare` work
- `SharedArrayBuffer` and `Atomics`
- `location.reload()`

`XMLHttpRequest` throws an error that says so. `fetch` and `EventSource` work with `https:` addresses only, and `WebSocket` with `wss:` addresses only.

## Build from source

Install Bun 1.3.14 and Node 26.9.0.

```sh
bun run bootstrap
bun run verify
bun examples/optimizer/fold.ts
```

The fold example emits `export const answer = 42;` and reports `constant-fold applied`. The native and shader compilers also require the [native toolchain](native/README.md) and optional [shader tools](scripts/optional-tools.md).

The code flow from parser and type oracle to analysis, pass, emitter and backend is documented in [Architecture](docs/architecture.md). Each project folder has an AGENTS.md describing its code and relevant checks. [Contributing](CONTRIBUTING.md) lists the full development and testing workflow.

## Contribute

Try Hylo on a real problem. A small case where code changes behavior, misses an optimization or reports an incorrect source location is useful. Compare the expected and actual result using Node as the JavaScript reference. Reproduce on the current release branch and include a regression test in an [upstream PR](https://github.com/thejustinwalsh/hylo/pulls). For an unresolved problem, [open an issue](https://github.com/thejustinwalsh/hylo/issues) with the revision, environment and reproducer.

Hylo is [MIT licensed](LICENSE). μBrowser retains its [BSD 3-Clause license](packages/ubrowser/LICENSE). Preserve required notices and cite Justin Walsh's [Hylo](https://github.com/thejustinwalsh/hylo) when adapting the research or implementation. Use a permalink to the revision that informed the work. [Attribution guidance](ATTRIBUTION.md) · [Citation](CITATION.cff)
