# iOS and Android apps with Hermes

Each claim is marked **measured** (an experiment in this folder), **read** (a source is linked) or **inferred** (not tried).
The experiments ran on 24 December 2026 on one Apple silicon Mac that other builds also used.
Times are the best of many runs. Medians were up to four times higher, so compare rows and do not read them as speeds of a phone.

## Recommendation

1. **iOS: use Hermes.** Compile the game ahead of time with Static Hermes. Keep ordinary JavaScript dynamic and compile eligible numeric loops as typed startup functions. The chain works: a program compiled from TypeScript opened the host's own window in the iOS Simulator and cleared it through wgpu-native.
2. **Android: also use Hermes.** (**decided**, December 24, 2026) Bun 1.5 runs on Android and is about six times faster there, but it ships only as an executable, and an Android app needs a library that its Java process loads. One runtime for both phones also means one set of missing APIs to fill. The presets below still let a build use Bun if it ships a library one day.
3. **Keep one host, built from μBrowser presets.** A preset fills μBrowser's contract for one runtime or one system. The build target picks the presets. The game, its config and the shared host do not change.
4. **Compile to machine code with checked fast paths and typed numeric loops.** The goal is **decided**: static code wherever possible, and the dynamic runtime for the rest. The method is my proposal. Two steps do it for unmodified three.js: a header with fast paths for every property, element and call, and a generator that turns numeric methods into C. The world matrices take half the time, and a whole frame about a fifth less. Typed startup units can also specialize numeric loops.
5. **Generate the Xcode and Gradle projects** from the options that `native()` and `hylo build` already have. Do not add a config file.

The Hermes preset and most of the browser APIs exist now, in [packages/host/runtime/hermes](../../../host/runtime/hermes) (question 5). With them match-3d plays in Hermes with its real HTML layer, on macOS, in an app on an Android emulator and in an app in the iOS Simulator. Web Audio works there too. No real phone has run it.
The largest open item is the cost of the renderer: with Static Hermes, three.js spends about 9 microseconds of JavaScript on each draw call on this Mac, and 85% of a frame is not math. Fewer draw calls gain more than any compiler work (question 2).

## What the experiments show

|                                              | Result                                                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. C calls from Static Hermes, macOS         | Pass: numbers, strings, typed arrays, and a callback from another thread. 3.5 MB program                                                                                                 |
| B. The same in an iOS Simulator app          | Pass on iOS 27.2. 3.5 MB                                                                                                                                                                 |
| B. The same on Android                       | Pass in a Java process on an Android 16 emulator, arm64. 10.2 MB library                                                                                                                 |
| C. All of match-3d through the compiler      | Compiles after one change. A 12.3 MB program. Without the browser APIs it stops at `document`                                                                                            |
| C. A three.js scene without a window         | Pass, with the same result in every engine                                                                                                                                               |
| One host with two presets                    | Pass: Bun on macOS off screen, and Hermes in the iOS Simulator                                                                                                                           |
| match-3d on the Hermes preset, macOS         | Pass: the host's `page.ts`, wgpu-bun, the HTML layer and the built game, all unchanged. Frames 10, 100 and 300 have every pixel of Bun's. No audio                                       |
| match-3d on the Hermes preset, Android       | Pass in an APK: the game state and texts are Bun's. 0.3% of the pixels in the game (frames 100 and 300) differ by more than 8 of 255, all of them text in the system's own font or edges |
| The DOM comparison cases                     | 20 of 20 are the same as in Chrome, in Bun, in Hermes on macOS and on Android                                                                                                            |
| A three.js cube on the preset                | 0 of 76,800 pixels differ from Bun, on macOS and on Android with the same GPU. The simulator build links, but was not run                                                                |
| Web Audio without Node-API                   | Pass: the sounds of match-3d and scenes for every kind of node equal node-web-audio-api's, in every sample on macOS and to -123 dB on Android                                            |
| D. SDL3 and wgpu-native in the iOS Simulator | Pass: 60 frames in 1.19 s and a screenshot in the clear color. 7.8 MB program, 11.9 MB app                                                                                               |
| Bun on Android                               | Runs, with working `bun:ffi`. `--aot` is refused                                                                                                                                         |

No experiment ran on a phone, an iPad or an Apple TV.
The Android emulator has no window here, and then its default Vulkan device is Mesa's llvmpipe: a processor draws. With `HYLO_GPU=host` it is the Mac's Apple M4. Two drivers translate Vulkan to Metal for it, and the emulator 37.3.10 takes Mesa's KosmicKrisp by default. The scripts now ask for MoltenVK with `ANDROID_EMU_VK_SELECT_ICD`. (**measured**)

|                                                     | llvmpipe                                                | M4, KosmicKrisp                                       | M4, MoltenVK                                        |
| --------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| The cube against Bun on macOS                       | 641 of 76,800 pixels differ, one of them by more than 8 | Equal                                                 | Not repeated                                        |
| match-3d in a phone's window, 1080 x 2400, bytecode | 5 to 8 frames a second                                  | 42 frames a second, median 20 ms of the main thread   | 47 frames a second, median 17 ms of the main thread |
| match-3d off screen, frame 300, by more than 8      | 0.3%: text and edges                                    | 1.8%: also thin cracks along the wall's triangles     | 0.2%: text and edges                                |
| Textured spheres (`seams.ts`), 4 samples            | Not repeated                                            | 6,789 of 256,000 pixels wrong with the plain material | Equal in all pictures                               |

**The cracks are a fault of KosmicKrisp**, not of the game, three.js, wgpu or Hylo. A pixel that a triangle's edge crosses takes the texture's smallest level, so the wall shows its mean color there. It appears with 4 samples and three.js's plain material, whose shader multiplies the coordinate by a matrix. Node materials that sample the same texture without the matrix are right, as are 1 sample, a fixed level, and the same shaders on Metal and MoltenVK. I did not reduce the shader further. No phone uses KosmicKrisp. MoltenVK's switch for precise math changed nothing, because MoltenVK did not run in that test.

These times include the emulator's transport of each Vulkan call, so they do not predict a phone.

**Machine code against bytecode, Android.** match-3d in arm64 APKs that hold the same script, on MoltenVK, 12 seconds a run, three runs of each in turn (**measured**):

|                                         | Machine code           | Bytecode                        |
| --------------------------------------- | ---------------------- | ------------------------------- |
| APK, nothing in it is compressed        | 52.5 MB                | 44.1 MB                         |
| The program, stripped                   | 29.1 MB                | 16.0 MB, and 4.7 MB of bytecode |
| In the window: median, p95, p99, in ms  | 16.4, 21.4, 42.9       | 16.8, 22.0, 38.8                |
| Off screen: median, p95, p99, in ms     | 12.7, 16.8, 38.1       | 12.7, 17.9, 32.9                |
| Start to the first frame, in the window | 1.74 s                 | 1.67 s                          |
| To compile and link                     | 66 s, 2.1 GB of memory | A few seconds                   |

On the emulator the difference is within the noise (single runs overlap). The likely reason is that the main thread mostly waits for Vulkan calls that cross to the Mac. On macOS, where the calls are direct, it gains 21% (4.9 against 6.2 ms). A phone's calls are direct as well, so measure there before you choose.

### Speed

World matrices of 4,680 three.js objects, best time in ms (**measured**, [experiments/three](experiments/three/run.sh), [experiments/bun-android](experiments/bun-android/run.sh)):

|                                            | macOS | Android emulator |
| ------------------------------------------ | ----- | ---------------- |
| Bun with its JIT                           | 0.37  | 0.58             |
| Bun without a JIT                          | 6.13  | 7.50             |
| Node with its JIT                          | 0.46  |                  |
| Node without a JIT                         | 6.58  |                  |
| Hermes bytecode                            | 4.26  | 4.90             |
| Static Hermes, no types                    | 2.57  | 3.38             |
| Static Hermes, two matrix functions in C++ | 1.96  |                  |

iOS does not let an App Store app use a JIT, so compare Static Hermes with the rows without one: it is 1.7 times faster than Hermes bytecode on macOS, 1.4 times faster on Android, and more than twice as fast as Bun and Node.
It is six to seven times slower than a JIT. A game that is limited by JavaScript on a Mac will not reach the same frame rate on iOS.

"Bun without a JIT" uses JavaScriptCore's assembly interpreter. The community iOS port uses the slower C one, which was not measured.

The results are the same: every engine gives the same bits after rounding to the 32-bit floats that the GPU receives. As 64-bit numbers, Hermes equals Bun on macOS. Node and Android differ in the last bits of `Math.sin`, which comes from each system's math library.

A frame of match-3d on the preset with its HTML layer, off screen at 2560 x 1600 on macOS, in ms of the main thread, with the WebGPU calls (**measured**, two runs of 12 s each on a quiet Mac):

|                         | Median   | 95th percentile |
| ----------------------- | -------- | --------------- |
| Bun with its JIT        | 2.9, 2.8 | 6.4, 6.2        |
| Static Hermes, no types | 4.9, 4.7 | 7.0, 7.0        |
| Hermes bytecode         | 6.2, 6.1 | 7.4, 7.5        |

The fast paths of question 2 are not in this build.

