# μBrowser

This TypeScript library supplies a browser-like frame queue and input dispatch for hosts running 3D applications. [core.ts](core.ts) defines the platform contract, `install`, `makeRaf` and pointer helpers. The host supplies the canvas, services and clock.

Keep host-specific code in [examples](../../examples/ubrowser). Call `session.update(time)` to dispatch input, run queued callbacks and present the canvas in that order. Use an isolated globals object in tests. Listener options are ignored and the location stub cannot navigate.

From the repository root, run `bun run test:ubrowser` for the typecheck, tests and headless example. Run `node examples/ubrowser/node.ts` to check the frame trace alone.

When using this work as a reference, cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision.

Open an upstream PR with a regression test for fixes. Report unresolved bugs in an issue.
