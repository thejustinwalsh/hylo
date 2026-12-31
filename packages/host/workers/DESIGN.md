# Web Workers in native apps

Use a dedicated worker with a file URL the bundler can resolve. The Vite plugin, the Bun plugin and `hylo build` package these scripts with the app.

|                                      | Desktop (Bun)          | Hermes                                                  |
| ------------------------------------ | ---------------------- | ------------------------------------------------------- |
| A worker is                          | Bun's `Worker`         | A thread with a Hermes runtime ([workers.cpp](hermes/workers.cpp)) |
| Its script becomes                   | An AOT entry point     | A static unit, or bytecode                              |
| Transfer without a copy              | Yes                    | Yes                                                     |
| SharedArrayBuffer and Atomics        | Yes                    | No, `typeof SharedArrayBuffer` is `"undefined"`         |
| Worker from text the build knows     | Compiled               | Compiled                                                |
| Worker from text it does not know    | Bun's interpreter, 9 MB more | Refused: a build warning and an `error` event     |
| Build targets                        | macOS, Windows, Linux and Steam | iOS and Android                           |
| Offscreen pixels in a worker          | `2d` subset and `bitmaprenderer` | Same                                     |
| WebGPU in a worker                    | Unavailable            | Unavailable                                            |

## Startup check

Use two files. Run this check once from the page. It transfers a fresh canvas to a worker and reads one pixel back. A missing API, startup error or timeout returns `false` so the page can select a fallback. The check leaves the page’s device and canvas untouched.

```js
// main.js
async function checkWorkerPixels() {
  let worker, timer;
  try {
    const canvas = new OffscreenCanvas(1, 1);
    worker = new Worker(new URL("./pixel-worker.js", import.meta.url), { type: "module" });
    return await new Promise((resolve) => {
      const fail = () => resolve(false);
      timer = setTimeout(fail, 5000);
      worker.onerror = (event) => {
        event.preventDefault();
        fail();
      };
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => resolve(data === "255,128,64,255");
      worker.postMessage(canvas, [canvas]);
    });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}

checkWorkerPixels().then((ok) => console.log(ok ? "Worker pixels ready" : "Use a static image"));
```

```js
// pixel-worker.js
self.onmessage = ({ data: canvas }) => {
  const ctx = canvas.getContext("2d");
  if (!ctx) return self.postMessage(null);
  ctx.fillStyle = "#ff8040";
  ctx.fillRect(0, 0, 1, 1);
  self.postMessage(Array.from(ctx.getImageData(0, 0, 1, 1).data).join(","));
};
```

