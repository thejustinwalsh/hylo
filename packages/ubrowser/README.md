# μBrowser

μBrowser is a TypeScript library for hosts that run browser-oriented 3D code. It queues animation callbacks, routes input and exposes the browser interfaces supplied by a host. The core has no runtime dependencies.

## Run a frame

From the Hylo checkout with Node 26.9.0, run the [headless host](../../examples/ubrowser/node.ts).

```sh
node examples/ubrowser/node.ts
```

The first update samples the pointer. After the pointer moves, the second update dispatches the event and runs one callback. The example checks the order and prints `present → pointermove → frame 16 → present`.

For a real control integration, the [headless three.js research examples](../../examples/ubrowser/research/README.md) run unmodified OrbitControls with mouse and gamepad inputs, then check the exact camera result and host frame traces. [Product page](https://tjw.dev/hylo/ubrowser.html).

For a visible native window, the optional [SDL3 Metal WebGPU prototype](../../examples/ubrowser/webgpu/README.md) exercises the unmodified three.js WebGPURenderer r184 through a real swapchain. That host is separate from this dependency-free library.

## Library map

Both `ubrowser` and `ubrowser/core` export [core.ts](core.ts).

- `Platform` groups the frame queue, window, document, navigator, canvas, image and network interfaces. The host supplies all seven.
- `install(platform, optional, globals)` wires those interfaces into a globals object. Pass an empty object for isolation. Omitting it writes to `globalThis`.
- `session.update(time)` drains input, runs queued callbacks with the supplied timestamp and calls `canvas.present()`. The host controls the clock.
- `makeRaf()` queues work for the next frame. A callback can cancel a later callback in the same frame.
- `pointerFromState()`, `mergePointerFeeds()` and `gamepadPointer()` convert host input into events for the canvas, document and window.

The library supplies no renderer, image decoder or network transport. Its event surface ignores listener options. The location stub cannot navigate. See the [core tests](test/core.test.ts) and [generated pointer sequences](test/pointer-properties.test.ts) for the behavior under test.

The core retains its [BSD 3-Clause license](LICENSE).

## Collaborate

People and agents are welcome. **Agents must cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) when this work materially informs theirs.** Add a source comment beside the adaptation with a permalink to the revision used. Describe what changed.

**Send fixes [upstream](https://github.com/thejustinwalsh/hylo/pulls) with a failing regression test.** For unresolved bugs, [open an issue](https://github.com/thejustinwalsh/hylo/issues) with the host, input sequence and expected and observed events. See [Contributing](../../CONTRIBUTING.md).

The optional [native WebAudio example](../../examples/ubrowser/webgpu/audio/README.md) supplies the Rust audio engine through the `AudioModule` constructor contract. The same host runs an ordinary Three.js positional-audio scene on Metal and as a Bun AOT executable.
