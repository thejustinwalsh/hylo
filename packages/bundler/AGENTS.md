# Native bundler

`bun run hylo build <folder>` builds a Vite game with its own Vite and config, then compiles the page and the native host into a macOS arm64 app folder. The game's files must not change.

[src/build.ts](src/build.ts) runs the steps. [src/window-access.ts](src/window-access.ts) resolves `window.x` to `globalThis.x` so that Bun can trim the runtime. [src/compile.ts](src/compile.ts) runs in the pinned Bun. The host lives in [examples/ubrowser/blitz-dom](../../examples/ubrowser/blitz-dom/README.md). Follow its setup steps first.

## Runtime size

`compile.ts` removes the parts of Bun that a web page has no name for. A call to a removed part throws `ERR_FEATURE_REMOVED`. Bun removes other unused APIs only when it can see every use, so never store the global object, pass it to a function, define an accessor on it or read it by a run-time name. Run `hylo build --explain trim` to see what is kept and why.

## Shaders

With an empty Metal cache, the first use of each pipeline stalls a frame while Metal compiles it. In Match-3D that is 1.5 s in the first frame and 0.6 s when the game starts. Almost all of it is the compile of the shader source, not of the pipeline.

One run cannot reach every shader, so record the game first and build from the recordings:

- `hylo record <folder>` opens the game to play. Each session adds one file to `hylo-shaders/` in the game's folder with the pipelines that no earlier file has. Commit that folder.
- `hylo record <folder> --scripts` runs every script in `hylo-shaders/` off screen instead, for CI. `--play script.ts` runs one from another folder. A script gets the [ScriptApi](src/script.ts) and names its parts with `step`, and the command prints how many pipelines each step added. [scenes.ts](../../examples/match-3d/hylo-shaders/scenes.ts) sets up each scene of Match-3D directly instead of playing until it happens.
- `--check` writes nothing and fails if a session uses a pipeline that is not recorded. `--replace` drops the earlier files, for example after a three.js update.

A recording is JSON with WGSL and complete WebGPU pipeline descriptors under SHA-256 keys ([src/recordings.ts](src/recordings.ts)). It names no GPU, system or Metal output, so sessions from different machines merge. A pipeline whose layout came from `getBindGroupLayout` cannot be recorded and is counted as `skipped`.

`hylo build` runs the app once, off screen, for `--shader-seconds` (4 by default, 0 to skip) or as long as the `--play` script, and then creates every recorded pipeline. [shaders.m](../../examples/ubrowser/webgpu/shaders.m) keeps each Metal shader source that wgpu compiles and adds each pipeline to a Metal binary archive. [src/shaders.ts](src/shaders.ts) packs them into the app's `shaders` folder with a manifest of SHA-256 hashes.

The app compiles the packed sources on other threads as it starts, and takes pipelines from the archive. A shader that the recording did not reach compiles as before. So does one whose file is missing or changed. The archive only works on the GPU and system build that made it. On any other Mac the app still compiles the packed sources early, and Metal builds the pipelines from them. The report of a run has the counts under `shaders`. Pass `--hylo-no-shaders` to run without them and `--hylo-trace` to see what each slow frame spent its time on.

`--metallib` also compiles the sources with Xcode's Metal toolchain, so that the app compiles nothing. Without the toolchain the build says so and packs the sources. This path has not run on a machine with the toolchain yet.

The build prints which compiler made each shader. Today all of them come from the naga inside wgpu-native. The [Hylo shader compiler](../../native/shader/README.md) cannot compile a shader of a whole three.js material yet.

## Tests

Run `bunx vitest run packages/bundler` for the unit tests. `bun run test:bundler` also builds [Match-3D](../../examples/match-3d/README.md), checks the executable's size, moves the app to another folder and plays it there. The play must compile no pipeline, although the build saw only the menu and the recordings. It also checks that the moved app uses its packed shaders and rejects a damaged archive. It needs the host's setup steps and `npm --prefix examples/match-3d ci`. `bun run verify:webgpu:shaders` compares the pixels of precompiled and normally compiled shaders and damages each kind of file. For another game pass `--play script.ts` and run the output with `--hylo-offscreen`. A page or library error gives a non-zero exit code.

Not built yet: a dev server, the Hylo optimizer passes, workers and WebGL.
