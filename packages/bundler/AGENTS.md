# Native bundler

`bun run hylo build <folder>` builds a Vite game with its own Vite and config, then compiles the page and the native host into a macOS arm64 app folder. The game's files must not change.

[src/build.ts](src/build.ts) runs the steps. [src/window-access.ts](src/window-access.ts) resolves `window.x` to `globalThis.x` so that Bun can trim the runtime. [src/compile.ts](src/compile.ts) runs in the pinned Bun. The host lives in [examples/ubrowser/blitz-dom](../../examples/ubrowser/blitz-dom/README.md). Follow its setup steps first.

## Runtime size

`compile.ts` removes the parts of Bun that a web page has no name for. A call to a removed part throws `ERR_FEATURE_REMOVED`. Bun removes other unused APIs only when it can see every use, so never store the global object, pass it to a function, define an accessor on it or read it by a run-time name. Run `hylo build --explain trim` to see what is kept and why.

## Tests

Run `bunx vitest run packages/bundler` for the unit tests. `bun run test:bundler` also builds [Match-3D](../../examples/match-3d/README.md), checks the executable's size, moves the app to another folder and plays it there. It needs the host's setup steps and `npm --prefix examples/match-3d ci`. For another game pass `--play script.ts` and run the output with `--hylo-offscreen`. A page or library error gives a non-zero exit code.

Not built yet: a dev server, the Hylo optimizer passes, workers and WebGL.
