# Run a built web game in a native window

Blitz owns the HTML and CSS, the game's WebGPU canvas renders through wgpu, and μBrowser supplies the browser APIs. The commands below run the standalone host on macOS arm64. The [app bundler](../../bundler/AGENTS.md) also builds for Windows, Linux, Steam, iOS and Android.

```bash
bash ../webgpu/setup.sh
npm --prefix ../webgpu/audio ci --ignore-scripts
npm --prefix ../dom-composition ci --ignore-scripts
bash patch-crates.sh
cargo build --release --locked
node bake.mjs path/to/dist/index.html
./run.sh path/to/dist/index.html
```

`bake.mjs` runs the page in Chrome and saves each texture that the game paints with Canvas 2D as a PNG. At runtime, an upload or bitmap request identifies the drawing and loads its PNG. A missing drawing fails with an error. The native host warns once per page when a visible 2D canvas has drawing commands. Use inline SVG, an image or the WebGPU canvas to display artwork in the page.

Options: `--offscreen` composes frames without presenting them, `--play=script.ts` drives the input, `--record=out.mp4` needs ffmpeg, `--shot=out.png` writes the last frame, `--times` measures each frame and the GPU (see [Frame and GPU times](#frame-and-gpu-times)), and `--seconds=N` ends the run. Anything that the page or a library logs as an error fails the run.

`patch-crates.sh` applies `blitz-paint.patch`, `blitz-dom.patch`, `parley_engine.patch`, `parley.patch`, `fontique.patch`, `glifo.patch`, `stylo.patch`, `vello_common.patch` and `stylo_taffy.patch` to the pinned crates. The first makes effects look as they do in a browser. The second gives inline SVG the colors and strokes of the page's CSS, and text fields their placeholders. The third gives Helvetica, Times and Courier the line height that browsers use on macOS. With the fourth, an emoji comes from the system's emoji font and not from `sans-serif`, which on Linux has black ones; a font that the page names still comes first, as in Chrome. It also puts text on Linux and Android one pixel higher where Chrome does: when the space below the baseline was rounded down. With the fifth, a character on phones that no font of the page or of its script has comes from any system font that has it. It also reads the font files of macOS and iOS in a fixed order, so that two files with the same face give the same picture in each run. With the sixth, a damaged glyph of a font is empty, as a space is, a color that the font lacks is black, and a font without a `head` table is drawn. Each of them ended the app, or cost the page its picture. With the seventh, a CSS animation starts after one that already runs in the same list. With the eighth, a large blur's texture is clipped to the visible page plus the pixels needed to paint its edges. With the ninth, a button or a text field with `display: block` keeps its own width. The renderer releases the cached textures on the next paint after five seconds without a large blur. `src/filters.rs` draws the filters that the renderer lacks. `src/emoji.rs` turns each glyph that is a picture into an image, since the renderer cannot paint a PNG from a font and would end the app. `src/net.rs` catches a panic: the page keeps its last picture and the game goes on.

`css-support.ts` compares Blitz with Chrome for each CSS feature in `css-cases.mjs`. With `--scale=2` both have two pixels for each CSS pixel, as on a Retina display. Chrome starts with that scale, because the `deviceScaleFactor` of Playwright still rounds the place of text to CSS pixels. [native-css.mjs](../dom-composition/native-css.mjs) rewrites the CSS that differs. `dom-support.ts` runs the scripts in `dom-cases.mjs` in both and fails if a result differs. `input-support.ts` clicks and presses the same keys in both, and compares the events and the values of `input-cases.mjs`. `window-support.ts` sends mouse events and a virtual gamepad through a hidden window. `canvas-support.mjs` runs pages with a WebGPU canvas and compares the window with Chrome. `mutation-support.ts` changes a page in random order, with focus, clicks and keys before the next layout, and prints the shortest steps that break the document. It also checks that garbage collection takes no node that a script can reach. `audio-support.ts` plays the sounds of `audio-cases.mjs` in both, without a sound device in the app. `emoji-support.ts` paints emoji from the system's font, each case in its own process, and checks that they have color and stay in their boxes; only `suite.ts` runs it. `probe-support.ts` paints pages at the edges of what CSS, SVG and fonts allow, about 800, and prints those that end the process, lose the GPU device or lose their picture. `suite.ts` runs one for each fault that we have corrected, and all take half a minute on an M4. Run the others with `./run.sh` and `--compare-css`, `--compare-dom`, `--compare-input`, `--compare-audio`, `--compare-canvas`, `--check-window` or `--check-mutations`.

`suite.ts` runs all of these but the canvas pages against the library that apps ship, where Blitz paints on the GPU device of wgpu-native. CI runs it on macOS, Linux and Windows with the packed platform package:

```bash
bun packages/host/blitz-dom/suite.ts packages/bundler/platforms/darwin-arm64/lib
```

`--check-api` finds what is not connected. It reads the features, settings, events, callbacks and methods in the sources of Blitz, and every property, keyword, selector, unit and at-rule that Chrome knows. Each must be used, be translated by [names.mjs](../dom-composition/names.mjs), have a warning in [css-gaps.ts](../../bundler/src/css-gaps.ts), or have a reason in `blitz-api.mjs`.

`<audio>` and `new Audio()` decode a whole file into memory and play it through Web Audio. They read MP3, WAV, FLAC, AAC, Vorbis and MP4 files with the index first. They do not read Opus.

Blitz handles the input: it finds the target of a click or a key, types, selects, moves the focus and submits forms. `src/events.rs` passes the input to it and calls the page's listeners.

Blitz has no top layer. An open modal `<dialog>` gets a `z-index` above the page, and `dialog.ts` puts an element after it as its backdrop.

`element.animate()` writes `@keyframes` and an `animation` into a style element for Blitz to play. `animate.ts` keeps the time, the state and the events. `getAnimations()` lists only these, not the animations of the page's CSS.

## Painting over a WebGPU canvas

With [one wgpu](../one-wgpu/README.md), the page can prepare a single retained layer when an animation callback first asks for the canvas texture. A worker can replay an image-free patch while the game records its draws. The page thread still delivers resize observers before presentation and submits the patch and its copy to the retained texture together. A late DOM write, resize or decoded image invalidates the recording. Both passes sample CSS animations at the same time.

When the game uses a lower resolution than the window, the host scales the canvas and blends the first unfiltered layer in the same render pass. Its GPU timing label is `canvas and HTML`. A backdrop filter still samples the completed picture in a separate pass. When a page has no meters or selects, text and attribute updates skip the search for those controls. Inserting a subtree or setting `innerHTML` enables the search again.

When present, the report's `overlap.recorded` counts early recordings, including startup frames. `overlap.replaced` counts those for which the final paint recorded again. Neither count measures worker time. The `frame` part of `suite.ts` reads the final pixels back to check writes before and after texture acquisition and from a resize observer.

## Frame and GPU times

`--times` adds `times` to the report: the time between frames, the time of the page's code, and the GPU time in milliseconds, as median, 95th and 99th percentile and maximum. `passes` splits the GPU time by the label of the pass, and `late` has the frames that came late, with what each spent. An app does the same with `--hylo-times`, when the player closes the window or `--hylo-seconds=N` is over.

The GPU times come from WebGPU's own `timestamp-query` feature, which a page can also use directly, as three.js does with `trackTimestamp: true`. [frame-times.ts](../webgpu/frame-times.ts) uses only standard WebGPU, so the same file measures the same game in Chrome:

```ts
import { measurePage } from "./frame-times.ts"; // before the game's own code
const times = measurePage();
// Later:
console.log(await times.report());
```

Start Chrome with `--enable-webgpu-developer-features`, or turn on `chrome://flags/#enable-webgpu-developer-features`. Without it Chrome rounds the times: version 159 to steps of 0.066 ms. The report then says `rounded`. A native app does not round.

- Passes overlap on the GPU, so each gets only the time that it adds to the frame, and they add up to `gpuMs`.
- A pass that only clears has no time on Metal.
- The passes of the HTML painter are in it as `HTML paint` when the library has [one wgpu](../one-wgpu/README.md), as a packaged app does. `run.sh` uses another library by default, which paints on a device of its own, and does not count them.
- Work that another frame or program does on the GPU at the same time makes a pass longer.
- The runtime for phones has no such option yet.

## Limits

- `element.animate()` ignores `composite`, and with an `iterationStart` a delay shows the first picture early.
- A modal dialog inside an element with a transform, a filter, opacity or a `z-index` of its own stays in that element's layer.
- An input method shows its unfinished text in its own window, not in the text field.
- `scrollTo` and `scrollIntoView` always scroll at once.
- With separate libraries for Blitz and wgpu-native, the document uses its own GPU device and its pixels pass through memory.
- `backdrop-filter` does nothing inside a group with opacity, a filter or a blend mode.
- A color filter such as `brightness()` changes the colors of the elements inside. It does not change the game's canvas.
- Images and fonts from the network come with the page's own `fetch`, and the page shows before they arrive. An app keeps up to 100 MB of them in the system's cache folder and follows the server's cache headers ([file-cache.ts](file-cache.ts)). Without a connection it shows an old copy. The bundler saves the web fonts that it finds, so the app has them offline. A stylesheet from the network works only when the bundler saved it.
- One visible WebGPU canvas per page. A standalone `OffscreenCanvas` can render to a texture on the same device. Configure its `webgpu` context with `rgba8unorm` or `bgra8unorm` and standard sRGB color. Use `getCurrentTexture()` for GPU work and `await createImageBitmap(canvas)` for a CPU snapshot. Resize, reconfiguration and `unconfigure()` discard the texture. The worker [pixel contexts](../workers/DESIGN.md#offscreen-pixels-on-both-engines) have no GPU device.
- Native pages with an app cache folder and SHA-256 support expose `caches.open(name)` with `match`, `put` and `delete` ([cache-storage.ts](cache-storage.ts)). Dedicated workers share the page’s cache through the page. Development builds use a separate cache. Check for `globalThis.caches?.open` at startup. Older phone kits and runs without a cache folder lack this API. Use a public HTTP(S) URL. A GET request object works only when it reports `credentials: "omit"` and has no request headers. Bun 1.3.14 and 1.5.0 report `"include"` even when asked to omit credentials. The network allowlist applies. Only complete public 200 responses are eligible. The cache keeps bytes and Content-Type. Across names and origins it retains up to 128 entries and 48 MiB of payload per app, with 24 MiB per response. Oldest writes go first. Treat misses and failed writes as normal and verify downloaded content against a trusted digest before use.

## Optional GPU outline pass

The default build paints the complete scene with Vello. A custom source build can supply a trusted quadratic outline shader through `HYLO_OUTLINE_WGSL` at Rust compile time. The value is WGSL source. No shader ships in this repository for this pass. A custom build embeds the supplied shader, so keep its binaries and Cargo artifacts in the appropriate local build directory. Set `HYLO_RUST_OUT` to a separate directory when building a custom phone archive.

Blitz still owns shaping, layout, hit testing and damage. The adapter in [src/outline](src/outline/mod.rs) uses the positioned glyphs from the paint recording and converts solid paths to quadratics. A reverse traversal keeps an overlapping later command in front. Unsupported runs, masks, effects, intersecting clips, dashed strokes and complex geometry retain the existing paint path. On the shared device the host records the outline pass before copying a dirty region. It issues at most one instanced draw per painted layer.

With an outline shader installed, eligible solid paths and text at 16 physical pixels per em or larger use the GPU pass. The smaller scale of the painted transform determines the cutoff, including device scale and zoom. Smaller text stays on Vello for stable strokes at fractional positions. Set `HYLO_OUTLINE_ALL_SIZES=1` at compile time only for comparisons. Rotated text keeps its fractional origin. Simple SVG groups can use the pass when clipping and paint order are preserved.

To use a local desktop renderer, build its libraries into `$HYLO_KITS/<platform>/lib` with an absolute kit root and a platform key such as `darwin-arm64`. The bundler still takes Bun, the shim and audio from the installed packages. A missing platform folder uses the installed renderer. An incomplete library directory fails validation.

The device contract in [gpu.rs](src/outline/gpu.rs) uses four storage bindings in group zero. Bindings 0 through 2 hold quadratic points, sixteen band lists per outline and two four-float records per outline. Binding 3 supplies either the list of outlines to index or the projection and instances. Supply one compute, one vertex and one fragment entry point. The compute stage indexes one outline per workgroup. The draw stage emits six vertices per instance and blends premultiplied RGBA over the layer. Normal builds allocate no outline buffers.

Run `cargo test --release --locked --lib` in this directory with the shader set to exercise GPU readback as well as stacking, hinting, paths and partial paint. For local profiling only, set `HYLO_OUTLINE_STATS=1` when compiling. The cumulative counters report paints, instanced draws, glyph instances, paths and new outline bakes. Android uses the `HyloOutline` log tag.