`hylo check` flags literal `getContext("2d")` calls for review, including this offscreen pixel operation. A visible DOM Canvas 2D surface stays blank. Use SVG, an image or the page’s WebGPU canvas for display. See the [supported pixel operations](#offscreen-pixels-on-both-engines) before relying on other 2D methods.

Check `typeof globalThis.caches?.open === "function"` separately. When available, dedicated workers can open the same named cache as the page. Use `match`, `put` and `delete` with public URLs. The page serializes disk access, including requests from nested workers. Plan for eviction and failed writes. See [response limits and eligibility](../blitz-dom/README.md#limits).

## The choice

- **Bun's own Worker, on desktop.** It works in an AOT build when each worker is an entry point. It starts fast and moves buffers without a copy. Hylo adds only what a browser does differently.
- **One Hermes runtime for each thread.** Hermes' runtimes share nothing, so this is the only way to run JavaScript in parallel. Hermes has an [experimental Worker extension](https://github.com/meta/hermes/tree/static_h/API/hermes/extensions). It has no ports, no timers, no web APIs and no static units, so Hylo has its own thread layer. It uses the same two parts of the engine: `ISerialization` for the clone and `asyncTriggerTimeout` to stop bytecode.
- **Not used: a Worker that runs in the page's thread.** It would hide the problem that a worker is for.

## One list, two targets

1. [workers.ts](../../bundler/src/workers.ts) reads the scripts of the built page and returns one list. Each entry has the file, `classic` or `module`, and how the page starts it: by an address, or by a text that the build worked out. It also names the scripts whose worker it could not work out.
2. [worker-stage.ts](../../bundler/src/worker-stage.ts) writes a module for each entry and a table that finds it for an address.
3. Bun compiles the modules as entry points of the executable. Hermes compiles them with `shermes` (static) or `hermesc` (bytecode).

Static Hermes has eight unit slots for the process. Hylo reserves four for the runtime, externs, page and optional typed startup. If an app has more than four worker scripts, the build compiles them together in one static unit. The creator passes the resolved entry to the new thread so that even a compiled Blob selects its own script. Each worker still gets a separate runtime and initializes only its own entry. This limits the number of compiled units without limiting how many workers the app can start.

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
| `ImageBitmap`, `ImageData`              | Yes  | Yes    | A transferred bitmap moves its pixels without a copy, unless another image has them too. [image-messages.ts](image-messages.ts) |
| `ReadableStream`, `WritableStream`, `TransformStream` | No | No | Needs: a port that carries the chunks, as the standard describes. Hermes has no streams at all |
| `OffscreenCanvas`                       | Yes  | Yes    | Transfer before requesting a rendering context. |

- **Checks come first.** A repeated, detached or foreign entry in the transfer list throws `DataCloneError` before anything moves.
- **On Hermes** the native clone copies an object of the web APIs as if it were plain. [clone.ts](hermes/clone.ts) looks for such objects first and puts a stand-in in their place. That look takes about 60% of the time of a message with many objects.

**SharedArrayBuffer on Hermes** needs a new class in the engine whose memory has a reference count across runtimes, typed arrays over it, the `Atomics` functions, and a wait queue between threads. The interpreter, the compiled code and the clone all have a type check for `ArrayBuffer` that must learn of it. This is a change to the engine and not an addition, so it is left out. Libraries that ask `typeof SharedArrayBuffer` or `crossOriginIsolated` take their other path. Threaded WebAssembly does not work without it.

## The life of a worker

- **Start.** Messages wait until the script has run. A script that fails gives the page an `error` event.
- **Errors.** An uncaught error goes to the worker's `onerror`, then to the page's `worker.onerror`. The worker goes on, as in a browser. Bun would end it.
- **`close()`** lets the current task finish and drops what comes after.
- **`terminate()`** ends the thread at once, also in an endless loop. On Hermes bytecode needs `-emit-async-break-check`. Static code has no such check, so [polls.awk](hermes/polls.awk) adds a one-byte test to each loop of a worker's C, and to each `catch` and `finally`, which must not run then. A long call into native code or WebAssembly ends first.
- **The page's frames.** On Hermes the loop sleeps until the next timer or frame, and a message wakes it. Messages get 3 ms, and then one timer or frame has its turn. So a flood of messages does not hold up a frame, and a frame that waits for the display does not leave one message for each 16 ms.
- **Phones.** iOS stops all threads of an app in the background. Android does not, so the page's `hide` step holds the workers: each one ends its task, and its timers and messages wait for the return. In the test an app with a counting worker used no processor time in 5 s of background on Android, and the count went on after the return on both systems. The system can still end the process, so a worker must not hold the only copy of saved data.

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

- An app on Bun grows by about 0.1 MB for a small worker, and one on Hermes by about 0.6 MB, because each unit has its own copy of the web APIs. Apps with more than four scripts now share a worker unit.
- Three busy workers, a flood of messages and 16 MB transfers did not change the frame time of a desktop app (10 ms median, 11 ms worst). On Hermes an 8 ms timer stayed at 8.2 ms (8.5 worst) in a flood of 60,000 messages. That was without a window.
- three.js's loaders give the same bytes as in Chrome on both. The table below has the times.

## Tests

- `bun packages/host/workers/test/bench.ts <transfer | stress | property>` on Bun, and [hermes/test/build.sh](hermes/test/build.sh) for the same files on Hermes. The property tests send random values and move ports in random orders.
- `node packages/bundler/verify-workers.ts app no-aot` compares Bun AOT and JIT with Chrome. Use `hermes` for Static Hermes or `WORKERS=bytecode node packages/bundler/verify-workers.ts hermes` for bytecode workers. The Hermes comparison excludes runtime script text, dynamic `importScripts` and shared memory. The `loaders` target runs DRACOLoader and, with `HYLO_KTX2` set to a texture file, KTX2Loader.
- `bun packages/host/workers/test/wpt.ts` runs the [Web Platform Tests](https://github.com/web-platform-tests/wpt) in [wpt.txt](test/wpt.txt) beside Chrome. `HYLO_RUNNER` is another program. Hermes' needs a script that puts the three arguments in `WPT`, as a JSON list.

| Web Platform Tests that pass                       | Chrome | Bun   | Hermes |
| -------------------------------------------------- | ------ | ----- | ------ |
| Structured clone and transfer (578)                | 574    | 496   | 464    |
| Ports and channels (98 on Bun, 104 on Hermes)      | 81     | 87    | 88     |
| Workers (554)                                      | 513    | 442   | 415    |
| Which interfaces exist in a worker (271)           | 247    | 185   | 176    |

In all, Hermes passed 1,161 of 1,510 in the latest run, and 1,143 in the one of this table.

That earlier run predates offscreen canvas transfer. Other failures on both engines included streams in a message, the `cause` of errors, `SharedWorker`, `setTimeout` with a string, and interfaces that Hylo does not have, such as IndexedDB and XMLHttpRequest. On Hermes also: resizable buffers, `performance.mark`, and tests that need the source text of a function, which Hermes does not keep.

## In a Hermes app

[runtime/hermes/test/app.sh](../runtime/hermes/test/app.sh) with `HYLO_WORKERS` shows what a build for a phone does:

1. The engine has `JSI_UNSTABLE`, for the clone with a transfer list. [build-engine.sh](../../bundler/native/hermes/build-engine.sh) sets it.
2. [workers.cpp](hermes/workers.cpp) takes the place of native.cpp in the link. An app without workers does not have it. Every thread sets up its runtime with the same `Preset`: the web APIs, WebAssembly, and its own table of native callbacks.
3. [stage.ts](hermes/stage.ts) prepares the worker entries. The runner bundles each entry with the Hermes platform, calls `hyloWorkerReady` after initialization and compiles with `shermes` plus `polls.awk` or with `hermesc` for bytecode.
4. `wasm-build.ts` compiles the page's WebAssembly files. A worker finds the machine code by the hash of the bytes that it gets, so three.js's loaders need no change.

[phone.sh](hermes/test/phone.sh) builds an app that draws while workers run. Three loads by three.js's own loaders, in ms from the call to the result, with the start of a worker in each (**measured**, December 2026, the later runs of six, load average 2 to 4). The results are the same as Chrome's in every column.

|                           | Chrome   | Hermes, macOS | iOS Simulator | Android emulator | iOS, while it draws | Android, while it draws |
| ------------------------- | -------- | ------------- | ------------- | ---------------- | ------------------- | ----------------------- |
| Draco with WebAssembly | 13 to 24 | 13 | 13 to 14 | 25 to 28 | 14 | 16 to 20 |
| Draco with JavaScript | 47 to 50 | 105 | 103 to 113 | 114 to 122 | 104 to 107 | 119 to 126 |
| KTX2 with WebAssembly | 47 to 52 | 33 | 33 | 36 to 37 | 33 to 36 | 40 to 43 |

Hermes' own WebAssembly took 210 ms for the Draco file and 100 ms for the KTX2 file. The page's loop waits for the display's next tick itself, and a message or a timer ends that wait. When that wait was inside of the call for the window's next picture, a Draco file took 50 ms and a KTX2 file 67 ms while the app drew.

| Frames of the page        | iOS, median | iOS, longest | Android, median | Android, longest |
| ------------------------- | ----------- | ------------ | --------------- | ---------------- |
| No worker                 | 16.7        | 19           | 16.7            | 18               |
| Three busy workers | 16.7 | 31 | 16.7 | 28 |
| The loads of the table | 16.7 | 51 | 16.7 | 59 |

The longest frame is the page's own work for Draco's JavaScript: about 40 ms for each new loader. The WebAssembly files hold up no frame by more than 12 ms on iOS.

Still open:

- Static apps with two to four worker scripts still compile the web APIs once per script. Measure their startup time and size before grouping these too.
- `MessageEvent` turns `data: undefined` into `null`.

## Offscreen pixels on both engines

Transfer a standalone canvas before calling `getContext`. Its sender then has a detached, zero-sized canvas. Both engines reject a canvas missing from the transfer list or one that already has a context. Hylo validates the whole transfer list before detaching anything.

```js
// Page
const canvas = new OffscreenCanvas(64, 64);
worker.postMessage({ canvas }, [canvas]);

// Worker
self.onmessage = ({ data: { canvas } }) => {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ff8040";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const image = canvas.transferToImageBitmap();
  self.postMessage(image, [image]);
};
```

`transferToImageBitmap()` hands off a completed frame and leaves a clear surface. Use `await createImageBitmap(canvas)` for a snapshot that keeps the original intact. Upload either result on the page with `GPUQueue.copyExternalImageToTexture`. A standalone `bitmaprenderer` accepts an existing bitmap with `transferFromImageBitmap` and takes ownership of its pixels.

The CPU-backed `2d` subset supports `createImageData`, `getImageData`, `putImageData`, `clearRect`, `fillRect`, and `drawImage` from a bitmap or another offscreen canvas. It uses integer rectangles, source-over blending, `globalAlpha`, hex and numeric RGB colors, and a small set of common named colors. Text, paths, transforms and blob encoding are unavailable. These contexts have no window surface. A worker has no GPU device and returns `null` for WebGL or WebGPU. The page can also use a [texture-backed WebGPU context](../blitz-dom/README.md) on its existing device. Read GPU pixels with `await createImageBitmap(canvas)` before sending them to a worker. Synchronous GPU readback and transferring control of the window remain unavailable.

## Why WebGPU stays on the page

The page owns the device, pending queue writes and native callbacks. A worker has a separate JavaScript runtime. Sharing a raw device handle would let a worker race the page’s queue or deliver a callback to the wrong runtime. Keep GPU work on the page and send pixels or typed arrays from workers. A native worker cannot take over the window with `transferControlToOffscreen()`.
