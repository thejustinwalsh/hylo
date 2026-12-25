# Web Workers in native apps

A game that starts a `Worker` in a browser does the same in a Hylo app. Its source and its web build do not change. The build takes over the workers and gives each engine what it needs. The Vite plugin, the Bun plugin and `hylo build` share all of this.

|                                      | Desktop (Bun)          | Hermes                                                  |
| ------------------------------------ | ---------------------- | ------------------------------------------------------- |
| A worker is                          | Bun's `Worker`         | A thread with a Hermes runtime ([workers.cpp](hermes/workers.cpp)) |
| Its script becomes                   | An AOT entry point     | A static unit, or bytecode                              |
| Transfer without a copy              | Yes                    | Yes                                                     |
| SharedArrayBuffer and Atomics        | Yes                    | No, `typeof SharedArrayBuffer` is `"undefined"`         |
| Worker from text the build knows     | Compiled               | Compiled                                                |
| Worker from text it does not know    | Bun's interpreter, 9 MB more | Refused: a build warning and an `error` event     |
| State                                | In `hylo build`        | Runs on macOS in tests. Not in an app build, and not on a phone yet |

## The choice

- **Bun's own Worker, on desktop.** It works in an AOT build when each worker is an entry point. It starts fast and moves buffers without a copy. Hylo adds only what a browser does differently.
- **One Hermes runtime for each thread.** Hermes' runtimes share nothing, so this is the only way to run JavaScript in parallel. Hermes has an [experimental Worker extension](https://github.com/facebook/hermes/tree/static_h/API/hermes/extensions). It has no ports, no timers, no web APIs and no static units, so Hylo has its own thread layer. It uses the same two parts of the engine: `ISerialization` for the clone and `asyncTriggerTimeout` to stop bytecode.
- **Not used: a Worker that runs in the page's thread.** It would hide the problem that a worker is for.

## One list, two targets

1. [workers.ts](../../bundler/src/workers.ts) reads the scripts of the built page and returns one list. Each entry has the file, `classic` or `module`, and how the page starts it: by an address, or by a text that the build worked out. It also names the scripts whose worker it could not work out.
2. [worker-stage.ts](../../bundler/src/worker-stage.ts) writes a module for each entry and a table that finds it for an address. Only its last line differs between the engines.
3. The target compiles the modules: Bun as entry points of the executable, Hermes with `shermes` (static) or `hermesc` (bytecode).