**Hitches.** The worst frame is the first use of a material, not the garbage collector. (**measured** on macOS, 900 frames with the same work in every run, five runs of each in turn, ms of the game's frame function without the start)

|                                                   | All frames | Median | 95th | 99th | Worst |
| ------------------------------------------------- | ---------- | ------ | ---- | ---- | ----- |
| Hermes bytecode                                   | 5,250      | 4.87   | 9.28 | 17.3 | 129   |
| Static Hermes                                     | 3,949      | 3.43   | 6.75 | 18.6 | 122   |
| Static Hermes, fast paths of question 2           | 3,819      | 3.28   | 6.55 | 18.7 | 126   |
| Static Hermes, fast paths with the RegExp literal | 3,488      | 3.27   | 6.13 | 12.2 | 98    |
| Bun with its JIT, in an earlier round             | 2,223      | 2.11   | 3.91 | 6.2  | 65    |

- **Which frame:** number 30, the click on START, which shows new materials. The first match has the next one (45 to 145 ms, by run). three.js builds the node graph of each new material and writes its shader. That is 129 of 155 samples of frame 30. The GPU driver's part is 9 ms.
- **Not the collector:** 160 collections in 12 seconds take 54 to 77 ms together, and the longest takes 1.9 ms. The heap is 25 MB. A first heap of 512 MB and an occupancy target of 0.1 changed neither the worst frame nor the slowest 1%, so the settings stay at Hermes' defaults.
- **Fixed by us, and now by Hermes:** the September version of Static Hermes compiles a regular expression literal each time the code reaches it, and bytecode has it ready. That was 27% of the time to build a material. The fast paths compiled each literal once and copied it, with Hermes' own function for `new RegExp(other)`. A new material takes 12.0 ms instead of 15.6 (`test/materials.ts`), against 4.8 in Bun.
- **What remains** is spread over three.js: property reads and writes that miss the cache, and small objects. A game can also build its materials early with `renderer.compileAsync()`.
- The pinned release kits now compile the main Static Hermes unit with guarded property, array and call paths. The standalone `test/app.sh` harness uses `HYLO_FAST=1` to compare with ordinary Static Hermes. The numeric method generator remains an experiment.

Hermes compiles closures in loops wrongly by default: each sees the last value of a `let` or a `const`. `-Xes6-block-scoping`, and `withES6BlockScoping` in the runtime's settings, correct it. Every build needs both. It costs nothing that I can measure: it changes 0.6% of the lines of C for these programs, and programs built with and without it, run in turn, differ by less than 3% in time. The numbers in this section and in question 2 are from builds with the flag, except the Android column above and the share of each operation. (**measured**)

### Sixty frames in a second

match-3d on the Android emulator, whose processor cores are this Mac's. Real phones have slower cores and smaller caches, and no phone was measured. [phone.ts](../../../host/runtime/hermes/test/phone.ts) installs the variants on a phone, runs them in turn with pauses to cool down, and writes one table.

**Which way to run the script on Android.** The emulator sends each Vulkan call to the Mac, which hides the rest. So here every WebGPU function does nothing ([no-gpu.c](../../../host/runtime/hermes/test/profile/no-gpu.c)), and only the processor's work remains. The same 900 frames, three rounds, in ms (**measured**):

|                      | Median | 95th | 99th | Worst, at START | Memory | APK     |
| -------------------- | ------ | ---- | ---- | --------------- | ------ | ------- |
| Bytecode             | 4.85   | 9.79 | 16.3 | 130             | 171 MB | 34.4 MB |
| Bytecode and the JIT | 2.67   | 5.71 | 10.5 | 104             | 189 MB | 34.4 MB |
| Static               | 3.00   | 6.33 | 12.0 | 101             | 157 MB | 43.6 MB |

The first frame comes after 1.0 s in all three. **Use the JIT on Android and static code on iOS, which allows no JIT.** The JIT is 11% faster than static code, its APK is 9 MB smaller and builds in seconds. It takes about 30 MB more memory.

**Where a frame goes.** [sampler.cpp](../../../host/runtime/hermes/test/profile/sampler.cpp) samples the main thread inside the app, on macOS, iOS and Android, and [profile.ts](../../../host/runtime/hermes/test/profile/profile.ts) maps each sample back to the page's own source. Static code, in ms, before gpu-queue.c below (**measured**, on a Mac that did other work too):

| Part of the main thread            | macOS, typical | macOS, START | Emulator, typical | Emulator, START |
| ---------------------------------- | -------------- | ------------ | ----------------- | --------------- |
| three.js                           | 3.0 (50%)      | 90 (68%)     | 5.9 (16%)         | 132             |
| Glue to WebGPU, in JavaScript      | 0.35 (6%)      |              | 1.0               | 7               |
| wgpu                               | 0.4 (7%)       | 13           | 1.0               | 10              |
| Graphics driver, and waiting in it | 1.4 (23%)      |              | 27.1 (74%)        | 70              |
| HTML in Blitz                      | 0.4 (7%)       | 16           | 0.7               | 28              |
| DOM and page                       | 0.12 (2%)      |              | 0.3               |                 |
| The game itself                    | 0.09 (1.5%)    |              | 0.2               |                 |
| Garbage collector                  | 0.08 (1.3%)    | 5            | 0.1               | 8               |
| **Whole frame**                    | **5.97**       | **133**      | **36.5**          | **258**         |

An empty field is a part that was too small to list. The rows for START are with a warm shader cache. With a cold one the driver compiles pipelines for another 394 ms on the Mac.

- **The emulator's own cost** is the driver's row. A phone has a driver too, but not one that sends each call through a pipe.
- **A phone has the rest:** about 9 ms here in the emulator, most of it three.js.
- **The glue is small.** A frame makes about 992 calls to C: 204 `writeBuffer`, 188 `setBindGroup`, 179 `setVertexBuffer`, 138 draws, 62 `setPipeline`, about 60 for the DOM. Together they cost 0.35 ms on the Mac. A shared buffer for descriptors would gain little, so I did not build one.
- **15 submits and 204 buffer writes were not small.** wgpu makes a staging buffer for each write, and each submit goes to the driver. [gpu-queue.c](../../../host/runtime/hermes/gpu-queue.c) puts a frame's small writes into one staging buffer and its submits into one. The median in the emulator fell from 31.9 to 7.6 ms, the slowest 1% from 75.5 to 31.0, and the main thread's processor time from 34 to 12.7 ms. On macOS a frame got 9% shorter, with the same pixels. `test/queue.ts` checks the order and the errors against Bun.
- **The time before the first frame:** 0.3 s of 0.9 on the Mac and 0.6 s of 2.0 in the emulator go to one loop that hashes the baked canvases, in `canvas-trace.mjs`. A hash in C, which the preset already has, would remove most of it. The file belongs to the bundler.

**One wgpu for the game and the page** ([one-wgpu](../../../host/one-wgpu)) matters most at a phone's resolution. In the iOS Simulator with 1206 x 2622 pixels, reading Blitz's picture back and uploading it took two thirds of the main thread on the title screen, and the page had 45 frames in a second. With `HYLO_ONE_WGPU=1` in `test/app.sh` Blitz paints on the game's device, and it has 60. The program is 4.6 MB smaller too.

On the Android emulator, in the app's window with the JIT, three rounds in turn at a load average of 9 to 12, in ms (**measured**):

|                                 | Frame, median | 95th | 99th | START | APK     |
| ------------------------------- | ------------- | ---- | ---- | ----- | ------- |
| Each write and submit by itself | 25.6          | 44.8 | 64.3 | 361   | 41.4 MB |
| With gpu-queue.c                | 6.7           | 14.3 | 26.8 | 240   | 41.4 MB |
| With gpu-queue.c and one wgpu   | 5.4           | 10.2 | 14.9 | 228   | 35.8 MB |

A frame here is the time of the page's work. Frames 10, 100 and 300 have the same pixels with one wgpu as with two. **Use one wgpu on both phones.**

In that build on iOS a frame of play is (static code, load average 8 to 10):

| Part of the main thread       | Typical, in ms | START, warm shader cache |
| ----------------------------- | -------------- | ------------------------ |
| Waiting for the display       | 9.9            | 0                        |
| three.js                      | 2.7            | 86                       |
| wgpu, the driver, and Blitz   | 3.0            | 33                       |
| Glue to WebGPU, in JavaScript | 0.8            | 2.4                      |
| Everything else               | 0.3            | 8.5                      |
| **Whole frame**               | **16.7**       | **130**                  |

The main thread is busy for 5 to 6 ms of the 16.7, and for 15 to 16 ms in the slowest 1%. START takes 102 ms without the sampler.

**The first START after an installation.** The system has no compiled shaders then, and the driver compiles them in the frame that needs them. The desktop app avoids this: it makes the recorded pipelines behind the splash page. The phone tests passed neither the recordings nor the splash page to the host. Now they do. match-3d as bytecode, frame work in ms (**measured**, three first starts of each in turn, each after a new installation, load average 5 to 8):

|                                       | iOS Simulator, START | First frame    | Android emulator, START | First frame    |
| ------------------------------------- | -------------------- | -------------- | ----------------------- | -------------- |
| No shader is cached, nothing recorded | 750 to 803           | 1,845 to 2,010 | 635 to 770              | 1,464 to 1,921 |
| No shader is cached, recorded         | 145 to 153           | 227 to 233     | 160 to 163              | 236 to 284     |

So the driver's part of the freeze is gone on both, and the rest of START is the work of three.js. The price is a longer splash page on the first start: about 3 s for 54 pipelines, and 0.2 s on later starts of iOS.

- **A cold start:** the emulator compiles in the Mac's driver, whose cache outlives the app, so a new installation is not cold there. [cold-shaders.ts](../../../host/runtime/hermes/test/cold-shaders.ts) puts a number of the run into every shader of three.js. On iOS that gives the same as a new installation: 640 and 151 to 156 ms.
- **Android makes them on the page's own device.** The splash page has another device. Metal keeps what one device compiled for the next, but a Vulkan driver need not, and the emulator cannot show whether a phone's does. [pipeline-recorder.ts](../../../host/runtime/hermes/phone/pipeline-recorder.ts) of the preset waits for the page's `requestDevice`, makes the pipelines on that device while the splash page shows the progress, and gives each to the page when it asks for the same one.
- **The window's format:** Android's is `rgba8unorm`, and a recording from a Mac has `bgra8unorm`. The preset changes it in the pipelines that draw to the window.
- **What the recordings lack:** [pipeline-log.ts](../../../host/runtime/hermes/test/pipeline-log.ts) lists it. Here that is only two pipelines of `blitz-dom/overlay.ts`, 130 to 150 ms on iOS. The page's first frame needs them, and the splash page still covers it.

The ten most expensive functions of a typical frame are all in three.js or in how Hermes finds properties for it:

| Function                                    | What it would take                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `updateNode`, `updateByType` (`NodeFrame`)  | Fewer nodes that update each frame. They look into two `WeakMap`s for every node                   |
| `get` of `ChainMap`                         | A key in the render object in place of a chain of `WeakMap`s. A change in three.js                 |
| `_update` of `Bindings`, `get` of `DataMap` | The same                                                                                           |
| `_getChildren` of `Node`                    | It is called for the cache key. three.js could keep the key                                        |
| `_draw` of the WebGPU backend               | Fewer draws, by instancing in the game                                                             |
| `getNamedDescriptorUnsafe`, 6.5% (Hermes)   | A cache for properties that are far up the prototype chain, which Hermes' own cache does not cover |
| `getByIdWithReceiverCore`, 6.3% (Hermes)    | The same                                                                                           |
| `call`, 4.7% (Hermes)                       | Direct calls of functions that are known when the page is compiled                                 |

### Where the time goes now

match-3d in play with its HTML, one wgpu, `gpu-queue.c` and today's release engine, as machine code on both phones so that the sampler can name the functions (**measured** on December 26, one run of 12 s each, load average 3 to 5). The middle half of the frames, in ms of the main thread. The lines overlap: a part includes all that it calls.

| Part of a frame               | iOS Simulator | Android emulator       |
| ----------------------------- | ------------- | ---------------------- |
| Waiting for the display       | 10.7          | 2.0, and 5.7 in driver |
| three.js, its own code        | 2.2           | 2.9                    |
| HTML over the game            | 1.3           | 2.7                    |
| Glue to WebGPU, in JavaScript | 0.9           | 1.2                    |
| `wgpuCommandEncoderFinish`    | 0.9           | 1.0                    |
| `wgpuQueueSubmit`             | 0.6           | 2.0                    |
| The game's own code           | 0.1           | 0.1                    |
| Garbage collection            | 0.04          | 0.1                    |

What is left, by what it can give:

1. **The HTML layer, but not by painting less.** A trace of each paint (**measured** on December 26 with temporary logging: the 900 frames of the test at the size of the screen, three runs on iOS and two on Android, load average 5 to 8) corrects what stood here. The frames that painted the whole layer in the profile, 1.9 ms each, were those of the menu after the game was over, with its moving background, and not play. So the line "HTML over the game" above is too high for play too. In play:

   | What a play frame does to the HTML layer               | iOS, frames | ms each (style to scene + drawing) | Android, frames | ms each   |
   | ------------------------------------------------------ | ----------- | ---------------------------------- | --------------- | --------- |
   | The page writes the same content again; nothing drawn  | 731         | 0.26 + 0                           | 730             | 0.28 + 0  |
   | Something is drawn, and no pixel differs by over 2/255 | 3           | 0.5 + 3.4                          | 1               | 0.3 + 5.6 |
   | A small area changes: next gems, score, progress bar   | 41          | 0.5 + 3.7                          | 50              | 0.5 + 5.6 |
   | Most of the screen changes                             | 0           |                                    | 0               |           |

   The game takes out its three "next" gems and makes equal ones in every frame. Blitz styles them, lays them out and makes the same scene, and the comparison of scenes that is there already stops the drawing. Two numbers bound what is left. Without the needless rebuild, a play frame on iOS is about 0.4 ms shorter (0.26 in Blitz, 0.14 in the game's function). To draw only the changed boxes, with only the commands that touch them, took 2.6 ms and not 3.0 for the gems, and saved nothing for the score and the bar. That is less than 0.02 ms of an average play frame, so we do not build it. These are times of the processor; what the GPU would save was not measured.

2. **Work that three.js repeats.** It makes the same matrices, keys, sort orders and uniform checks in each frame. A trial copy of three.js that skips what did not change draws the same frames ([no GPU](../../../host/runtime/hermes/test/profile/no-gpu.c), seven runs in turn; the same program twice differs by up to 1.5%):

   |                             | Median frame, ms | Skipping | Change | Instructions |
   | --------------------------- | ---------------- | -------- | ------ | ------------ |
   | iOS Simulator, machine code | 2.07, 2.07       | 1.96     | -5%    | -5%          |
   | iOS Simulator, bytecode     | 3.85, 3.79       | 3.66     | -4%    | -6%          |
   | Android emulator, the JIT   | 2.12, 2.11       | 2.06     | -3%    | Not counted  |

   So it is about 0.1 ms of a frame on a phone, for this game. A scene with more objects gains more.

3. **The end of an encoder and the submit,** 1.4 ms on iOS and 2.9 on Android. The emulator's driver makes the second number, so only a phone can say what a change gives.
4. **Rare long turns.** wgpu frees what nobody uses for 3 to 7 ms about once in 1,000 frames. Hermes looks through all entries of every `FinalizationRegistry` in each turn, 0.05 to 0.16 ms.
5. **START** is 81 ms of three.js building its shaders on iOS and 105 on Android. A cold shader cache adds the compiler's time (481 ms here), which the recorded pipelines move behind the splash page. This test had no recording.

The garbage collector, the glue and Hermes itself are no longer worth a project of their own.

### Which Hermes

**The mobile kits use [the pinned Hermes fork](https://github.com/thejustinwalsh/hermes/commit/71c9405b31e77550fd578ca2ca03443e7ad349fb).** It builds on Meta's `static_h` at `7f3a13b8` with TypeScript tuple and assertion support, checked Float32Array and Float64Array access, direct native element helpers and guarded returns for strict methods that only return the receiver or an own data property. Calls that need a lookup, accessor or constructor keep the ordinary frame. Rebuild the compiler, VM and kit together. The private builtins change the bytecode version. Earlier mobile measurements used the December 24 pin unless otherwise noted. [toolchain.sh](toolchain.sh) builds the pinned commit with [build-engine.sh](build-engine.sh). The tables above and in question 2 are from the older pin, a commit of September.

<a id="old-test"></a>**Numbers from the old test.** Until December 26 the test of the 900 frames ([game.ts](../../../host/runtime/hermes/test/game.ts)) made a checksum of three pictures during the play, with a `for...of` over all their bytes. Hermes makes an object for each step of that, so the checksum made about 50 million objects, 29% of the program's instructions in static code, and work for the collector in the frames after it. Now the checksum runs after the last frame, by index. The comparisons that a choice rests on were measured again: machine code, the JIT and bytecode here, the optimizer, link-time optimization and `gpu-queue.c`. None of the choices changed. A table marked "old test" is good for its order of the rows, not for a difference of a few percent.

The new test on macOS, nine runs of each in turn, load average 7 to 8 (**measured**). "Again" is the same program a second time:

|                                 | All frames, ms | Again | Median | 95th | 99th | Instructions of the run |
| ------------------------------- | -------------- | ----- | ------ | ---- | ---- | ----------------------- |
| December, static                | 3,646          | 3,573 | 3.59   | 6.04 | 10.3 | 87 G                    |
| December, bytecode with the JIT | 3,550          | 3,541 | 3.50   | 5.75 | 9.8  | 78 G                    |
| December, bytecode              | 5,064          | 5,029 | 4.87   | 8.68 | 15.1 | 95 G                    |

The versions of Hermes, with the old test: the 900 frames of match-3d on macOS, in ms, five runs of each in turn (**measured**; every row has the same game state, texts and pixels):

|                                       | All frames | Median | 95th | 99th | Worst |
| ------------------------------------- | ---------- | ------ | ---- | ---- | ----- |
| September, static                     | 3,973      | 3.39   | 6.84 | 19.1 | 124   |
| September, bytecode                   | 5,202      | 4.85   | 9.11 | 16.8 | 124   |
| September, bytecode with the JIT      | 3,749      | 3.55   | 6.64 | 12.4 | 97    |
| December, static                      | 3,615      | 3.40   | 6.51 | 10.6 | 88    |
| December, static with our fast paths  | 3,488      | 3.31   | 6.11 | 10.5 | 96    |
| December, bytecode                    | 5,159      | 4.96   | 9.09 | 15.7 | 116   |
| December, bytecode with the JIT       | 3,480      | 3.31   | 6.14 | 10.1 | 89    |
| December, `-Od` bytecode              | 6,478      | 6.10   | 11.6 | 19.2 | 140   |
| December, `-Od` bytecode with the JIT | 3,990      | 3.60   | 7.12 | 11.8 | 97    |
| Bun 1.5 with its JIT                  | 2,199      | 2.07   | 3.96 | 6.0  | 63    |

- **The new version removes most hitches, not the typical cost.** Static code has the same median, and its slowest 1% is almost halved. Hermes now puts compiled regular expressions into the generated C, so our own shortcut for them is gone.
- **The first use of a material** takes 10.2 ms in static code instead of 15.7. Bytecode takes 13.9, the JIT 9.7 and Bun 5.0 (`test/materials.ts`, median of 300).
- **The JIT is as fast as static code,** also in the new test. Its threshold here is 32 calls. An app for iOS cannot use it.
- **The fast paths gain 3.5% now, and make a new material 9% slower** (11.1 ms). On the September version they gained 11%. Their cache now survives a garbage collection, and that did not bring the gain back.
- These December rows are from a build that also had the WebAssembly branch below. Without it, static code took 3,631 ms, which is the same.
- **Same behavior:** the web APIs (34 lines equal to Bun), 3,487 Web Platform Tests (3,244 pass, as before), and 20 of 20 DOM cases.

| Version                  | Speed           | WebAssembly                                     | To use it                                                                                                                            |
| ------------------------ | --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| September pin            | Slower hitches  | No                                              | Prebuilt by deherm                                                                                                                   |
| `static_h`, December     | The table above | No                                              | **Chosen.** Our build                                                                                                                |
| `wasm-new` on `static_h` | The same        | Yes: an interpreter, a JIT and compiled C       | Tried and dropped, see [WebAssembly](#webassembly). 14 files conflicted and about 30 places needed the newer VM's classes and roots  |
| `hermes-node`            | Not built       | The same code, and a cache for compiled modules | 137 commits of its own on a base from October, 517 behind. 124 files conflict, most of them with its own changes that Meta has taken |

I did not build `hermes-node` itself: its speed work is already in `static_h`. Its runtime for Node's `fs`, `tls` and `crypto` needs Node-API, which is off here, and nothing from it was copied. The other branches for regular expressions and for life without ICU are in `static_h` too.

**Moving an ArrayBuffer to another runtime.** Workers need a transfer without a copy. Every version above can do it: `jsi::ISerialization` has the structured clone with a transfer list. It exists only in a build with `JSI_UNSTABLE`, which ours has. [transfer.cpp](../../../host/runtime/hermes/test/transfer.cpp) moves a 64 MB buffer of JavaScript and one of native memory between two runtimes on two threads. Both keep their addresses, the sender's are detached, and the memory outlives the sender (**measured** on macOS with the chosen version; the others have the same code). No version has SharedArrayBuffer or Atomics.

**`-Od`,** the compiler for development, skips the optimizer. (**measured** on macOS)

|                                   | `-Od`  | `-O0`  | `-O`     |
| --------------------------------- | ------ | ------ | -------- |
| All of match-3d, 3.7 MB of script | 255 ms | 469 ms | 1,435 ms |
| One changed module, 25 KB         | 6 ms   | 8 ms   | 13 ms    |

- It works on one function at a time, and an async function or a generator goes through the normal compiler with all that is inside. A bundle inside one `async` function gains nothing (348 ms), so a development build must not wrap the program in one.
- Its block scoping is right with `-Xes6-block-scoping`, and wrong without, as at the other levels. No level reports a use of a `let` before its declaration, unless the runtime's `EnableTDZ` is on.

#### Two changes to Hermes that we do not use

**A cache for inherited names.** The caches in Hermes' code answer a read by name
when the object or its direct prototype has the property. A read that ends further
up, or finds nothing, searches every object of the chain again. We tried one table
for each runtime: 1,024 entries, found by the class of the object and the name,
which costs 72 KB for each runtime and worker (44 KB with compressed pointers). We
found no wrong answer by reading the code and with one random test of an early
version. The later versions did not get the full tests, as the table does not pay:

| Whole run of match-3d on a Mac, lowest of 7 | Instructions | Cycles | Frames |
| ------------------------------------------- | -----------: | -----: | -----: |
| Machine code, as on iOS                     |       -1.4 % | -1.5 % | -2.4 % |
| JIT, as on Android                          |       -0.9 % | -0.3 % | -0.2 % |

The same program compared with itself differs by up to 0.6 % in cycles and 1.3 % in
frames. Small programs that only read inherited or missing names need 4 to 14 %
fewer cycles. Our limit was that no program may get more than 2 % slower. A loop
over 6,000 classes, where the table never hits, still takes 3 % more instructions
(2 % more cycles), even though the table switches itself off there.

The gain and the cost depend on the same choice. Most reads that reach this code
are for a property of the object itself. If the table comes before that search, all
of them pay for it. If it comes after, little is left to save. The first version
also emptied the table when an object in dictionary mode got a new name, which made
such programs 4 to 5 times slower. An early gain of 3 to 4 % was partly our test:
its checksum of the pixels, a `for...of` over a typed array, made two thirds of
these reads.

**`-fstatic-builtins`.** It saves 2.5 % in machine code, but a program that replaces
a function such as `Math.max` or `Object.keys` is then silently ignored. So we leave
it off.

`for...of` over a typed array, a `Map` or a `Set` makes an object for every step.
Only plain arrays have a fast path. Use an index for large typed arrays.

### WebAssembly

**The build compiles a page's modules to machine code, through C.** [wasm-find.ts](../../../host/runtime/hermes/wasm-find.ts) finds them: `.wasm` files, and base64 in scripts and pages. `wasm2c` of [wabt](https://github.com/WebAssembly/wabt) makes C of each, and [wasm-build.ts](../../../host/runtime/hermes/wasm-build.ts) adds a table of its imports and exports. At run time `new WebAssembly.Module(bytes)` finds the linked module by the hash of the bytes. The game does not change.

The decoders are those of three.js 0.184, with its own JavaScript around them, and Rapier 0.21 has 500 boxes (**measured** on macOS, median ms; all results have the same hashes as Bun's, except in the cell that says so):

|                             | Bun 1.5 | Ours       | Hermes' own, bytecode    | Hermes' own, JIT |
| --------------------------- | ------- | ---------- | ------------------------ | ---------------- |
| Draco starts                | 3.9     | 0.7        | 950                      | 1,277            |
| Draco decodes 25,764 points | 1.3     | 8.1        | 108                      | 58               |
| Basis starts                | 3.3     | 3.7        | 967                      | 1,411            |
| Basis decodes a small image | 0.03    | 0.03       | 0.4 to 1.8               | 0.3 to 0.9       |
| Rapier starts               | 13      | 120        | 58,000                   | 68,000           |
| Rapier, one step            | 0.9     | 1.1 to 1.4 | 100 to 140, wrong result | 86 to 112        |

- **The slow parts were JavaScript, not the module, and the build now removes both.** The table above is from before that. In an app in the iOS Simulator, three runs of each in turn (**measured**), with the same results:

  |                                     | Before        | Now           |
  | ----------------------------------- | ------------- | ------------- |
  | Rapier starts                       | 100 to 108 ms | 1.3 to 2.7 ms |
  | Draco decodes 25,764 points, median | 11 to 14 ms   | 5.4 to 6.5 ms |
  | The app with both                   | 54.6 MB       | 50.5 MB       |
  - Rapier's wrapper decodes 4 MB of base64, only for a module that is linked anyway. `useStubs` in [wasm-find.ts](../../../host/runtime/hermes/wasm-find.ts) puts [a stub](../../../host/runtime/hermes/wasm-stub.ts) of 36 bytes in the place of each linked module: a valid module that names its hash. The wrapper decodes that. It works in workers too, and `validate`, `Module.exports` and `Module.customSections` answer as before. Modules under 4 KB stay. Code that checks the length or the hash of the bytes itself fails, because it sees the stub.
  - Draco's wrapper copies the file item by item. [byte-copies.ts](../../src/byte-copies.ts) finds such loops and starts them after [one copy by the engine](../../../host/runtime/hermes/copy.ts). 1 MB takes 0.02 ms and not 27 ms. When the loop could do anything else, such as with overlapping arrays, the loop does it.

- **A call into a module** takes 21 ns (1.5 in Bun). About 12 of them are Hermes' own cost to call any native function. A call out takes 15 ns (5).
- **A memory is a real ArrayBuffer, without a copy.** It detaches when the memory grows. On macOS and Android its address space is reserved, so a load has no check, and a bad address is a signal that becomes a `RuntimeError`. On iOS every access is checked, because an app gets less address space. That makes a Rapier step 40% slower (1.5 to 1.9 ms on this Mac).
- **Works, with the same results as Bun:** growth, tables, indirect calls, `addFunction` of Emscripten, several results, bulk memory, `BigInt`, globals, traps, a stack that is too deep, vector instructions, exceptions in both directions, and memories and tables that modules share ([wasm-api.ts](../../../host/runtime/hermes/test/wasm-api.ts), 97 lines).
- **Does not work:** threads and shared memory, references as parameters (`externref`), 64-bit memories, garbage-collected types, and imported exception tags. The build says which.
- **Size:** machine code of 0.5 MB for Draco, 0.7 MB for Basis and 5 MB for Rapier. The part in the runtime is 55 KB. clang takes 3 s for a decoder, and 33 s and 2.3 GB for Rapier in one file, so the build uses three.
- **A module that the build did not find** throws a `CompileError` that says so. `validate` gives false for it, so a library that looks for vector instructions takes its other form.

**Why not Hermes' own WebAssembly.** The maintainer's branch `wasm-new` compiles modules at run time. I merged it into `static_h` and tested it (commit b090d361 has the merge). It is slow, as the table shows, it adds 1.7 MB, and a normal build checks no memory bounds. It is also wrong: `i32.rotl`, `rotr`, `shr_u`, `div_u` and `rem_u` can leave a result above 2^31, which is then not equal to the same number from elsewhere.

```wat
(i32.eq (i32.rotl (i32.const 1) (i32.const 31)) (i32.const 0x80000000)) ;; 1, and 0 in that branch when the first operand is a parameter
```

Rapier's wrong result can come from this. I did not prove that it is the only cause. If an app needs modules that arrive at run time, a small interpreter such as wasm3 or WAMR is the better fallback: it starts at once, and iOS allows it.

[polygen](https://github.com/callstackincubator/polygen) does the same for React Native, with `wasm2c` and JSI. We took no code from it.

### Link-time optimization

**Use it for Hermes alone, and do it ourselves.** `HERMES_LTO=1` of [build-engine.sh](build-engine.sh) optimizes Hermes as a whole with LLVM 22 and writes one object of machine code. An app links that with the NDK or Xcode as before, so nobody else needs our compiler.

**Measured again, with the [new test](#old-test)** and today's release engine, which has no compiler for JavaScript. The only difference is `HERMES_LTO`, which also changes the compiler from the NDK's or Xcode's clang to LLVM 22. The 900 frames with WebGPU calls that do nothing, seven runs of each in turn, load average 6 to 8. Two numbers are the same program twice:

|                          | Median frame, ms, without | With LTO   | START, without | With LTO | All CPU, without | With LTO     |
| ------------------------ | ------------------------- | ---------- | -------------- | -------- | ---------------- | ------------ |
| Android emulator, JIT    | 2.21, 2.19                | 2.11, 2.14 | 98, 107        | 93, 92   | 4,336, 4,414     | 4,257, 4,439 |
| Android emulator, static | 2.45                      | 2.45, 2.49 | 97             | 91, 98   | 4,684            | 4,631, 4,817 |
| iOS Simulator, static    | 2.24, 2.32                | 2.23, 2.12 | 85, 85         | 82, 81   | 4,168, 4,209     | 4,147, 3,921 |
| iOS Simulator, bytecode  | 3.80                      | 3.65, 3.70 | 110            | 106, 105 | 5,830            | 5,673, 5,787 |

So LTO gains about 3% of a median frame with Android's JIT and nothing that shows in Android's static code. On iOS it saves 5% of the instructions in static code and 7% in bytecode, and 3 to 5% of a median frame. That is less than the old test said, and it costs 0.3 MB in an APK, so it stays on.

The first round, with the old test: the 900 frames of match-3d, with WebGPU calls that do nothing, three runs of each in turn, in ms (**measured**; every run has the same game state and texts). CPU is the main thread's processor time. The load average was 2 to 4.

| Android emulator                         | JIT, all CPU | Median | START | Static, all CPU | Median | START | APK, JIT and static |
| ---------------------------------------- | ------------ | ------ | ----- | --------------- | ------ | ----- | ------------------- |
| The NDK's clang 19                       | 5,238        | 2.12   | 90    | 5,620           | 2.39   | 87    | 35.8, 45.3 MB       |
| (a) LLVM 22, no LTO                      | 4,821        | 2.03   | 81    | 5,268           | 2.26   | 88    | 35.7, 44.9 MB       |
| (b) LTO of Hermes, the generated C, glue | 4,654        | 2.02   | 78    | 4,955           | 2.20   | 84    | 36.1, 46.7 MB       |
| (c) The same with all Rust code          | 4,603        | 2.01   | 78    | 4,944           | 2.17   | 81    | 37.0, 47.5 MB       |
| (d) LTO of Hermes only, then the NDK     | 4,655        | 2.00   | 78    | 4,972           | 2.20   | 84    | 36.2, 45.7 MB       |

| iOS Simulator                      | Static, all CPU | Median | 99th | START | Bytecode, all CPU | Median | START |
| ---------------------------------- | --------------- | ------ | ---- | ----- | ----------------- | ------ | ----- |
| Xcode's clang                      | 4,688           | 2.13   | 7.8  | 78    | 6,476             | 3.56   | 105   |
| (a) LLVM 22, no LTO                | 4,721           | 2.07   | 7.6  | 74    | 6,467             | 3.49   | 101   |
| (d) LTO of Hermes only, then Xcode | 4,486           | 2.05   | 7.3  | 72    | 6,164             | 3.42   | 98    |

- **(d) is as fast as (b).** What counts is inside Hermes. Row (d) is from a second round, where (a) and (b) repeated within 1%.
- **(c) gains nothing that shows,** also with the real GPU library in the emulator's window. It adds 1 MB, a link of the bytecode app takes 59 s and 2.1 GB instead of 7 s, and users would need our exact clang and linker. The Rust crates are already optimized as a whole among themselves.
- **Page faults, memory and the time to the first frame** do not change with any of them.
- LTO of Hermes takes 5 s for each target, and 325 MB. The library is 10.7 MB for iOS. Apple's linker takes it for the simulator, where the game ran, and for a device, where only a small program was linked.

**With equal hardening, (d) is 4 to 8% faster** than the NDK's clang for a median frame, with the old test. The table above gives LLVM 22 a head start, because it had lost the NDK's hardening (see below). A later run gave both `-fstack-protector-strong -D_FORTIFY_SOURCE=2` (**measured** on the emulator, six rounds in turn, load average 6 to 7):

| Android emulator       | JIT, all CPU | Median | Static, all CPU | Median | APK, JIT and static |
| ---------------------- | ------------ | ------ | --------------- | ------ | ------------------- |
| The NDK's clang        | 5,825        | 2.30   | 7,261           | 2.48   | 35.8, 45.6 MB       |
| (d) LTO of Hermes only | 5,438        | 2.11   | 5,592           | 2.39   | 36.4, 46.2 MB       |

The 7,261 is probably an outlier, so do not read a gain of 23% from it.

**In the kits:** (d) becomes the default of the release engine that we package, when the CI job that builds it installs a pinned LLVM 22. Local and dev builds may stay without LTO, and the build must say which kind it made. On a real iPhone, (d) is among the first things to run.

**Android uses the JIT, and iOS static code.** With the new test the JIT's median frame on Android is 14% shorter than static code's (2.1 and 2.5 ms), it takes 8% less CPU time, its APK is 10.7 MB smaller, and it links in 7 s instead of 67. Static code needs 23 MB less memory (156 and 179). On iOS, without a JIT, static code is 1.7 times as fast as bytecode. A real phone still has to confirm this: `test/phone.ts` compares the APKs over USB.

### Other compiler flags

(Old test.) Each row changes one thing in (d) above, for Hermes and for our own C. The numbers are the change of all CPU time and of the main thread's median frame (**measured**, the same 900 frames without a GPU, five runs of each in turn on Android and six on iOS, eight for the hardening; load average 4 to 7; every run has the same game state and texts). Medians of one build differ by 1 to 2% from round to round, so smaller changes say nothing.

| Change                                                        | Android, JIT | Android, static | iOS, static | Decision |
| ------------------------------------------------------------- | ------------ | --------------- | ----------- | -------- |
| `-O3` for the generated C and our C (Hermes has it)           | not measured | +1%, +3%        | 0%, 0%      | no       |
| `-march=armv8.2-a`                                            | +1%, +1%     | +2%, +5%        | -           | no       |
| 32-bit values in the heap (`HERMESVM_HEAP_HV_MODE`)           | +4%, +10%    | +5%, +12%       | -1%, +9%    | no       |
| `-fstack-protector-strong -D_FORTIFY_SOURCE=2`, as in the NDK | +4%, +3%     | +3%, +3%        | -           | no       |
| `-fstack-protector -D_FORTIFY_SOURCE=2`                       | -1%, +1%     | -2%, 0%         | default     | **yes**  |

- **Hardening:** the LTO build of Hermes does not use the NDK's file for CMake, so it had lost the stack protector and the checked string functions. [llvm.sh](llvm.sh) and [target.sh](experiments/target.sh) add them again. The plain form protects functions with character arrays, the strong one all with any array or an address taken. Clang has the plain form on for iOS by itself. The table of LTO above was measured before: its first row has the strong form and the others none, so about 3% of the gain of LLVM 22 came from that. The libraries also have read-only relocations and bind all symbols at the start.
- **Android 8 phones without armv8.2 stay supported,** because dropping them gains nothing here. The emulator runs on the Mac's processor, so it cannot judge `-mtune` for a phone's cores. That needs a real phone.
- **32-bit values** make numbers with a fraction objects of their own, and three.js is full of them. The JIT also calls a function for each element of an array then. START takes 14 ms more on iOS. But iOS needs 161 MB instead of 240, and Android has a third fewer collections with the same memory. So keep it in mind for an app whose limit is memory. A program with the wrong header does not link, because the VM's layout is in a symbol's name.
- **wgpu:** phones do not use the released wgpu-native, which has no LTO. The library with wgpu, Blitz and audio has `opt-level` 3, fat LTO and one codegen unit.
- `-ffast-math` stays off. Profile-guided optimization comes later.

### Size

| match-3d                        | Bytes                                       |
| ------------------------------- | ------------------------------------------- |
| JavaScript from Vite            | 940,293                                     |
| Hermes bytecode                 | 1,909,382 (768 KB with gzip)                |
| Machine code, `-Os`             | 8,665,112                                   |
| Program with the Hermes runtime | 12,316,712 (the runtime alone is 3,467,992) |

## 1. What deherm gives us

[deherm](https://github.com/ts-defold/deherm) builds Hermes and Static Hermes for Defold. All paths are in that repository. (**read**, at 97dce231)

Take:

| What                                                                                                                                                   | Where                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| One pinned Hermes commit, [4947871](https://github.com/meta/hermes/tree/4947871513667919bf2fe225134af3e3a1a3772c), for the compilers and every library | `upstream.lock`                                                                  |
| Library builds for iOS, its simulator, macOS, Android                                                                                                  | `toolchains/hermes/build-apple.sh`, `Dockerfile.android`                         |
| The host compilers, with one patch that they need                                                                                                      | `toolchains/hermes/build-host-compilers.sh`, `patches/pass-manager-vector.patch` |
| Published archives with checksums. The first experiments used them                                                                                     | `packages/toolchains/*.json`                                                     |
| Compiled units and bytecode in one runtime: units first, then the bundle                                                                               | `defold/defold_hermes/src/runtime.cpp`                                           |
| No finalizer thread through Java on Android (`ThreadRunner{}`), or Hermes stops the process                                                            | the same file. **Measured:** without either fix it stops                         |
| The list of what Hermes lacks                                                                                                                          | `packages/polyfills/compatibility.json`                                          |
| Debugger over the Chrome protocol, and reload                                                                                                          | `.agents/docs/decisions/development-loop-and-debugging.md`                       |

Leave: the Lua and Defold bindings, components, `ttsc` rules, resource reload, and the binding generator for Defold's headers.

deherm also tried types on a whole game. It does not compile that way, so its releases use untyped code with typed bindings (`research/static-hermes-application-typing-and-benchmark-plan.md`). My results agree.

## 2. How much of a real game compiles

All of match-3d does, after one change that the bundler makes: Hermes has no top-level `await`, so the bundle goes into an async function. (**measured**)
The bundle has no `eval`, `new Function`, dynamic `import()`, `WebAssembly` or `FinalizationRegistry`.

- Untyped code compiles to C that calls Hermes' runtime for most operations. It keeps JavaScript's behavior.
- Hermes does not support `with`, local `eval`, ES modules or `FinalizationRegistry` ([features](https://github.com/meta/hermes/blob/4947871513667919bf2fe225134af3e3a1a3772c/doc/Features.md)). The bundler already removes modules. It should reject the others with a clear message.
- Hermes has no WebAssembly. [Ours](#webassembly) compiles the page's modules when it builds the app.
- clang took 6 minutes for match-3d on the loaded Mac. Development builds should use bytecode, which takes seconds.

### Types

Hylo can add annotations to a closed calculation before the bundler erases types. [Opt in with a `.hermes.ts` module](../../../../docs/optimizer-package.md#typed-functions-on-static-hermes). The optimizer proves that numeric inputs keep every local numeric, adds the missing annotations and emits a checked function in a separate script. A typed parameter can receive a value with the wrong representation from ordinary JS. The script therefore takes `any` inputs and assigns them to checked `number` locals. The page uses a `typeof` guard and retains its original JS implementation.

The startup script uses `-typed -parse-ts` on [7f3a13b8](https://github.com/meta/hermes/commit/7f3a13b8c3437cf65285f60464002834027706fa). On 859a8cef the compiler fails to parse its own typed prelude with `-parse-ts`, so the older kit uses `-typed` with syntax shared by TypeScript and Flow. The rest of the page keeps ordinary JavaScript semantics.

**Mac arm64 measurements.** [Run the loop comparison](experiments/optimizer/typed-loop.sh) with `HERMES` pointing to a built macOS engine at 7f3a13b8. The example updates an accumulator parameter. It falls outside the existing pass for loops with a preceding local accumulator. Across six alternating process pairs, the median of nine timed samples per process after warmup fell from 85.5 to 19.5 ms for 5,000 calls. Every sample returned 5059089332.78125. Explicitly narrowing the three inputs in JS can achieve similar performance on this loop. See [the upstream optimizer report](https://github.com/meta/hermes/issues/2452). Small functions can cost more to dispatch than they save.

A separate rerun of the adapted matrix workload below used 4,680 objects, 120 frames per run and six processes per variant on 7f3a13b8. With Hylo's native fast paths in both variants, median main-thread CPU time per update fell from 4.355 to 2.825 ms. The instruction count fell from 42.755 to 21.145 million. Both produced hash `a16e0543`. This experiment uses manually adapted classes. The automatic scalar pass does not convert those classes. Neither experiment measures game FPS.

[experiments/typed](experiments/typed/run.sh) takes `updateMatrixWorld` and the vector, quaternion and matrix code below it from three.js 0.184, adds types, and compiles it. The TypeScript checker found 96 of 102 types. Six were written by hand. (**measured**, best ms)

| The same update code                             |      |
| ------------------------------------------------ | ---- |
| Hermes bytecode                                  | 4.08 |
| Static Hermes, no types                          | 2.29 |
| Static Hermes, types                             | 1.00 |
| Static Hermes, types, and sine and cosine from C | 0.69 |
| Node with its JIT                                | 0.39 |

All Hermes rows have identical bits.

**Why not type three.js itself.** Typed and untyped code live in one program, but a typed object is not a normal object to the untyped side. (all **measured**)

| Untyped code does this to a typed object               | Result                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `mesh.position.x = 3`                                  | Ignored, or an error in strict code. Typed fields are read-only from outside |
| `new Vector3()`                                        | Memory corruption. It needs a factory function                               |
| Adds a property                                        | Dropped, or an error                                                         |
| Changes the prototype                                  | Ignored                                                                      |
| Passes a plain object with the fields in another order | The values are swapped, with no error                                        |
| Passes a wrong value to a typed parameter              | Not checked: `NaN`, or wrong memory                                          |

Games do the first two all the time. So a typed `Vector3` cannot replace the one that a game uses. Generated setters and factories do not repair this: see below.

**What a wrong annotation does.** Inside typed code the compiler rejects a contradiction. It caught a wrong JSDoc type on the `z` of `Vector3.set`. A cast from `any` to a number is checked at run time. A cast from `any` to a class checks only that the value is an object, so a wrong class reads another field. `@types/three` therefore stays a hint. Exported functions must take `any` and check each value, including the class, before typed code sees it.

**What blocks types in three.js.** Counts of lines in its source (**measured**): 307 getters, setters and static getters, 220 `isX = true` flags, 382 fields that start as `null` or `undefined`, 42 `Object.assign`, 26 prototype assignments, 17 `this[...]`. Typed mode also rejects async methods, generators and a typed class that extends an untyped one.

**Where types pay off:** the C bindings. A call takes 4 ns from typed code and 5 to 18 ns from untyped code, and WebGPU makes thousands of calls a frame.

### How much can become static

[experiments/lower](experiments/lower/run.sh) answers this for a closed app, where the bundler sees the game and three.js together. Everything here is **measured** on macOS unless it says otherwise.

**1. Where the time goes.** The scene of 4,680 objects goes through `WebGPURenderer.render()` to a GPU that accepts every call and does nothing: 4,053 draw calls a frame.

| Share of the frame | Part                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| at most 15%        | Vectors, matrices, transforms and culling                                                                                                                                                           |
| the rest           | The renderer's work for each object: `RenderObjects.get`, `Bindings._update`, `NodeFrame.updateNode`, `NodeManager.updateGroup`, `NodeMaterialObserver.needsRenderUpdate`, sorting, uniform buffers |

By operation, before any change: 36% is property reads that miss Hermes' inline cache, 17% is calls (mostly `Map`, `WeakMap` and `Math`), and 23% is the compiled code itself. Hermes caches a property of the object or of its first prototype. It does not cache getters, deeper prototypes, missing properties, or a place that sees several classes. It also gives up on objects with more than 64 properties, and TSL puts 3,416 methods on `Node.prototype`.

**2. How much has a precise type.** The TypeScript checker reads the bundle with three.js' JSDoc ([coverage.mjs](experiments/lower/coverage.mjs)).

|                                                  | match-3d | The frame, by use |
| ------------------------------------------------ | -------- | ----------------- |
| Property reads that are `any`                    | 42%      | 32%               |
| Property reads that are vague in another way     | 2.6%     | 1.3%              |
| Functions with only precise reads and parameters | 45%      | 52% of calls      |
| Classes with only precise fields                 | 22%      |                   |

- Why a type is vague: the object is `any` already (69%), the property is not declared (14%), it is declared `any` or starts from `any` (9%), an object without a class (5%), a computed key (2%).
- `@types/three` adds almost nothing. It has a precise type for 238 of the 14,620 vague reads.
- **The types are not always true.** The frame ran 1,057 places with a precise type, and 4 of them got another kind of value. 18 parameters did too. For example, JSDoc says `WeakMap` in `NodeFrame`, and the value is a plain object. A compiler that trusts this reads the wrong memory.

**3. Can a class become typed when the app is closed?** No, for all five that were tried ([closed.mjs](experiments/lower/closed.mjs)).

|            | Proven uses | The same names on an unknown object | Passed to an untyped parameter | Also                                            |
| ---------- | ----------- | ----------------------------------- | ------------------------------ | ----------------------------------------------- |
| Vector3    | 1,490       | 2,114                               | 123                            | `isVector3` on the prototype, `vector[u]`       |
| Quaternion | 243         | 1,384                               | 8                              | a method replaced on each instance              |
| Matrix4    | 201         | 260                                 | 28                             | `isMatrix4` on the prototype                    |
| Euler      | 124         | 1,018                               | 1                              | a method replaced on each instance              |
| Object3D   | 1,635       | 826                                 | 111                            | 24 subclasses, `defineProperties`, `this[name]` |

The unknown uses could go through generated accessors ([boundary.flow](experiments/lower/boundary.flow)). That is slow, and not safe yet:

- An accessor takes about 22 ns, against 3.7 ns for a normal property. A factory takes 14 ns, against 11 ns for `new`.
- One forgotten write fails silently: `v.x = 9` leaves the old value.
- `instanceof` does not protect memory. `Object.create(Object.getPrototypeOf(v))` passes it and has no fields. A sound check must compare the hidden class.

**4. Which way wins.** Multiplying two matrices, in ns:

|                              | Elements in an array | `Float64Array` | 16 fields |
| ---------------------------- | -------------------- | -------------- | --------- |
| Untyped                      | 273                  | 394            | 126       |
| Untyped, with the fast paths | 123                  | 439            | 115       |
| Typed                        | 86                   | not possible   | 63        |
| Generated C with checks      | **41**               | 443            | 62        |
| Node with its JIT            | 20                   | 38             | 26        |

| Kind of code                                  | Use                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------- |
| Everything, and above all renderer code       | The fast paths. They need no types and no analysis                                      |
| Numeric methods (vectors, matrices, a game's) | Generated C with checks. It beats types and keeps normal objects                        |
| C bindings                                    | Types                                                                                   |
| Transforms in a typed array                   | Do not. Hermes calls its runtime for each element. Only C code that owns the loop gains |

**5. The prototype.** It starts from unmodified three.js, and the results have the same bits.

- [fast.h](../../../host/runtime/hermes/fast/fast.h) and [fast.cpp](../../../host/runtime/hermes/fast/fast.cpp) replace guarded property, array and call operations in the C that shermes writes. No change to Hermes is needed.
- [kernels.mjs](experiments/lower/kernels.mjs) found 22 methods that it can turn into C, such as `Matrix4.compose` and `Vector3.applyMatrix4`. It refuses methods with branches, calls, loops or a value returned.

| Best ms, macOS             | World matrices | `render()` |
| -------------------------- | -------------- | ---------- |
| Hermes bytecode            | 2.69           | 72.0       |
| Static Hermes              | 1.41           | 43.6       |
| Static Hermes, fast paths  | 0.78           | 34.6       |
| Static Hermes, and kernels | 0.70           | 35.0       |
| Node with its JIT          | 0.27           | 8.3        |
| Node without a JIT         | 4.43           | 69.0       |

| Best ms, Android emulator  | World matrices | `render()` |
| -------------------------- | -------------- | ---------- |
| Hermes bytecode            | 2.42           | 79.7       |
| Static Hermes              | 1.55           | 56.5       |
| Static Hermes, fast paths  | 0.83           | 44.5       |
| Static Hermes, and kernels | 0.82           | 46.9       |

Times in `render()` vary by a tenth between runs. The count of instructions does not: the fast paths remove 20% of them, and the kernels 0.4% more. The program grows from 10.9 to 13.4 MB.

**6. Soundness.** No type is trusted. Each shortcut checks what it needs, and otherwise the normal code runs.

| Shortcut         | It checks                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Property read    | The hidden class, which has the parent, and the name; no change in any prototype. Its cache is a weak root: a collection updates or drops each entry |
| Property write   | The hidden class. Neither the old nor the new value is a pointer, so the collector needs no notice                                                   |
| Array element    | An array, the index in range, the element exists. For a write: not frozen, and no pointers                                                           |
| Call             | The callee is a compiled function                                                                                                                    |
| Generated kernel | All of these, for every input and every place it writes, before the first write. Arrays that must differ do differ                                   |

[soundness.js](experiments/lower/soundness.js) runs 14,304 cases: every kernel with wrong values, missing, frozen, read-only and extra properties, getters, aliases, changed prototypes, proxies, classes whose memory is used again, objects that a collection moves, and values that a collection is marking. Bytecode, Static Hermes and the lowered program print the same results. Node differs in 31 of them, all about properties such as `-1` and `1.5` on typed arrays, which Hermes stores. As a check of the test, eight guards were removed one at a time. Seven removals change the results or crash. The eighth, the count for a dictionary among the prototypes, is a second check on something that Hermes already reports. On the December version, a cache that ignores collections crashes the test.

Numeric reads and strict numeric writes on attached, in-bounds `Float32Array` and `Float64Array` views use the VM’s element accessors. NaNs, external storage, nonnumeric values and unsupported receivers follow the original operation.

The [runtime test](../../../host/runtime/hermes/test/fast-runtime.sh) compares plain and optimized code in concurrent and replacement VMs, including throws, forced collections and prototype changes. Each VM owns its cache. GC visits weak entries and shutdown disables lookup. A thread without an installed cache takes the ordinary lookup path.

The header depends on private layouts. [kit.sh](kit.sh) checks the pinned revision and the per-target build stamp for the compiler, VM, defines and target configuration. It excludes tracked source edits, debugger builds, boxed doubles and compressed pointers. Rebuild older engine folders with [build-engine.sh](build-engine.sh) to create the stamp. Recheck the array layout, cell kinds, lifecycle test and differential corpus on every Hermes update. The historical timings above belong to their own workloads and engine versions.

**What Hylo's optimizer should provide.** (**inferred**, from reading `packages/core` and `packages/oracle-strada`)

1. **Fewer draw calls and less work for each.** Most of a frame is here. Static batching, instancing and skipped updates for objects that did not change are worth more than everything above together.
2. **More kernels.** Its `inline`, `loop-unroll` and `scratch-elision` passes would turn small calls into plain arithmetic, which the generator accepts. `Quaternion.setFromEuler` and `Euler._onChange` need branches, `Math` and one callback.
3. **Escape facts** (`analysis/escape.ts`, `summaries.ts`). A temporary vector that does not escape can live in C variables.
4. **Shape facts** (`shape-stabilization`, `field-state.ts`). Objects that get all fields in the constructor share one hidden class, which every cache here needs.
5. **Types as hints.** They choose what to try. They never remove a check.

### Hylo's optimizer on Hermes builds

Can the passes of `packages/core` make a Hermes build faster? (**measured** on macOS with [experiments/optimizer](experiments/optimizer/variant.sh)) match-3d draws the same 900 frames in every program, and the programs run in turn, seven rounds for each engine. "None, again" is the same program a second time, so it shows the noise.

**Measured again with the [new test](#old-test),** without passes and with all of them on the game and three.js, nine runs of each in turn on today's engine:

|                          | All frames, ms: none | None, again | All passes | Instructions: none, all |
| ------------------------ | -------------------- | ----------- | ---------- | ----------------------- |
| Static Hermes            | 3,646                | 3,573       | 3,634      | 87.1, 87.0 G            |
| Bytecode with the JIT    | 3,550                | 3,541       | 3,494      | 78.3, 78.4 G            |
| Bytecode without the JIT | 5,064                | 5,029       | 4,931      | 94.6, 94.8 G            |

The instructions, which hardly depend on the machine's load, are equal within 0.2%. So the answer is still none. The tables below are from the old test, which had no run with the JIT.

Three.js comes from its source files here, so that the rule for the node graph's folders works. Three of the eight passes change nothing in this game, with or without three.js: `command-buffer-sroa`, `loop-bound-cache` and `hoist-reuse`. `shape-stabilization` changes nothing in the game alone. `inline` and `scratch-elision` change the same places with three.js as without.

| Passes, and what they may change      | Changes | Static Hermes | Bytecode | Bun AOT |
| ------------------------------------- | ------- | ------------- | -------- | ------- |
| None: ms of all frames                |         | 3,953         | 5,306    | 2,075   |
| None, again                           |         | +0.1%         | -0.2%    | -0.5%   |
| All, game                             | 28      | +0.4%         | 0.0%     | +1.1%   |
| `scratch-elision`, game               | 3       | +0.7%         | -0.3%    | +1.6%   |
| `loop-unroll`, game                   | 10      | +0.4%         | -0.4%    | +1.3%   |
| `inline`, game                        | 7       | -0.1%         | -0.2%    | +1.3%   |
| `simplify`, game                      | 4       | 0.0%          | -0.2%    | +0.6%   |
| All, game and three.js                | 79      | +0.3%         | -0.3%    | +0.3%   |
| `shape-stabilization`, game and three | 2       | -0.3%         | -0.3%    | -0.9%   |
| `loop-unroll`, game and three.js      | 27      | +0.4%         | -0.5%    | -0.4%   |
| `simplify`, game and three.js         | 15      | +0.5%         | -0.2%    | -0.1%   |

In detail, without passes and with all of them on the game and three.js:

|                                    | Static Hermes          | Bytecode               | Bun AOT          |
| ---------------------------------- | ---------------------- | ---------------------- | ---------------- |
| Median, ms                         | 3.41, 3.39             | 4.94, 4.90             | 1.96, 1.99       |
| p95, ms                            | 6.67, 6.80             | 9.16, 9.23             | 3.75, 3.81       |
| p99, ms                            | 18.9, 19.0             | 17.5, 17.5             | 5.84, 5.76       |
| Worst frame, ms                    | 122, 124               | 128, 128               | 33.1, 33.2       |
| Processor time of the run, s       | 10.3, 10.3             | 11.7, 11.7             | 4.9, 4.9         |
| Peak memory, MB                    | 1,204, 1,200           | 1,206, 1,206           | 1,703, 1,680     |
| Collections, and MB allocated      | 1,206 and 4,789, equal | 1,206 and 4,789, equal | Not counted      |
| Program, or bytecode, MB           | 22.6, 22.7             | 4.42, 4.44             | 76.0, 76.1       |
| Seconds to bundle, then to compile | 0.8 + 42, 7.3 + 41     | 0.8 + 5, 7.3 + 5       | 0.8 + 1, 7.3 + 1 |

- **No pass gives a gain that differs from noise**, for any engine. Unrolling and inlining do no harm either: the code grows by 0.5% at most. The total of collections and allocations includes the test's own reading of three frames, which is the same in all.
- **The best combination is none.** No pass was a clear gain, so there was no set to take passes away from. I took the two best candidates, `shape-stabilization` and `loop-unroll` with three.js, and ran them and both together for nine more rounds. Static: -0.2%, +0.1%, +0.1%. Bytecode: +0.2%, -0.5%, 0.0%. Bun AOT: +1.4%, +2.1%, -0.2%. The same program a second time: 0.0%, -0.3%, -0.4%. Another program slowed some of these rounds, and the median for each frame leaves that out.
- **With the fast paths** of the section above: 3,539 ms without passes, +0.3% with all on the game, -0.6% with all on the game and three.js. There is no overlap and no extra gain. The fast paths themselves gain 10%.
- **All variants are correct here.** The state, the texts and the pixels of frames 10, 100 and 300 are equal in every variant and engine. No pass had to be left out.
- **Why so little:** the passes must prove that an object does not escape. In the hot files of three.js they mostly find that it is passed to a call, or that a loop's bound is not a constant. A frame's time is in the renderer's property reads and calls, which no pass changes.

**The n-body test, afresh.** 200,000 steps, median of seven runs, ms. Every program ends with the same bits.

|                                                                | Bytecode | Static Hermes | Bun AOT | Bun with its JIT |
| -------------------------------------------------------------- | -------- | ------------- | ------- | ---------------- |
| Vectors as object literals; `scratch-elision` removes 3        | 244, 245 | 112, 113      | 8, 8    | 11, 11           |
| Helper functions, and one vector that is filled field by field | 267, 244 | 131, 114      | 9, 8    | 11, 11           |

The old gain (442 to 207 ms) is gone for plain literals: this Hermes gives the same time without the pass, so it probably removes them itself. What remains is an object that starts empty and gets its fields one at a time. `scratch-elision` or `shape-stabilization` alone gives the whole gain there: 9% for bytecode and 13% for static code, in a loop that does nothing else.

**Native defaults.** The bundler chooses a list for the compiler that will run the game.

| Target          | Passes on | Scope | Why                                                                      |
| --------------- | --------- | ----- | ------------------------------------------------------------------------ |
| Static Hermes   | none      |       | -0.6% to +0.7% in the game, and the same program differs by 0.1% to 0.3% |
| Hermes bytecode | none      |       | -0.5% to 0.0%, and the same program differs by 0.2%                      |
| Bun AOT         | none      |       | -0.9% to +1.6%, and the same program differs by 0.5%                     |

This is one game. A game with much arithmetic of its own on objects that start empty could gain from `scratch-elision` on Hermes, so keep `--optimize game` as a choice. Measure again when a pass can prove more.

The [target pass table](../../../core/src/default-passes.ts) is empty for all three compilers. Bun JIT builds also leave the optimizer off by default. The Vite and Bun page builds add an optimizer plugin only when a pass has been selected. `--optimize none` skips the bundler's JavaScript passes. `--optimize game` and `--optimize all` select the standard pipeline and its module scope for any runtime.

Explicit `--optimize all` includes eligible three.js modules and leaves the published `build/three.webgpu*.js` intact because those bundles contain the effectful TSL graph. The separate three.js source graph lets the research harness measure renderer modules while excluding the `nodes` and `tsl` directories.

## 3. One host on Bun and Hermes: presets

[μBrowser's core](../../../ubrowser/core.ts) is a contract with no runtime in it: `Platform` is `raf`, `window`, `document`, `navigator`, `canvas`, `images` and `net`, with optional `input`, `audio`, `xml`, `video` and `wasm`. A **preset** is a module that you import to fill part of it. Presets are plain objects: spread them, or wrap one method with `override()`. Importing one never loads another.

The host does not follow this yet. It imports core by a relative path, and calls `bun:ffi`, `Bun` and `node:fs` directly.

**Proof.** [experiments/presets](experiments/presets/run.sh) has one game, one host and one table of C functions. The only difference between the two builds is `--conditions=bun,macos` or `--conditions=hermes,ios`. (**measured**)

|            | Bun on macOS                                                    | Static Hermes on iOS                                               |
| ---------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| Conditions | `bun`, `macos`                                                  | `hermes`, `ios`                                                    |
| Output     | `60 frames, Bun 1.5.0 on macOS, 1280x960, pixel 255 102 26 255` | `60 frames, Static Hermes on iOS, 1179x2556, pixel 255 102 26 255` |
| Drawn to   | A texture. macOS gives no frames to a hidden window             | The simulator's screen                                             |

The game uses `navigator.gpu`, `document.createElement("canvas")` and `requestAnimationFrame`. The host fills the contract, calls core's `install()`, and opens the window with the host's own `window.c`.

### The presets

Two axes. A build takes one of each.

| Runtime           | Supplies                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ubrowser/bun`    | Native calls through `bun:ffi`. `net`, timers, `performance`, app files, `print`, exit, and a loop that waits for promises |
| `ubrowser/hermes` | Native calls through generated externs. The same list, from C and small JavaScript shims                                   |

| System                               | Supplies                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `ubrowser/macos`, `windows`, `linux` | A window of any size, mouse and keyboard, the folders of the app, a loop that blocks on present       |
| `ubrowser/ios`                       | A window that fills the screen, touch, safe area, background and return, a loop from the display link |
| `ubrowser/android`                   | The same with Android's surface, back button and APK files                                            |

Each system also names its C files: the matching branch of `surface.c`, and on Apple systems the Metal shader cache. All systems use SDL, so `window.c`, input queues and `NativeWindow` stay shared. Later `ubrowser/tvos` adds focus and gamepads.

### Where the host's files go

| Now, in `packages/host`                                                                       | Becomes                                                                     |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `webgpu/ffi-pointer.ts`, `host-paths.ts`, `app-folders.ts`, `binding.ts`, `blitz-dom/quit.ts` | Bun preset. The folder names per system move to the system presets          |
| `webgpu/audio/provider.ts`                                                                    | Both. Hermes replaces a file of the package                                 |
| `webgpu/shader-cache.ts`, `shaders.m`, `audio/context.ts`, `audio-device.c`                   | macOS preset. iOS can reuse the shader cache                                |
| `webgpu/surface.c`                                                                            | One file for each system                                                    |
| `webgpu/host.ts`, `surface-context.ts`, `native-window.ts`, `keys.ts`, `async-pipelines.ts`   | Shared. Their C functions move to the table                                 |
| `blitz-dom/dom.ts`, `page.ts`, `media.ts`, `overlay.ts`, `gpu.ts`, `splash.ts`, `trace.ts`    | Shared. `Buffer`, `process` and `setImmediate` go behind the runtime preset |
| `dev.ts`, `record*.ts`, `css-support.ts`, the proofs                                          | Stay on Bun. They are tools, not part of an app                             |

### The native layer

One table declares every C function ([symbols.ts](experiments/presets/symbols.ts)):

```ts
export const symbols = {
  hylo_window_acquire: f(["ptr", "ptr"], "u32"),
  wgpuQueueSubmit: f(["ptr", "u64", "ptr"], "void"),
};
```

- The Bun preset passes it to `dlopen`.
- [externs.ts](experiments/presets/externs.ts) turns it into a typed unit with one `extern_c` for each row. Its functions take `any`, so Static Hermes checks what untyped code passes.
- TypeScript derives the types of the calls from it.

The window, Blitz and audio get one table each. wgpu-bun is a package with its own calls to `bun:ffi`: `dlopen`, `ptr`, `read`, `toArrayBuffer`, `CString` and one `JSCallback` for each signature. In a Hermes build the bundler resolves its `bun:ffi` to an adapter over the same generated functions, so wgpu-bun does not change. (**measured** with 29.1.0. Its Rust library for structs by value and callbacks is replaced by [wgpu-shim.c](../../../host/runtime/hermes/wgpu-shim.c))

|                     | Bun                                                | Static Hermes                                                                                     |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Pointer             | A number, or a `bigint` when a number is not exact | A number                                                                                          |
| Pointer in a struct | `setBigUint64`                                     | The same                                                                                          |
| String to C         | UTF-8 bytes with a zero at the end                 | The same                                                                                          |
| String from C       | `cstring`                                          | Copied by the generated function                                                                  |
| Buffer to C         | `ptr(view)`                                        | A native `ptr(view)`                                                                              |
| Memory from C       | `toArrayBuffer`                                    | An array buffer over the memory, made in C                                                        |
| Callback            | `JSCallback`                                       | One C function for each signature. A call from another thread waits in a queue for the next frame |
| Struct by value     | Not possible. A C shim                             | The same                                                                                          |

The first version kept the address in the bits of a double. The host and wgpu-bun do arithmetic with addresses and write them into structs, so the preset uses ordinary numbers, as Bun does. Every address of iOS fits. Android's heap addresses have a tag in the top byte, such as `0xb4000077e2475740`, and do not fit, so the preset turns the tags off with `mallopt` when it starts. [Google plans to remove the manifest's way to do it](https://source.android.com/docs/security/test/tagged-pointers). If `mallopt` goes too, an address needs a `bigint` there, as in Bun.

[pointers.ts](../../../host/runtime/hermes/test/pointers.ts) shows it in an app on the emulator (**measured**):

| Memory                               | With tags on in the manifest                                                                  | With `allowNativeHeapPointerTagging="false"` |
| ------------------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Allocated before the preset starts   | Has the tag `0xb4`. A C call that returns it and `read.ptr` throw an error. Neither rounds it | No tag. The address is exact                 |
| Allocated later, 2,000 times         | Exact                                                                                         | Exact                                        |
| The bytes of typed arrays up to 2 MB | Exact                                                                                         | Exact                                        |

The app's manifest needs the setting: SDL and Java allocate before the preset starts.

A u64 crosses as a double in a generated C function. As a `c_ptr`, the value with every bit set, which WebGPU uses for "the whole size", throws in Hermes.

A pointer to a typed array is valid only while the array lives and does not move. Hermes [allocates the bytes of an array buffer](https://github.com/meta/hermes/blob/4947871513667919bf2fe225134af3e3a1a3772c/lib/VM/JSArrayBuffer.cpp#L249) outside its moving heap, so the array only has to stay referenced (**read**).

### How the build picks them

Shared files import `#runtime` and `#system`. The host's `package.json` maps them by condition:

```json
"imports": {
  "#runtime": { "hermes": "./runtime/hermes.ts", "bun": "./runtime/bun.ts" },
  "#system": { "ios": "./system/ios.ts", "macos": "./system/macos.ts" }
}
```

The bundler adds the conditions from the target that it builds, for example `hermes` and `ios`. Vite, Bun and TypeScript all support conditions. A program that wants a preset by hand imports `ubrowser/bun` or `ubrowser/macos`. Both ways reach the same files.

The build should fail if the output names another preset's parts. The experiment counts them: the Hermes bundle has no `bun:ffi` and no `Bun.`, and the Bun bundle has none of Hermes' names. (**measured**)

### Order of the changes on release

Each step is one pull request, and the macOS, Windows and Linux apps work after it. The test for each is what CI has now: build match-3d on all three and compare the frames.

1. Export core as `ubrowser/core` to the host, and replace the relative imports.
2. Add the native layer with the Bun preset only. Move the window's functions into the first table.
3. Make pointers opaque in shared files. `asPointer` goes away.
4. Move Blitz, shader cache and audio to tables, one at a time.
5. Put files, exit, timers and `Buffer` behind the runtime preset. A lint rule then forbids `bun:ffi`, `Bun` and `node:` in shared files.
6. Split the system parts, and let the bundler pass the conditions. Check that each output has only its own presets.
7. Move the frame loop out of `page.ts` into the system presets.
8. Add the Hermes and iOS presets. Nothing on the desktop changes.

## 4. Libraries

|                      | iOS device and simulator                                                                                  | Android arm64                                               | tvOS                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hermes               | Archives exist. Static                                                                                    | Archives exist. Static, with Unicode tables                 | [Hermes' script](https://github.com/meta/hermes/blob/4947871513667919bf2fe225134af3e3a1a3772c/utils/build-apple-framework.sh) has the target. Not built |
| SDL 3.4.22           | [Release](https://github.com/libsdl-org/SDL/releases/tag/release-3.4.22) framework. About 4 MB in the app | Release archive for Gradle                                  | In the same framework                                                                                                                                   |
| wgpu-native 29.0.1.1 | [Release](https://github.com/gfx-rs/wgpu-native/releases/tag/v29.0.1.1), static                           | Release                                                     | Not released. Build from source                                                                                                                         |
| wgpu-bun's shim      | Build it                                                                                                  | Build it                                                    | Build it                                                                                                                                                |
| Blitz                | The library compiles for the simulator without changes: 20.3 MB dynamic, stripped (**measured**, not run) | It also compiles: 22.1 MB, stripped (**measured**, not run) | Not tried                                                                                                                                               |
| Audio                | See below                                                                                                 | See below                                                   | See below                                                                                                                                               |

iOS takes a library as a `.framework` in `Frameworks/` or linked in. Link everything except SDL statically. (**measured** in D for Hermes and wgpu-native)

**Audio.** The desktop uses node-web-audio-api 2.3.0, a Node-API addon over the Rust crate [web-audio-api](https://github.com/orottier/web-audio-api-rs) 1.8. It ships no iOS or Android build.

| Option                                                                                       | What it needs                                                                                                                                                                                         | For and against                                                                                                                                     |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. The crate behind our own C functions** (recommended)                                    | A Rust library with a C function for each kind of call, one more table of symbols, and Web Audio's classes in JavaScript                                                                              | The same sound as on the desktop. 3.7 MB for the simulator, 4.0 MB for Android, stripped. The classes are the ones of node-web-audio-api, unchanged |
| 2. node-web-audio-api with Hermes' Node-API                                                  | A build of Hermes with [Node-API](https://github.com/meta/hermes/blob/4947871513667919bf2fe225134af3e3a1a3772c/API/napi/COMPATIBILITY.md), which deherm's archives leave out, and the addon linked in | Its JavaScript classes stay. It adds a second way to call C, and its napi crate and event loop must work without Node. Not tried                    |
| 3. [react-native-audio-api](https://github.com/software-mansion/react-native-audio-api), MIT | Its C++ core, taken out of React Native                                                                                                                                                               | It has iOS and Android output, and it uses JSI as Hermes does. Another engine than the desktop's, so other sound. Not tried                         |
| 4. SDL's audio, or [miniaudio](https://github.com/mackron/miniaudio)                         | Our own graph of nodes on top                                                                                                                                                                         | Playback only. All of Web Audio would be our work                                                                                                   |

Option 1 is in the preset now, in [audio/](../../../host/runtime/hermes/audio). node-web-audio-api's own JavaScript runs unchanged, and one file, [native.ts](../../../host/runtime/hermes/audio/native.ts), takes the place of its `load-native.js`. It makes the package's native classes from [37 C functions](../../../host/runtime/hermes/audio/src/lib.rs) over the crate. So the checks, the errors and the defaults are the desktop's, and a new version of the package needs work only where its native classes change.

[audio.sh](../../../host/runtime/hermes/test/audio.sh) renders match-3d's nine sounds and one or more scenes for each kind of node, once in Bun with the desktop's library and once in Hermes (**measured**):

- On macOS all 78 channels are equal in every sample.
- On the Android emulator 39 are equal, and the others differ by at most -123 dB.
- 29 wrong uses give the same error with the same text. The events, the decoder and a live context without a device behave the same too.
- A second of sound takes at most 12 ms on macOS and 15 ms on the emulator, with the HRTF panner.
- Off line, `ScriptProcessorNode` is silent on the desktop, because its script comes too late. The preset waits for the script, and its samples are right.

**Background.** The sound stops before the app leaves the screen, and goes on after the return. In the 10 round trips of background.sh the clock ran for at most 0.04 s meanwhile. This run used Android's real output through cpal, in an emulator whose sound goes nowhere (`-no-audio`). It found an error of the crate: `resume()` on a context that is still starting makes Android refuse, and then the context can never stop. Games call `resume()` at once, so the library now waits for the start. Nobody has listened to a phone yet.

Not there:

- `AudioWorklet`, which needs workers, and the microphone. Both fail with a reason.
- `setSinkId` and `renderCapacity`.
- On iOS the library compiles, and has not run. The category is "ambient": the mute switch silences the game, and other apps' music goes on. Calls that interrupt the sound are not handled.
- cpal is Apache-2.0, and the decoder Symphonia is MPL-2.0. [NOTICES.md](../../../host/runtime/hermes/NOTICES.md) has them, and the smaller crates are in each app's `licenses.txt`.

**Android page size.** Google Play needs 16 KB alignment, and [refuses updates without it from 1 February 2027](https://developer.android.com/guide/practices/page-sizes). NDK 28 does it by default. Check the prebuilt libraries in the build.

### Does Android need Hermes?

Today, yes. (**measured** with Bun 1.5.0)

- `--target=bun-linux-arm64-android` compiles and runs, with a JIT, `bun:ffi` and callbacks.
- `--aot` answers: "--aot can't cross-compile. It only builds for the platform it runs on".
- The output is an executable of 149 MB (76 MB with gzip), or 89 MB (40 MB) with `--trim`.
- It exports no `main`, and there is no library to load. SDL's window belongs to a [Java activity](https://github.com/libsdl-org/SDL/blob/main/docs/README-android.md) that loads the game as a library. A second process would have no window. (the last point is **inferred**)

So Android uses Hermes. Its build turns off a JIT for arm64 (`HERMESVM_ALLOW_JIT`) that Android would allow. Measure it in phase 7: it could close part of the gap to Bun.

For iOS, [Bun's request](https://github.com/oven-sh/bun/issues/21237) is open, and a [community fork](https://github.com/dannote/bun/tree/ios-port) says it runs without a JIT. By the table above that is slower than Static Hermes.

## 5. What Hermes lacks

Hermes has promises, async functions, typed arrays, `Proxy`, `BigInt`, `Map`, `WeakRef`, `FinalizationRegistry`, `queueMicrotask`, `TextEncoder`, `TextDecoder`, `atob` and `btoa`. (**measured**) Its compiler refuses async generators, `using` and `import.meta`. The build translates the first two for phones, with esbuild, and only in files that have them. An error and a trace still name the place in the source file.

[packages/host/runtime/hermes](../../../host/runtime/hermes) adds the rest:

| Added                                                                        | With                                                                                                                                        |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Timers, `performance`, `console`, `structuredClone`, `Blob`, `File`          | Our own JavaScript                                                                                                                          |
| `requestAnimationFrame`                                                      | μBrowser's `makeRaf`                                                                                                                        |
| `EventTarget`, `Event`, `AbortController`                                    | [event-target-shim](https://github.com/mysticatea/event-target-shim), MIT, and our own                                                      |
| `URL`, `URLSearchParams`                                                     | [Ada](https://github.com/ada-url/ada), MIT or Apache                                                                                        |
| `Headers`, `Request`, `Response`, `FormData`, `fetch` of the app's own files | Our own JavaScript and C++                                                                                                                  |
| `fetch` of an `https:` address                                               | The system's HTTP client, NSURLSession or HttpsURLConnection. See [The network](#the-network)                                               |
| Streams, with `response.body` and `blob.stream()`                            | Our own JavaScript, after the [Streams Standard](https://streams.spec.whatwg.org). A reader with its own buffer (`mode: "byob"`) is missing |
| `localStorage`                                                               | The host's `browser-state.ts`, unchanged, over file functions in C++. It passes two runs of the app on macOS and Android                    |
| `crypto.getRandomValues`, `crypto.randomUUID`                                | The system's generator, `arc4random_buf`                                                                                                    |
| `Intl`, `toLocaleString`, `localeCompare`                                    | Hermes' own, over Foundation or Java's ICU, with our corrections. See [Languages](#languages)                                               |
| Files inside an APK                                                          | `file:///android_asset/...`, through Android's asset manager                                                                                |
| `Image`, `createImageBitmap` for PNG, JPEG, GIF and BMP                      | [stb_image](https://github.com/nothings/stb), public domain or MIT                                                                          |

[NOTICES.md](../../../host/runtime/hermes/NOTICES.md) has the licenses.

One test file prints the same 34 lines in Bun, in Hermes on macOS and in Hermes on Android. Of 5,041 cases of the Web Platform Tests, Hermes passes 4,681 and Bun 4,653. The cases that only Hermes fails need `SharedArrayBuffer`, a stream reader with its own buffer, resizable buffers or the Big5 encoding, or check details of `Event` and `Headers`. (**measured**. The Web Platform Tests ran on macOS only, and nothing ran on iOS)

### Languages

Hermes has an `Intl` of its own with `NumberFormat`, `DateTimeFormat`, `Collator` and `getCanonicalLocales`. It asks the system: Foundation on iOS, and ICU through Java on Android, so the app carries no language data. [intl.ts](../../../host/runtime/hermes/apis/intl.ts) and [intl-numbers.ts](../../../host/runtime/hermes/apis/intl-numbers.ts) correct what differs from Chrome: how halves round, signs, digits of a `BigInt`, `notation`, the parts of a number, and the user's own language as the default. They also keep the formatters that `toLocaleString` and `localeCompare` need, because making one is slow.

[intl.sh](../../../host/runtime/hermes/test/intl.sh) prints 145 results in Chrome and on Hermes, and compares them:

|                                                         | iOS simulator | Android emulator |
| ------------------------------------------------------- | ------------- | ---------------- |
| Lines as in Chrome, the phone in English                | 139 of 145    | 139 of 145       |
| The same, the phone set to German, before `PluralRules` | 103 of 110    | 103 of 110       |
| New `NumberFormat`, with new options                    | 45 µs         | 452 µs           |
| New `NumberFormat` in a frame, and `format`             | 3.0 µs        | 17 µs            |
| New `DateTimeFormat` in a frame, and `format`           | 2.5 µs        | 6.2 µs           |
| `format`                                                | 0.7 µs        | 2.2 µs           |
| `toLocaleString`                                        | 0.8 µs        | 2.4 µs           |
| `toLocaleDateString`                                    | 1.3 µs        | 3.7 µs           |
| New `PluralRules` in a frame, and `select`              | 10 µs         | 40 µs            |
| `select`                                                | 3.7 µs        | 12 µs            |
| Sort 1,000 names with `localeCompare`                   | 3.6 ms        | 6.9 ms           |
| Larger app                                              | 171 KB        | 43 KB            |

(**measured**, bytecode, one run of each.) The start of a small page did not change on Android: 233 ms with it and 241 without, medians of seven starts in turn. The first use of each class costs more: a page that used seven of these calls once took 23 ms for them on iOS and 27 ms on Android. Workers have the same `Intl`.

Games often make a formatter in each frame. The system's formatters are kept by locale and options, so only the first one is slow.

Four of the six different lines are classes that Hermes does not have, and one is the list of classes. The other two differ by system:

- Apple: `¥` in place of `￥` for yen in Japanese, and no long form of compact numbers, so `1.2M` and not `1.2 million`. A warning says so.
- Android: `US Dollar 1,234,567.80` for `currencyDisplay: "name"`, and no `fractionalSecondDigits`.

**`PluralRules`.** [intl-plural.ts](../../../host/runtime/hermes/apis/intl-plural.ts) asks the system for the category of a number: Android's ICU, and on Apple's systems Foundation, which picks a text of a `.stringsdict` that the app writes for the language. Apple has no answer for ordinals (1st, 2nd), so a table has them, with 25 rules for all languages. The script is 3.6 KB in the app, 1.7 KB of it compressed. An iOS app grows by 37 KB, and an APK by nothing that shows after its padding.

- On both phones the lines of 26 languages are as in Chrome. [plural.mjs](../../../host/runtime/hermes/test/plural.mjs) compares 1.46 million numbers in all languages of Node with its ICU, and finds no difference. There Node's own rules stand in for the system's, so it tests our table and our care for shown digits, not the phones.
- Neither system can be told that a number shows zeros at its end, as 1.10 with `minimumFractionDigits: 2`. For twelve languages, such as Croatian and Latvian, that can change the category. Then the console warns once, with the language.

### What `hylo check` needs to know

`missing-apis.ts` has one list for the desktop, and it recommends `Worker` and `WebSocket`. Both work on Hermes, but only with `wss:` addresses. A list for a Hermes target needs the desktop's entries with other advice, and these:

| API                                                                                              | On Hermes                                                                                                 |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `SharedWorker`                                                                                   | Throws. An app has one page, so use a `Worker`                                                            |
| `XMLHttpRequest`                                                                                 | Throws. `fetch` works                                                                                     |
| `fetch` of an `http:` address                                                                    | Rejects. An app gets only `https:` addresses                                                              |
| A WebAssembly module that the build did not find, or one with threads                            | Throws. The build finds files and base64, so Draco, Basis and Rapier run                                  |
| `Intl.RelativeTimeFormat`, `ListFormat`, `DisplayNames`, `Locale`, `Segmenter`, `DurationFormat` | `undefined`, so that libraries can test for them. The build names the places that use them without a test |
| `SharedArrayBuffer`, `Atomics`                                                                   | `undefined`. The build names the places that use them without a test                                      |
| `crypto.subtle`                                                                                  | `undefined`                                                                                               |
| Resizable array buffers, `TextDecoder` for East Asian text                                       | Not in Hermes                                                                                             |
| WebP and AVIF images                                                                             | Rejects with the format. The build can convert them                                                       |

A script that Bun's or Vite's build fills with copies of Node's modules also fails to compile, so [bundle.ts](../../../host/runtime/hermes/bundle.ts) refuses a `node:` import that the preset does not cover.

### A phone's page

[bundle.ts](../../../host/runtime/hermes/bundle.ts) with `HYLO_FOR=phone` takes three modules from [phone/](../../../host/runtime/hermes/phone) in place of the host's: `page.ts`, `host.ts` and `browser-state.ts`. Each one wraps the module that it replaces, so the desktop's files did not change. [window-phone.c](../../../host/runtime/hermes/window-phone.c) does the same for `window.c`.

**Touch.** SDL's fingers become `pointerover` to `pointerleave`, `touchstart` to `touchcancel`, pointer capture, and after a tap the mouse events and `click`. As in Chrome, the browser takes a drag that `touch-action` allows, in any direction and also when nothing scrolls: the page gets `pointercancel` for each finger, no `pointerup` and no activation, and its touch events go on. So a game that follows a finger with pointer events must set `touch-action: none` on that element. A sideways drag moves a slider, without mouse events or focus. In the open list of a select, a drag scrolls and a tap chooses; the page hears only `input` and `change`. The list's rows are as high as with a mouse, 1.5 lines, which is small for a finger. On a phone they should be 44 points. [touch-run.ts](../../../host/runtime/hermes/test/touch-run.ts) moves fingers on the emulator's touch screen and in Chrome with its touch emulation, and compares each event with its fields: 13 cases, one with two fingers and five at the edges of the screen, all the same. The edges were checked with the three-button bar and with gesture navigation. Two differences are left out of the comparison. Chrome puts `pointercancel` at 0, 0, and its `click` has `isPrimary: false`. A real phone's Chrome also holds back the first small moves of a finger. The preset does not.

**Text fields.** Blitz edits the text, as on the desktop, and [keyboard.ts](../../../host/runtime/hermes/phone/keyboard.ts) opens the system's keyboard for the field that has the focus. `inputmode` and `type` choose its kind. The page moves up when the keyboard would cover the field, and back when it closes. A tap on the field opens the keyboard again after the player closed it. `visualViewport` is the part of the page above the keyboard, and one `resize` event comes when the keyboard is open or closed, not one for each step of its movement (seen on both systems, with a line at the edge that `visualViewport` gives).

- The 44 input cases of `blitz-dom` give the same result as Chrome on Hermes on macOS ([input.sh](../../../host/runtime/hermes/test/input.sh)).
- [fields.ts](../../../host/runtime/hermes/test/fields.ts) was used with the system's touches and on-screen keys on the emulator and in the iOS Simulator. A tap places the caret, two taps select the word with one `dblclick`, and a drag neither types nor clicks.
- Not tested: input methods that compose text, such as Japanese, the keyboard's suggestions, and a paste from the system's menu.

**Full screen.** The status and navigation bars are hidden, as in most games. A swipe from the top or the bottom shows them over the page for a few seconds, and the page keeps its size. They are hidden again after a return from the background, after the notification shade and after another app's dialog, which [bars.sh](../../../host/runtime/hermes/test/bars.sh) checks. An app that wants the bars asks for them with `"display": "standalone"` in its web app manifest. `minimal-ui` and `browser` do the same. `fullscreen`, a manifest without `display` and no manifest mean hidden. [manifest.ts](../../../host/runtime/hermes/phone/manifest.ts) reads it in the build, so the bundler has to call `displayOf` and give the result to `openPage`. `matchMedia("(display-mode: …)")` agrees with it.

- Android explains the full screen once to each user, in front of the first app that has it. The tests turn this notice off on the emulator.
- On iOS the status bar is hidden, and the system's gestures are deferred at every edge: the first swipe from the top shows a handle, and the first from the bottom lights up the home indicator. With an indicator that hides itself, iOS 27 left the game at the first swipe from the bottom, so it is only dimmed. The bundler should also write `UIStatusBarHidden` into `Info.plist`, for the launch screen.
- An app with bars starts without them on Android and shows them when its page has loaded.

**Safe area.** The camera cutout is a safe area, and hidden bars are not. With `viewport-fit=cover` the page goes under the cutout, and `env(safe-area-inset-*)` says how far. Without it the page is clear of the cutout, and the page's `theme-color` fills the area beside it. When the bars are visible, the status bar never covers the page, and the navigation bar counts as an inset. Android's simulated tall cutout gave a top inset of 48 points with `cover`, and a page that starts 48 points lower without it. Stylo parses `env()` but always gives 0 there, so `phone/page.ts` turns it into CSS variables. A setting of Stylo's device would be better, and needs a function in `src/lib.rs`.

A page can ask for `viewport-fit=cover` and then forget the inset at the top, as match-3d does: its score lies under the iPhone's cutout. The build should say so, and [safe-area.ts](../../../host/runtime/hermes/phone/safe-area.ts) has the test, `safeAreaWarning(html, scripts)`. `openPage` has the option `safeArea: true`, which keeps such a page clear of the cutout without a change to the game. Proposal for the bundler: `native({ safeArea: true })` and `--safe-area`, both off by default, and the warning in `hylo build` and `hylo check`.

**Background.** The page gets `blur`, `pagehide` and `visibilitychange`, `localStorage` is written, and the surface is released. The program then waits inside SDL. After the return it makes a new surface, and the page gets `visibilitychange`, `pageshow` and `focus`. Three things were wrong at first, and only runs on Android showed them:

- SDL does not queue the events of the app's life. Only an event watch sees them.
- `window.c` polls until no event is left, and SDL's second call then waits for the return. The page must know before that.
- Android takes the window when `surfaceDestroyed` returns, and wgpu-native ends the program when it configures a surface without a window. [HyloActivity.java](../../../host/runtime/hermes/android/HyloActivity.java) waits there until the surface is released, for one second at most.

[background.sh](../../../host/runtime/hermes/test/background.sh) sent match-3d away and back 10 times: no frame and at most 0.01 s of processor time in 2 s of background, and every picture after a return showed the game. After the last one it ended the app, and the last write to `localStorage` was there at the next start.

[play-touch.ts](../../../host/runtime/hermes/test/play-touch.ts) plays the game with the system's touches, and [record.sh](../../../host/runtime/hermes/test/record.sh) records the screen meanwhile. [apk-run.sh](../../../host/runtime/hermes/test/apk-run.sh) fails when the app is not in front before and after a screenshot, or when the picture is the launcher's. Earlier pictures were taken after the app had ended, and showed the launcher.

**Workers.** A page's workers are threads with a Hermes of their own, compiled into the app, and three.js's Draco and KTX2 loaders work in them without a change. [workers/DESIGN.md](../../../host/workers/DESIGN.md) has the build steps and the measurements on both phones. While a page waits for the display's next tick, its loop runs timers and the workers' messages.

**Frames that miss their tick.** A build with `-DHYLO_MEASURE` prints a line `PACE` with the tick of each frame, how late it started, and the time in the page's work. For match-3d with its splash page, 12 s of play, load average 4 to 6 (**measured**, two runs on iOS and three on Android):

|                                                    | iOS Simulator | Android emulator, with the JIT |
| -------------------------------------------------- | ------------- | ------------------------------ |
| Frames in a second                                 | 59.2 to 59.3  | 58.1 to 58.2                   |
| A page that only clears the screen                 | 60            | 60                             |
| Start of a frame after its tick, median            | 0.25 ms       | 0.27 ms                        |
| The game's own function, median                    | 3.4 ms        | 2.9 ms                         |
| The page's work with its WebGPU calls, median, p95 | 4.2, 10 ms    | 4.8, 12.2 ms                   |
| Ticks missed after a frame that ended in time      | 0 in play     | 0                              |
| Ticks missed after a frame that took too long      | 10 to 11      | 18 to 19                       |

About seven of the missed ticks are START.

Before this, Android had 52 frames in a second. `gpu-queue.c` followed only the first device of the app. Since the splash page has a device, that was the wrong one, so each of the game's 200 writes in a frame went to wgpu by itself. The game's function took 11.4 ms in the emulator and 7.2 ms in the simulator. Now the file follows every device, and a measuring build prints `QUEUE` with the number of calls that were not combined: one in a run.

**The desktop has the same cost.** Under Bun on macOS match-3d writes 170 small buffers and submits 15 times in a frame, each by itself. A trial library put `gpu-queue.c` in front of wgpu, and nothing else changed (**measured**, the 900 scripted frames without a window, five runs of each in turn, load average 6, the same pixels):

|                                 | One by one | Combined |
| ------------------------------- | ---------- | -------- |
| Writes, in a frame              | 0.67 ms    | 0.13 ms  |
| Submits, in a frame             | 0.32 ms    | 0.20 ms  |
| The page's own function, median | 2.12 ms    | 1.72 ms  |
| The same, 95th                  | 3.73 ms    | 2.83 ms  |
| The whole program               | 5.52 s     | 5.26 s   |

The trial again with the [new test's](#old-test) indexed checksum, seven runs in turn: the page's function takes 2.04 ms at the median and not 2.40 (2.38 with the same library a second time), and 3.29 at the 95th percentile and not 3.94. The processor time of all threads did not fall (7.6 s, against 6.9 and 7.1).

The combined commands go to the driver after the page's function, so the program as a whole gains 0.3 ms in a frame, not 0.4. The desktop does not use this. It is a proposal.

**What the splash page costs.** (**measured** with match-3d and 54 recorded pipelines, 18 of them from an old recording without multisampling, shaders cold, load average 3 to 6)

- **Memory: 198 MB on Android, against 180 without it.** It was 412. Android's allocator named the owner of the difference: 54 buffers of 4.7 MB in the emulator's own Vulkan driver, which keeps one for every thread that ever called it. `window.c` starts a thread for each pipeline. On phones [window-phone.c](../../../host/runtime/hermes/window-phone.c) now gives these jobs to a few threads that stay. The splash page's own device was freed all along. A phone's driver may never have had this cost.
- **Time to the game's first picture, on the emulator, in ms:** the pipelines 3,360, on the two threads that its two cores allow; the page's script 330; the first frames 260, of which 105 load textures; the splash page's end 170. On the iOS Simulator the pipelines take 1,900 to 2,000, the script 370, the first frames 210 and the end 150.
- **Some pipelines can wait.** If an entry of a recording has `later: true`, the splash page does not wait for it. Threads make it while the page's script runs, two at a time and after all other work ([made-pipelines.ts](../../../host/runtime/hermes/phone/made-pipelines.ts)). A page that asks for one that still waits makes it at once, and one that a thread has is waited for. match-3d's recording for the current release has 36 pipelines. A trial of the recorder marks the 8 that the game first makes after the player's first press. Medians, shaders cold, load average 2 to 4 (**measured**, ten runs of each on iOS after the one that follows the installation, eight on Android):

|                                                      | All before | 8 later |
| ---------------------------------------------------- | ---------- | ------- |
| Game visible, iOS                                    | 2.48 s     | 2.16 s  |
| Game visible, Android                                | 3.53 s     | 3.39 s  |
| Longest frame in 2 s, START pressed after 0.5 s, iOS | 116 ms     | 113 ms  |
| The same on Android                                  | 132 ms     | 129 ms  |
| Longest frame in 2 s, START pressed after 1.5 s, iOS | 117 ms     | 114 ms  |
| The same on Android                                  | 131 ms     | 128 ms  |

The longest frame is START's in every run, from one picture to the next. The mark is not in a release yet. Two mistakes of the preset hid most of this at first. All later pipelines started together, so the page's own waited behind them in Metal's compiler, and START took 250 to 640 ms. And `setImmediate` gave each caller a frame of the display for itself, so the splash page, which always waits for the next frame, kept `precachePipelines` out for up to 1.5 s. That also happened without the marks.

- On iOS the first ones stay on the splash page's device. On the page's device they were not faster: medians of 3.1 and 3.7 s in 16 rounds each.
- **The first start after an installation on iOS** showed black for 1.6 s. Metal compiles shaders for 1.6 s, 0.9 s of it for Blitz's own (**measured** with samples of the process), and iOS has removed its launch screen by then. An app with workers has the same gap, and the workers have no part in it. A plain window in the splash page's color fills that time now. Later starts need 0.15 s. The launch screen itself is the system's white or black until `hylo build` gives it a color (see below). A later idea, to be measured on a real iPhone first: ship Blitz's own shaders compiled, as a `metallib`.

**Pages at the edges.** [probe.sh](../../../host/runtime/hermes/test/probe.sh) paints pages with extreme CSS, damaged SVG and damaged, colored and variable fonts in one app. All 645 pass in the simulator, and 779 on the emulator, where there is a variable font (**measured**, about a minute each). One limit is left: more than about 800 layers in each other (opacity, filters), or about as many elements with a blend mode in one page, need more command buffers for one picture than wgpu allows on Metal. The app then loses its GPU device. 6,000 fades beside each other work.

**iOS.** All of this runs in the simulator of an iPhone 17 with iOS 27.2 (**measured**):

- The app is one executable. Hermes, SDL, wgpu, Blitz and Web Audio are linked into it, and it loads only libraries of the system. [ios.sh](../../../host/runtime/hermes/test/ios.sh) fails if that changes. It has 41 MB without local symbols, and 17 MB as a ZIP file.
- The page has 402 x 874 points with insets of 62 at the top and 34 at the bottom.
- [ios-touch.sh](../../../host/runtime/hermes/test/ios-touch.sh) plays match-3d with the touches of an Apple UI test and records the screen: 35 touches, 3 matches.
- [ios-background.sh](../../../host/runtime/hermes/test/ios-background.sh) sent the game away and back four times: no frame, no sound and at most 0.07 s of processor time in 2 s, and the last write to `localStorage` survived the end of the app.
- The sound went to the device through a gain of 0, so that nobody heard it. Its clock ran, and the signal before the gain reached 0.39.
- WebAssembly gives the same 98 and 13 lines as Bun. iOS checks each access to memory: 10 million loop steps take 10 ms, and a step of Rapier with 500 boxes 1.6 to 2.0 ms.
- Frames 10, 100 and 300 of the scripted game have the same state and texts as on Android. At most 26 of 256,000 pixels differ from the Mac's by more than 8. Android's emulator differs from the Mac in 713 to 6,454.
- The differences on Android are text, and what the height of a line moves: 3,986 pixels in the menu and about 585 in play with today's fonts, and none in the 3D scene. Each system has its own fonts, and with one font for both 1,736 and 135 are left. In the menu those come from the arrows, which that font lacks. In play all boxes are equal, and only the edges of letters differ: Blitz draws text bolder and without hinting on Apple's systems, and hints it on the others. This was read in the code, not proven by a build without it.

Three things were wrong in the first run. SDL's Metal view is in the window only after the window shows, so the first size was 0. SDL's touches are relative to that view, not to the window. And a Metal layer in the simulator does not wait for the display, so the page ran at up to 146 frames in a second. A display link paces it now.

**`location.reload()`.** The page ends, and starts again in the same program: `hylo_start` returns after the script's task, native code gets back what the page still had, and `main.c` calls it again. `sessionStorage` and `localStorage` stay. The splash covers the time between the two, and the touches of that time go to the new page. A page with a model, a sound, a worker, a timer and a request in progress reloaded itself 50 times (**measured**, release). On iOS the request was still connecting, and on Android its answer was arriving.

|                                            | iOS simulator    | Android emulator      |
| ------------------------------------------ | ---------------- | --------------------- |
| Messages, timers or answers of an old page | none             | none                  |
| Taps that arrived, during the reloads      | 70 of 70         | 400 of 400            |
| Pictures without a page or its splash      | none             | none                  |
| Script starts, median                      | 89 ms            | 85 ms                 |
| Fifth frame, median                        | 376 ms           | 472 ms                |
| Memory after 1, 10 and 50 reloads          | 51, 67 and 54 MB | 116 MB after 1 and 50 |

**The end of a page on Android.** Android ends the activity at the Back button, and at each change of the phone that the manifest does not name. The page then frees its document, but its timers went on and asked it: a page with one timer crashed at 6 of 6 ends. Now a closed document refuses questions, and the app ends its process, as the desktop app does. [quit.sh](../../../host/runtime/hermes/test/quit.sh) tests what happens (**measured**, two rounds, no crash):

| Change                                                                         | The page                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------- |
| Font size, bold text, language, dark mode, rotation, window size, split screen | Goes on                                     |
| Display size (larger pixels)                                                   | Goes on, and keeps its old pixel ratio      |
| A new theme of the system, which no manifest can name                          | Starts again by itself, with its saved data |
| Back, or the system needs the memory, and the player opens the app again       | Starts again, with its saved data           |

After a change of the language `navigator.language` keeps its old value until the next start.

On the iOS Simulator the page goes on through dark mode, a larger font and more contrast. In the background its timers stand still. When the player swipes the app away, the process ends without a crash. **Not tested:** iOS may drop the window of an app in the background and keep its process. As I read SDL's code, it gives such an app no new window.

[reload.sh](../../../host/runtime/hermes/test/reload.sh) loads 25 pages with timers, observers, an animation and open downloads. On both phones none of them asked a closed document.

**Links.** A link and `window.open` open `https:`, `http:`, `mailto:` and `tel:` addresses in the player's own apps, and only after a press: a tap counts as one for five seconds. Other schemes are refused in the page and again in the host. When no app can open an address, the log says so. SDL's own function asks iOS first whether an app can open it, and iOS refuses that question for `tel:`, so [window-ios.m](../../../host/runtime/hermes/window-ios.m) opens it without asking.

### The network

`fetch` uses the system's own HTTP client, so certificates, proxies, HTTP/2 on iOS and the user's own settings are the system's work, and no TLS library is in the app. What both share is in one place: [net-js.h](../../../host/runtime/hermes/net-js.h) hands the parts of an answer to the page, and [network.ts](../../../host/runtime/hermes/apis/network.ts) follows redirects, so that the rules are the same on each system.

- **Only `https:`.** `http:` is refused in the page with an error that says so, before the system sees it. `hylo dev` still loads the page from its own server.
- **The permission.** An Android app asks for `INTERNET`, and the build says that it added it. `--no-network` (`network: false`) leaves it out; then `fetch` fails with an error that names the option, also in a worker and on iOS, and `navigator.onLine` is false.
- **Certificates.** [certificates.sh](../../../host/runtime/hermes/test/certificates.sh) makes an issuer and servers for one run. On both systems a valid certificate is accepted, and one that has expired, is for another host, is signed by itself or has an unknown issuer is refused (**measured**, with the issuer trusted in a simulator of its own and in a copy of the APK). A release trusts the system's issuers only.
- **Memory.** The app holds up to 1 MB of an answer that the page has not read, and the system's buffers come on top. With a page that reads slowly, a server could send 11 to 13 MB on iOS and 6 to 8 MB on Android of a 300 MB file, and the app's memory stayed level. A download that the page dropped ends when its response is garbage.
- **Speed**, with a server on the same Mac: 300 MB in 0.2 s in the simulator and 2.0 s in the emulator, and 60 small requests in 59 and 67 ms (**measured** once, load average above 10).
- **In the background** iOS stops the app after some seconds: a download pauses and goes on when the app returns, if the server waited. On Android it goes on until 1 MB waits for the page, whose timers stand still.

There are no cookies, no cache and no CORS: the page is the app's own, as on the desktop. An app's requests differ from the desktop's in these ways:

|                                                   | Phones                                                                                           | Desktop (Bun)    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------- |
| A body of bytes without a `content-type`          | Is sent as `application/octet-stream`, because both systems would call it a form                 | Has none         |
| A text body without one                           | Is sent as `text/plain;charset=UTF-8`, as the standard says                                      | Has none         |
| `response.statusText`                             | Empty on iOS                                                                                     | The server's     |
| Several `set-cookie` headers                      | One joined value on iOS                                                                          | Apart            |
| Methods of your own, such as `PURGE`              | Android's client refuses them                                                                    | Are sent         |
| A slow `text/plain` answer, or one without a type | iOS holds back the first 512 bytes to guess the type. Send events as `text/event-stream` or JSON | Arrives at once  |
| A request body that is a stream                   | Is read whole first                                                                              | Is sent in parts |

**WebSocket.** Each system gives only an encrypted connection: Network.framework on iOS ([stream-apple.mm](../../../host/runtime/hermes/stream-apple.mm)), and an `SSLSocket` on Android ([HyloStream.java](../../../host/runtime/hermes/android/HyloStream.java)), which gets the check of the host name that it does not do by itself. The handshake and the frames are written once, in [stream-js.h](../../../host/runtime/hermes/stream-js.h) and [web-socket.ts](../../../host/runtime/hermes/apis/web-socket.ts).

- **It does what Chrome does.** [web-socket.ts](../../../host/runtime/hermes/test/web-socket.ts) prints the events of 60 connections, with wrong frames and wrong answers among them. macOS, the simulator and the emulator print the same lines. The page sees them as in Chrome, with two exceptions, where Hylo follows RFC 6455: a close with the code 999 is an error, and a good close is clean also when the server sends more after it. Some close codes for a faulty server differ: Hylo sends 1007 for a text that is not UTF-8 where Chrome sends 1002, and 1009 for a message above its limit of 256 MB.
- **Order.** Each message is a task of its own, so promises settle before the next one. 3,000 messages, 1,000 messages of a worker and a timer at the same time each kept their order (**measured** on both systems).
- **Only `wss:`.** `ws:` throws a `SecurityError` in the page, and the system's half refuses it again. On Android a certificate that has expired, is for another host, is signed by itself or has an unknown issuer is refused, and a valid one of the test's issuer is accepted. On iOS the four are refused in a simulator that does not know the issuer, so the checks of the date and of the host name are **not tested** there. A server with a public certificate is accepted.
- **Memory.** After 1 MB that the page has not read, the connection is read no further, and the server has to wait.
- **In the background** a connection stays open on both systems: what a server sent in 45 to 68 s arrived after the return, whole and in order (**measured** in the simulator and the emulator). A real phone or its network can end it, so a game should connect again after a `close`.
- **`location.reload()`** and the end of a worker close it with the code 1001.
- **Speed**, with a server on the same Mac: 100 bytes go there and back in 0.13 ms in the simulator, without TLS, and 0.94 ms in the emulator with it, and 1 MB in 1.8 and 8.9 ms (**measured** once).
- **What it has not:** compression, an `Origin` header unless the build has the game's web address (`--web-address`), and an HTTP proxy on Android. `hylo dev` gives a page's connection to the dev server itself only text messages.

### What is left

- `FontFace` at run time, and a stylesheet that a script links from a server other than Google's. The build finds only what a `<link>`, an `@import` or an `@font-face` names, also in the strings of a script.
- Momentum after a drag that scrolls, and a menu after a long press.
- **Symbols that the page's fonts lack.** match-3d's "⟳" and "⤓" were boxes on Android, and "⟳" was a striped box on iOS. Both systems have them, in Noto Sans Symbols and Apple Symbols. But fontique, which finds Blitz's fonts, looks for another font by script, and a symbol has the script of the text around it. iOS's `.LastResort` font also claims every character and draws only the striped box. A patch of fontique for phones adds all fonts of the system after the script's own, those with many symbols first, and leaves `.LastResort` out. Then the text layout takes the first font that has the character. Both buttons are right on both phones, and also "∑ ⇄ ⌘ ⚙" and Japanese, Korean, Arabic and Hindi text ([fonts.ts](../../../host/runtime/hermes/test/fonts.ts), seen in screenshots). A line with a character that no font has takes 0.05 to 0.11 ms for a layout instead of 0.014 (**measured**, once on each). The patch is [fontique.patch](../../../host/blitz-dom/fontique.patch). It also reads the font files in a fixed order: before, iOS drew the same page in two versions, 5 runs of 8 against 3, and now 8 of 8 are the same (**measured**).
- **Characters that no phone has:** the build can compare the characters of the page with a list of those that the fonts of Android 8 and iOS 16 have, and warn. For the rest it can add a subset of an open font such as Noto Sans Symbols 2 (OFL, with its notice). The game needs none.
- **Emoji on iOS** work. Apple stores them there in a format of its own, `emjc`, where the Mac has PNG, so `core_text.rs` lets Core Text draw each one and gives Blitz the picture. The app holds no font. `emoji.sh` compares 19 cases with Safari on the same iPhone: beside text, joined ones, flags, skin tones, opacity, transform, clip, filters, shadow and an input. Text and emoji on one line are the same to the pixel. On the simulator (load 5 to 8) the first 50 different ones took 27 ms and 41 ms in two runs, most of it in Core Text: about 8 ms to open its font once, then about 0.1 ms each. A later frame with those 50 takes 0.1 ms, and a frame that changes nothing is still skipped. Pictures have one of six sizes and the renderer scales them down: with one per whole pixel, 20 emoji that pop from 0.5 to 1.5 in 300 ms cost 3 ms in each frame, and now 2 to 4 ms in the first two frames and 0.03 ms in the others. Kept pictures end at 8 MB, except those on screen; 50 at 32px take 2 MB. Below about 24px iOS enlarges emoji and browsers give them more room, which our layout does not do.
- **Emoji on Android** come from its own font without this. Its glyphs are layers with colors from a table of the font. For `filter`, `filters.rs` gives the renderer a copy of the font with changed colors, 2.8 MB for each filter on the screen. 20 emoji whose `grayscale()` changes in every frame take 1.5 ms on the Mac (**measured**, with Android's font). The text's transparency and `text-shadow` also look as in the WebView (seen in screenshots).
- **Fonts on Android** are those of its WebView. Android names its fonts in `fonts.xml`, and fontique knew only a few of the names, so `monospace`, `Arial` and an unknown name gave a serif font. match-3d had serif labels. Now all names of that file count, `monospace` is Droid Sans Mono, and a page or an SVG without a known font gets `sans-serif`. A page's own rules still win, also `*`, `html` and `body`. The widths of 34 texts are those of the WebView on the same emulator, within 1 % ([android-fonts.sh](../../../host/runtime/hermes/test/android-fonts.sh)), and match-3d's menu looks the same in both (seen in screenshots). `font-family: initial` still gives serif. Country flags are flags and no longer letters: Android has a font for them, and it now comes before the large emoji font, which has the letters.
- **Nested elements** need stack, about 3.5 KB for each level of `display: flex`. With 1 MB, which both an iPhone's main thread and a Java thread have, 300 levels ended the app (**measured**, on the iOS simulator with the stack cut to that size). Apps now have 8 MB, and 2,000 levels of block and of flex pass on both; 2,500 of flex end the app on iOS, and 3,000 of block on Android. Chrome's parser stops at 512 levels, and its own page ends somewhere between 1,000 and 5,000 made by a script. Only used stack takes memory. A real iPhone has to confirm its part.
- A run on a real iPhone and a real Android phone.

### Changes that other files need

- `bundle.ts` replaces the host's files by path: `runtime/bun.ts`, `host-paths.ts`, `quit.ts`. The conditions of question 3 should do that.
- [recordings.ts](../../src/recordings.ts) imports `node:crypto`, and `page.ts` imports it. An app never records on a phone, so the page could take the recorder as an option.
- `page.ts` calls `Bun.inspect`, `process.memoryUsage` and `setImmediate`. The preset imitates them.
- `window.c` asks for things that phones do not have. [window-phone.c](../../../host/runtime/hermes/window-phone.c) replaces them when the preset compiles it. They belong in `window.c`: accept the alpha mode "inherit" when a surface offers nothing else, do nothing for the opacity, and divide the pixel size by `SDL_GetWindowDisplayScale` on Android, where SDL's window size is in pixels. With a scale such as 2.625 the size in points times `devicePixelRatio` can miss the surface by a pixel. `page.ts` handles that, and a program that draws straight to the surface must use the size in pixels.
- `stage.mjs` must pack the C files.
- **Licenses in the app.** `licenses.mjs` writes the texts of all native parts into each kit, for the phone's own list of crates. It stops when a part has no license text. `hylo build` adds the npm packages that the source maps of the page name, and puts `licenses.txt` into the app and beside it. In match-3d it has 700 KB, and 81 KB of that in the APK. The desktop apps have no such file yet.

## 6. Building the app

`hylo build --target ios|android` makes the app, and `hylo dev --target ios|android` opens the game in the simulator, on an emulator or on an Android phone, with updates from Vite. The options of `native()` do the same, and there is no second config file. `hylo --help` has every option.

There is no Xcode or Gradle project. [phone-app.ts](../../src/phone-app.ts) calls Apple's and Android's own tools directly (`actool`, `codesign`, `aapt2`, `apksigner`), because all that changes from game to game is a script, its files, an icon and one property list or manifest. That needs no project to look after, and a build of a small page takes seconds. A game that needs a system extension, such as a widget, has no place for it yet.

### Kits

Use an Apple silicon Mac with LLVM 22, the target SDK, and the prebuilt Rust archive from `packages/host/runtime/hermes/rust/build.sh <system>`. Set `HYLO_WGPU_BUN` to the wgpu-bun 29.1.0 folder and `HYLO_BUN` to the Bun executable. Android also needs Java, NDK 28 or newer and the Rust 1.97.1 linker.

With the host prerequisites installed, run `kit.sh android release`, `kit.sh ios release` or `kit.sh ios-sim release`. With `HERMES` unset each command builds the pinned lean VM with ThinLTO and requires a matching compiler and VM stamp. Inspect `kit.json` for the engine revision, `fastPaths`, `typedFloatArrays` and `simd`. Setting `HERMES` explicitly selects a custom engine. Unverified engines use generic operations.

A developer has neither Hermes' sources nor our Rust. [kit.sh](kit.sh) makes a folder with everything of an app but the game: a linked program for bytecode, the objects and libraries to link a game as machine code, the headers for that, and Hermes' compilers. There is one for each system (`ios-sim`, `ios`, `android`) and variant (`release`, `dev`). They belong in packages of their own, so that a project gets only those it asks for. Packed, one is 31 to 41 MB.

|             | iOS release          | Android release | dev, both      |
| ----------- | -------------------- | --------------- | -------------- |
| The game    | machine code         | bytecode or AOT | bytecode       |
| Hermes      | lean: no JS compiler | the same        | with compiler  |
| Debugger    | no                   | no              | DevTools       |
| Source maps | beside the app       | the same        | served by Hylo |
| App id      | yours                | yours           | yours + `.dev` |

For an experimental Android release, `hylo build --target android --aot` compiles the game and its bundled workers to machine code with Static Hermes. It uses the same `android-release` kit and requires Android NDK 28 or newer even for a game without WebAssembly. The build receipt `hylo-build.json` records `code` as `machine code`. Use `--no-aot` for an explicit bytecode build. Runtime-generated worker code is unsupported in both release modes.

A build fails if a release has the debugger, the connection to `hylo dev` or the JavaScript compiler in it. Hermes without its compiler (`HERMES_LEAN=1` of [build-engine.sh](build-engine.sh)) saves 2.7 MB on Android and 3.6 MB on iOS. In exchange `eval` and `new Function` throw, which the build says when a script names one.

**For CI:** the job that packs the kits needs LLVM 22, pinned, for `HERMES_LTO=1`, and sets `HERMES_LEAN=1` for releases. `kit.json` records whether Hermes has LTO, and a build without it says so.

### Signing

The build never looks for a key or a certificate. Each comes from an option, and is checked before the build starts.

- **iPhone and iPad:** `--profile` is the provisioning profile, and `--sign` the full name of a certificate in it. [ios-profile.ts](../../src/ios-profile.ts) checks the app id, the date and the name against the profile, and gives `codesign` the certificate's fingerprint, since `codesign` also accepts a part of a name. With a profile alone the app has no signature. Without both it is for the simulator.
- **Android:** `--sign` is a keystore. The passwords come from HYLO_KEYSTORE_PASSWORD and HYLO_KEY_PASSWORD, which other processes cannot read as they could a command line. HYLO_KEY_ALIAS names the key when there are several.

**Google Play needs an `.aab`**, an Android App Bundle, for a new app. We make only an `.apk`, which works for tests and other stores. An `.aab` holds the same files with the manifest and resources as protocol buffers: `aapt2 link --proto-format`, then Google's `bundletool`. **App Store Connect** needs an `.ipa` and the entries that Xcode adds to Info.plist (`DTSDKName` and others). Neither is written.

### Development

`hylo dev` listens on 127.0.0.1 only, and an Android device reaches it through `adb reverse`. A change arrives as a hot update, in about 0.1 s on the emulator. Workers start from the same server. The page of a real iPhone cannot come this way: it would need the local network, and a permission for that.

Chrome's DevTools attach through `chrome://inspect`: breakpoints, variables, steps, the console and the CPU profiler, with the game's own files. The inspector has a thread and a connection of its own, so it still answers when the game stops at a breakpoint. Its address has a random part, and it refuses other origins, since any web page can reach a port of this machine. Tested with a client of the protocol, not yet in Chrome's own window.

### Files on Android

Blitz reads images and fonts of the document itself, from a path, and there is no path into an APK. The app unpacks those files once for each version ([document-files.ts](../../../host/runtime/hermes/phone/document-files.ts)). Textures and sounds that the game loads stay in the APK.

### A game that stands still

Without a frame request from the page and without a change of its document, the app draws nothing. Then it uses 4% of a core on iOS and 2% on Android (**measured** in the simulator and the emulator, load average about 10). A menu over the paused game is drawn over the game's last picture. While only that menu fades, the app uses 24% and 64%, about as much as in play (27% and 43%), because each step paints the document again.

To have that last picture, the host copies the whole picture of the game in every frame. The cost on a phone's memory is not measured. That needs a real phone.

### Limits

- **A rejected promise is reported up to 2 s late.** Hermes waits, in case a handler is added.
- **One Hermes runtime for each thread.** Each worker has a heap of its own, and values cross as copies, or without one when they are transferred. A debugger for workers needs a session for each runtime. DevTools sees the page only.
- **App Store.** Apple's [rule 2.5.2](https://developer.apple.com/app-store/review/guidelines/#2.5.2) forbids an app to download code that changes its features. Code inside the app is fine. Release builds do not load code over the network.

## 7. iPad and Apple TV

**iPad** runs the same program. Add iPad to the device family, support window sizes that change, and test a pointer and a keyboard. SDL asks for the `UIApplicationSupportsIndirectInputEvents` setting (seen in D).

**Apple TV** is a separate build:

- SDL has it. wgpu's code has [tvOS paths](https://github.com/gfx-rs/wgpu/issues/5578), but wgpu-native has no release, so we build it. Rust [lists the target](https://doc.rust-lang.org/nightly/rustc/platform-support/apple-tvos.html); its libraries may need a nightly compiler.
- There is no touch. The remote moves a focus and gamepads are common, so a touch or mouse game needs input settings.
- Storage can be deleted by the system, and the icon has layers.

Do it after iOS ships.

## Phases

|                           | Work                                                                                       | Done when                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 0. Presets on release     | Steps 1 to 7 of question 3                                                                 | The three desktop apps draw the same frames as before                                                                           |
| 1. Static code            | The fast paths in every compiled build, with the soundness test in CI. Then the kernels    | The frame test keeps its bits, and is a fifth faster                                                                            |
| 2. Hermes and iOS presets | Generated externs for each table, the `bun:ffi` adapter, wgpu-bun's shim for the simulator | wgpu-bun, unchanged, draws a cube in the simulator with the same pixels as the Mac. **Done on macOS, not run in the simulator** |
| 3. Host APIs              | Timers, files, text, images, `fetch` for app files                                         | μBrowser starts and three.js draws match-3d's board without DOM or audio. **Done on macOS**                                     |
| 4. Full game              | Blitz, audio, touch, background and return                                                 | match-3d plays in the simulator. Its files did not change. **The HTML layer is done on macOS and Android**                      |
| 5. iOS app                | The app without an Xcode project, signing, icons, an `.ipa`                                | It runs on a real iPhone and iPad, and passes Apple's upload check. **Done for the simulator**                                  |
| 6. Android app            | The app without Gradle, SDL's activity, Vulkan surface, an `.aab`                          | It runs on a real phone and passes Play's 16 KB check. **Done for the emulator, as an `.apk`**                                  |
| 7. Speed on phones        | Fewer draw calls with Hylo's optimizer, more kernels, Hermes' JIT on Android               | A frame budget on a real phone, before and after                                                                                |
| 8. Development            | Reload and debugger                                                                        | An edit shows on the device in under two seconds. **Done in the simulator and the emulator**                                    |
| 9. Apple TV               | wgpu-native for tvOS, focus and gamepads                                                   | match-3d runs with a gamepad                                                                                                    |

Phase 1 needs nothing from phase 0, so it can start now. Phases 0 to 4 need no Apple account. Get a phone into phase 5 early: no number here comes from one.

Changes outside this folder, for their owners: the steps of question 3 in `packages/host` and `packages/ubrowser`. In `packages/bundler`, `platforms.ts` gets a runtime field (`bun` or `hermes`) and entries for the two systems, and the options get `ios` and `android`.

## Risks

- **Speed.** A frame with 4,053 draw calls takes 35 ms of JavaScript on this Mac, and 8 ms with a JIT. A phone is slower. A game needs a budget of draw calls: about 1,000 cost 9 ms here.
- **Private layouts.** The fast paths depend on Hermes' memory layout. Its compiler could do the same inside: offer the property cache to the Hermes project.
- **Pinned Hermes.** We depend on a development branch. Update it with these experiments as the test.
- **Compile time.** One C file of 22 MB. Splitting the bundle into several units would let clang run in parallel. (**inferred**)
- **Unchecked calls.** A wrong type in generated code corrupts memory. Generate checks for every value that comes from untyped code.
- **Two copies of wgpu.** Blitz brings version 30 and the host version 29. This adds size.

## Open questions

1. Which Apple team and which devices for phase 5?
2. Is iOS 16 the oldest version to support, and Android 8 (API 26)?
3. Is Apple TV a goal for the first release?

## Run the experiments

Each script fetches what it needs into `.reports`, and checks the checksum of each file it downloads.

```bash
cd packages/bundler/native/hermes/experiments
ffi/run.sh                      # A
ffi/ios-sim.sh                  # B, in a simulator that it makes and deletes
ffi/android.sh <emulator name>  # B, starts that emulator read-only
three/run.sh --game             # C; without --game it skips the long compile
typed/run.sh                    # types
lower/run.sh <match-3d> frame   # static code: also sound, boundary, kinds and coverage
lower/android.sh <match-3d> <emulator name>
optimizer/variant.sh <match-3d> none game   # the optimizer: one variant, then measure.py
optimizer/nbody.sh              # the optimizer on processor work
surface/ios-sim.sh              # D
presets/run.sh <bun 1.5>        # one host, Bun on macOS and Hermes on iOS
bun-android/run.sh <bun 1.5> <emulator name>
```

The tests of the Hermes preset use Bun 1.5 as the reference. `HYLO_BUN` names it, and the heads of the scripts list the other variables:

```bash
cd packages/host/runtime/hermes/test
./run.sh macos                  # the web APIs, with the Web Platform Tests
./gpu.sh macos                  # calls to C, and a cube with wgpu-bun; ios-sim for the simulator
./transfer.sh                   # ArrayBuffers between two runtimes on two threads
./wasm.sh macos <three.js>      # WebAssembly: each feature, Draco, Basis and Rapier, compared with Bun
./dom-library.sh macos          # the library of the HTML layer; also ios-sim and android
./ios.sh play "frames"          # what app.sh ios-sim made, in the simulator that HYLO_SIMULATOR names
./audio-library.sh macos        # the library of Web Audio, for the same targets
./dom.sh macos                  # the DOM cases in Chrome and Hermes
./audio.sh <match-3d>           # Web Audio in Bun and Hermes, without a device
./game.sh <dist of match-3d>    # makes the scripts of the game, for app.sh and Bun
./android.sh <emulator name>    # all of it as Android apps, compared with macOS
```
