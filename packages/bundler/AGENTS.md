# Native bundler

`bun run hylo build <folder>` builds a Vite game with its own Vite and config, then compiles the page and the native host into a macOS arm64 app folder. The game's files must not change.

[src/build.ts](src/build.ts) runs the steps. [src/window-access.ts](src/window-access.ts) resolves `window.x` to `globalThis.x` so that Bun can trim the runtime. [src/compile.ts](src/compile.ts) runs in the pinned Bun. The host lives in [examples/ubrowser/blitz-dom](../../examples/ubrowser/blitz-dom/README.md). Follow its setup steps first.

Run `bunx vitest run packages/bundler` for the unit tests. For a full check build a game with `--play script.ts`, copy the output to another folder and run it there with `--hylo-offscreen`. A page or library error gives a non-zero exit code.

Not built yet: a dev server, the Hylo optimizer passes, workers and WebGL.