[worker.ts](worker.ts) and [scope.ts](scope.ts) are the browser's behavior, for both engines: addresses, `name`, `self`, error events, `importScripts`, `close`. They get the engine from `platform.ts`. [Bun's](platform.ts) and [Hermes'](hermes/platform.ts) have the same exports.

| How a page starts a worker                                     | What the build does                                |
| -------------------------------------------------------------- | -------------------------------------------------- |
| `new Worker(new URL("./a.js", import.meta.url))`, `?worker`, `?worker&inline`, a file in `public/` | Compiles the file          |
| `importScripts("a.js")` at the top, with a fixed name           | Puts the file into the worker                      |
| A Blob of fixed text, function sources and at most one fetched file | Works out the text and compiles it. This covers three.js's DRACOLoader and KTX2Loader |
| Anything else: text from the network or the user, `import()` in such a text | Bun: interpreter. Hermes: refused        |

The third row does not look for three.js. [worker-text.ts](../../bundler/src/worker-text.ts) evaluates the code that builds the text. At run time the app compares a hash of the fetched file, so a changed file or library goes to the last row and not to wrong code.

## Messages

| Value                                   | Bun  | Hermes | Note                                                              |
| --------------------------------------- | ---- | ------ | ----------------------------------------------------------------- |
| Plain data, `Map`, `Set`, `Date`, `RegExp`, typed arrays, cycles | Yes | Yes | The `cause` of an `Error` is lost on both       |
| `ArrayBuffer` transfer                  | Yes  | Yes    | The same address on both sides                                    |
| `MessagePort` transfer                  | Yes  | Yes    | Messages on the way go with it, in order                          |
| `SharedArrayBuffer`                     | Yes  | No     |                                                                   |
| `Blob`, `File`                          | Yes  | Yes    | Hermes copies the bytes                                           |
| WebAssembly memory                      | Throws | Throws | As in a browser                                                 |
| `ImageBitmap`, `ImageData`              | Yes  | No     | A transferred bitmap moves its pixels without a copy, unless another image has them too. [image-messages.ts](image-messages.ts) |
| `ReadableStream`, `WritableStream`, `TransformStream` | No | No | Needs: a port that carries the chunks, as the standard describes. Hermes has no streams at all |
| `OffscreenCanvas`                       | No   | No     | See below                                                         |

- **Checks come first.** A repeated, detached or foreign entry in the transfer list throws `DataCloneError` before anything moves.
- **On Hermes** the native clone copies an object of the web APIs as if it were plain. [clone.ts](hermes/clone.ts) looks for such objects first and puts a stand-in in their place. That look takes about 60% of the time of a message with many objects.

**SharedArrayBuffer on Hermes** needs a new class in the engine whose memory has a reference count across runtimes, typed arrays over it, the `Atomics` functions, and a wait queue between threads. The interpreter, the compiled code and the clone all have a type check for `ArrayBuffer` that must learn of it. This is a change to the engine and not an addition, so it is left out. Libraries that ask `typeof SharedArrayBuffer` or `crossOriginIsolated` take their other path. Threaded WebAssembly does not work without it.

## The life of a worker

- **Start.** Messages wait until the script has run. A script that fails gives the page an `error` event.
- **Errors.** An uncaught error goes to the worker's `onerror`, then to the page's `worker.onerror`. The worker goes on, as in a browser. Bun would end it.
- **`close()`** lets the current task finish and drops what comes after.
- **`terminate()`** ends the thread at once, also in an endless loop. On Hermes bytecode needs `-emit-async-break-check`. Static code has no such check, so [polls.awk](hermes/polls.awk) adds a one-byte test to each loop of a worker's C, and to each `catch` and `finally`, which must not run then. A long call into native code or WebAssembly ends first.
- **The page's frames.** On Hermes the loop sleeps until the next timer or frame, and a message wakes it. One message and one timer or frame take turns, so a flood of messages does not hold up a frame.
- **Phones.** Not tested. iOS stops all threads of an app in the background, and they go on when it returns. Android does not. There the host should stop the timers of the workers with those of the page, and let a running message finish. Both systems can end the process, so a worker must not hold the only copy of saved data.

## Numbers

Apple silicon Mac, December 2026, with other work running. Each is the median, or the range of the medians, of three rounds that took turns.

|                                       | Bun              | Hermes, static   | Hermes, bytecode |
| ------------------------------------- | ---------------- | ---------------- | ---------------- |
| First worker answers                  | 1 to 8 ms        | 1 to 3 ms        | 1 to 2 ms        |
| Later workers                         | 0.5 ms           | 0.5 ms           | 0.8 ms           |
| A number there and back               | 5 to 7 µs        | 10 to 25 µs      | 10 to 13 µs      |
| An object of 20 fields there and back | 9 µs             | 21 µs            | 23 µs            |
| 10,000 objects there and back         | 1.7 ms           | 13.5 ms          | 14.4 ms          |
| 16 MB moved there and back            | 0.01 to 0.02 ms  | 0.02 to 0.05 ms  | 0.04 to 0.08 ms  |
| 256 MB moved there and back           | 0.04 ms          | 0.02 to 0.05 ms  | 0.06 ms          |
| 16 MB copied there and moved back     | 0.4 to 0.5 ms    | 1.3 to 3 ms      | 1.7 to 2.8 ms    |
| Memory of an idle worker              | 2.3 to 3 MB      | 1 MB             | 1.2 MB           |
| 2,000 workers started and ended       | 1.6 s, no growth | 1.5 s, no growth | 1.8 s, no growth |

A 16 MB buffer keeps its address over 10,000 trips, and memory does not grow.

- An app on Bun grows by about 0.1 MB for a small worker, and one on Hermes by about 0.6 MB, because each unit has its own copy of the web APIs. One shared unit would remove most of that.
- Three busy workers, a flood of messages and 16 MB transfers did not change the frame time of a desktop app (10 ms median, 11 ms worst). On Hermes an 8 ms timer stayed at 8.2 ms (8.5 worst) in a flood of 60,000 messages. That was without a window.
- three.js's loaders give the same bytes as in Chrome on both. A Draco file takes 6 ms on Bun and 210 ms on Hermes, and a KTX2 file 2 ms and 100 ms. The time on Hermes is in the engine's own WebAssembly and not in the messages.

## Tests

- `bun packages/host/workers/test/bench.ts <transfer | stress | property>` on Bun, and [hermes/test/build.sh](hermes/test/build.sh) for the same files on Hermes. The property tests send random values and move ports in random orders.
- `node packages/bundler/verify-workers.ts` starts a worker in 21 ways, and runs DRACOLoader and KTX2Loader. It compares every line with Chrome. `hermes` is one of its targets.
- `bun packages/host/workers/test/wpt.ts` runs the [Web Platform Tests](https://github.com/web-platform-tests/wpt) in [wpt.txt](test/wpt.txt) beside Chrome. `HYLO_RUNNER` is another program, such as the one for Hermes.

| Web Platform Tests that pass                       | Chrome | Bun   | Hermes |
| -------------------------------------------------- | ------ | ----- | ------ |
| Structured clone and transfer (578)                | 574    | 496   | 464    |
| Ports and channels (98 on Bun, 104 on Hermes)      | 81     | 87    | 88     |
| Workers (554)                                      | 513    | 442   | 415    |
| Which interfaces exist in a worker (271)           | 247    | 185   | 176    |

What fails, on both: canvas objects and streams in a message, the `cause` of errors, `SharedWorker`, `setTimeout` with a string, and interfaces that Hylo does not have, such as IndexedDB and XMLHttpRequest. On Hermes also: resizable buffers, `performance.mark`, and tests that need the source text of a function, which Hermes does not keep.

## To make it part of a Hermes app

The files here change nothing in [runtime/hermes](../runtime/hermes). A build for a phone needs this from it:

1. An engine with `JSI_UNSTABLE`, which has the clone with a transfer list.
2. `hylo_start` calls `installWorkers(rt)` after `install(rt)`, and `hylo_end_workers()` after the loop. [patch-native.py](hermes/patch-native.py) does this for the tests. An app without workers must not pay for them, so this belongs behind a define, or [workers.cpp](hermes/workers.cpp) takes the place of native.cpp in the link as it does now.
3. Whatever `hylo_start` sets up in a runtime must also happen in `run()` of workers.cpp. WebAssembly is the next such part, and its state must be per thread.
4. For each worker: `bundle.ts` with `/platform.ts=` and `/report.ts=` replaced, a call of `hyloWorkerReady` at the end of the bundle, and then `polls.awk`. [stage.ts](hermes/stage.ts) and build.sh show the steps.
5. `callbacks[]` in native.cpp has 32 entries for all threads. A worker that makes a native callback needs its own table. Workers make none today.
6. `missing.ts` still says that Hermes has one thread, in the text for `SharedWorker`.
7. `MessageEvent` turns `data: undefined` into `null`.

## Later: OffscreenCanvas and WebGPU in a worker

- **WebGPU without a canvas** comes first: compute, or rendering to a texture that is read back. wgpu can be used from any thread. The worker loads the same binding and makes its own adapter and device, because a `GPUDevice` cannot be transferred in a browser either. On Hermes it needs item 5 above.
- **`transferControlToOffscreen()`** moves the right to draw. The window and its surface stay with the page's thread, and the worker gets the surface's handle through the transfer list, configures it with its own device, and presents.
- **`requestAnimationFrame` in the worker** follows the window. The page's loop signals each frame to the worker's queue, and drops the signal if the last one is still there, so a slow worker never fills the queue.
- **The page above the canvas** is the hard part. Today one thread draws the game and then the HTML over it. With the canvas in a worker they must meet: either the page's thread composes the worker's last finished texture, which costs a frame of delay at most, or a page without HTML gives the surface away. Metal and Vulkan can share a texture between two wgpu devices only through platform code, so the first version should be the second one.
- **`createImageBitmap` in a worker** already has the decoder on both engines. It is worth more than the rest for loading, once `ImageBitmap` can be transferred.
