# Native bundler

`bun run hylo build <folder>` builds a Vite game with its own Vite and config, then compiles the page and the native host into an app for the system that the build runs on. The game's files must not change.

| System | Graphics API |
| --- | --- |
| macOS on arm64 | Metal |
| Linux on x64 and arm64, built against Debian with glibc 2.31 or later | Vulkan |
| Steam on x64, built against Steam Linux Runtime 4 | Vulkan |
| Windows on x64 | D3D12 |

Bun compiles the app ahead of time (`aot`) by default on the generic desktop targets. The Steam profile defaults to the JIT. `--no-aot` keeps Bun's interpreter and JIT instead, about 13 MB more.

On Linux, an ahead-of-time executable forbids its whole process to make memory executable (`PR_SET_MDWE`: "Non-executable mappings can't become executable", [prctl manual](https://man7.org/linux/man-pages/man2/PR_SET_MDWE.2const.html)). What that means for each driver:

- Mesa's software Vulkan driver (lavapipe, on llvmpipe) "uses LLVM to do runtime code generation" ([Mesa](https://docs.mesa3d.org/drivers/llvmpipe.html)), so the app stops there with a segmentation fault. This is measured, in CI. Build with `--no-aot` for a copy that runs on it, such as a smoke test on a runner.
- **No ahead-of-time Linux app has run on a real GPU yet.** Whether the RADV, Intel and NVIDIA Vulkan drivers need executable memory is not verified. RADV and Intel's driver compile shaders for the GPU, and Mesa's documentation names no run-time CPU code for them, but that is not proof.
- NVIDIA documents that its OpenGL driver has "optimizations which rely on being able to write to executable memory" and says it can "disable these optimizations automatically" ([NVIDIA README](https://download.nvidia.com/XFree86/Linux-x86_64/550.54.14/README/openglenvvariables.html)). The page does not say whether the Vulkan driver does the same, or what happens when the memory is refused. Test on NVIDIA before a release.

On a Linux machine without a GPU, `hylo build` does not run the app to record shaders. It says so and packs only the recordings in `hylo-shaders/`, which `hylo record` makes on a machine with a GPU. `hylo record` runs the host from source, without that restriction. A recording holds WebGPU pipeline descriptions and no driver code, so one made on the software driver should also serve a real GPU where the game asks for the same formats and features; this is not built or tested. If the app crashes in its recording run, the build fails.

An Intel Mac and Windows on arm64 are not supported, because wgpu-bun has no native package for them. Bun cannot compile an app for another system, so build on each one. The exception is Linux: `hylo build --target linux-x64` or `linux-arm64` builds in a Docker container of that CPU ([container.ts](src/container.ts), [linux-build.Dockerfile](src/linux-build.Dockerfile)), from macOS, Windows or Linux. It copies the game in and the app out, so it also works with a remote Docker through `DOCKER_HOST`. The container has no GPU, so that build does not run the app. CI builds the test game this way on the Linux runners only; a build from macOS or Windows, on an emulated CPU, or through a remote Docker has not been run. The [build action](../../.github/actions/build-game/README.md) does that on GitHub runners.

[src/build.ts](src/build.ts) runs the steps. [src/window-access.ts](src/window-access.ts) resolves `window.x` to `globalThis.x` so that Bun can trim the runtime. [src/compile.ts](src/compile.ts) runs in the pinned Bun. The host's sources are in [packages/host](../host).

The native bundler selects its JavaScript pass list for Bun AOT, Static Hermes or Hermes bytecode. Static Hermes runs only `numeric-loop-versioning` over application modules. Bun AOT, Bun JIT and Hermes bytecode default to no passes. Use `--optimize game` to run the standard passes over game modules or `--optimize all` to include eligible three.js modules. The bundled WebGPU renderer contains TSL and is excluded. Use `--optimize none` to disable passes explicitly.

The Static Hermes main unit uses checked property, array and call operations when `kit.json` advertises `fastPaths`. Rebuild the pinned release kits after changing the header or runtime. Check `hylo-build.json` in the app output. Run `HERMES=path/to/engine bash packages/host/runtime/hermes/test/fast-runtime.sh` on macOS and rerun the differential tests in `native/hermes/experiments/lower` when updating the engine.

### Android Static Hermes profile-guided optimization

Build a local Android training APK with `hylo build . --target android --aot --pgo-train`. It defaults to `dist-pgo` and uses a test key, a debuggable manifest and an app ID ending in `.pgo`. Read the ID in `hylo-build.json` and the raw filename in `hylo-pgo.json`. Install the APK and play a representative session before requesting a checkpoint from another terminal. Keep the training app in the foreground until the file appears.

```sh
(
set -eu
id=$(node -p 'require("./dist-pgo/hylo-build.json").id')
profile=$(node -p 'require("./dist-pgo/hylo-pgo.json").rawFile')
adb shell run-as "$id" rm -f "files/$profile"
adb shell run-as "$id" touch files/hylo-pgo.request
attempt=0
until adb shell run-as "$id" test -s "files/$profile"; do
  if [ "$attempt" -ge 20 ]; then
    echo "No new profile. Relaunch the training app and retry in the foreground." >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 1
done
scratch=$(mktemp dist-pgo/profile.XXXXXX)
trap 'rm -f "$scratch"' EXIT
adb exec-out run-as "$id" cat "files/$profile" > "$scratch"
test -s "$scratch"
mv "$scratch" "dist-pgo/$profile"
hylo build . --target android --aot --pgo-use "dist-pgo/$profile"
)
```

The training app writes one snapshot per launch. The use build keeps the ordinary app ID and Android signing options. It merges the raw data using the Android NDK's `llvm-profdata` and applies it to the page's main C unit. Keep `hylo-pgo.json` next to the capture and use matching app, kit, toolchain and build options for both passes. Retrain when an input changes. Keep training builds and captures local.

`hylo build --target steam` uses [the Valve SDK container](src/steam-build.Dockerfile) and selects the explicit `steam-x64` native package. It writes `hylo-steam.json` with the executable name and matching runtime so that `hylo deploy --target steam-deck` can stage the app and print the correct shortcut setup. Deploy uses a configured SSH host and rsync. The Steam and generic Linux kits must be built and checked in their respective environments.

The build compiles no C or Rust. The window, SDL3 and Blitz DOM libraries, wgpu-native and the pinned Bun come from the platform package of the system, which [src/native-app.ts](src/native-app.ts) finds. In a checkout, build that package's libraries once, and again after a change to the host's C or Rust code:

```bash
bun install
bash packages/bundler/native/build.sh   # on Linux: build-linux.sh
```

[native/AGENTS.md](native/AGENTS.md) describes the platform packages, the npm package, CI and the release.

The Metal shader cache below exists only on macOS. On Linux and Windows the app ships the recorded pipelines and makes them as it starts, and wgpu compiles each shader then.

A build draws the page's canvas textures in Google Chrome. Set `HYLO_CHROME` to use another Chromium browser, or run `hylo browser` to download one. While it draws, the page can read files from other hosts, but `bake.mjs` stops everything that it sends: a build must not write to the game's real servers. An error of the page fails the build, unless a server gave the page no answer. Then it is a warning.

## CSS and browser APIs

An app draws the page with Blitz, not with a browser. Three steps close the differences, in this order:

1. The host draws it. [host/blitz-dom](../host/blitz-dom) patches Blitz or adds the API.
2. The build rewrites it. [native-css.mjs](../host/dom-composition/native-css.mjs) turns CSS that Blitz draws differently into CSS that looks the same.
3. The build warns. [src/gaps.ts](src/gaps.ts) lists the rest, with the place in the game's source and what to use instead.

```text
warning: scroll snapping: The list stops anywhere. Call scrollTo when the scrolling ends. (src/hud.css:155:3)
```

A warning never stops a build. A name that a script tests for, as in `navigator.vibrate?.(10)`, gets none. `hylo check <folder>` gives the same warnings without a build, for every source file in the folder, and fails if there are any. `hylo dev`, and `vite` with the plugin, print them for each file that the page loads, once for each feature of a file.

[src/oxlint.ts](src/oxlint.ts) shows them for scripts in the editor, with Oxlint or ESLint:

```json
{
  "jsPlugins": [{ "name": "hylo", "specifier": "../hylo/packages/bundler/oxlint.js" }],
  "rules": { "hylo/native-app": "warn" }
}
```

With an installed package the specifier is `<package>/oxlint`.

After a change to the host, compare it with Chrome (`run.sh --compare-css` and `--compare-dom` in host/blitz-dom) and remove what now works from `gaps.ts` or [src/missing-apis.ts](src/missing-apis.ts). `verify-vite.ts` fails if the app has an API that the build warns about.

## Vite plugin

[src/vite.ts](src/vite.ts) makes a game's own `vite build` write the app beside the web build. It takes the options of `hylo build`, with paths from the Vite root:

```ts
import { native } from "../hylo/packages/bundler/src/vite.ts";
export default { plugins: [native({ title: "My game" })] };
```

The page of the app is a second build, because its assets, window access and three.js differ from the web build. It loads the same config, where the plugin does nothing. The plugin also does nothing for a server bundle or with `--watch`. A system that cannot build apps gets a warning and the web build. A failed app build fails `vite build`.

## macOS app

On macOS the build makes `<name>.app`, signed and with an icon. `--no-app`, or `app: false` in a plugin, makes a plain folder with the executable, `lib/`, `resources/` and `shaders/`, as Windows and Linux get. Settings for the bundle go in the plugin's options:

```ts
native({
  title: "My game",
  app: {
    id: "com.example.game",
    version: "1.2.0",
    icon: "icon.png",
    macos: {
      category: "public.app-category.puzzle-games",
      infoPlist: { NSHumanReadableCopyright: "My studio" },
      entitlements: {},
      identity: "Developer ID Application: My studio (TEAMID)",
    },
  },
});
```

Every setting is optional. The version comes from the game's `package.json`. The icon is the page's favicon: one that fills its square covers the rounded tile of a macOS icon, and any other sits on a tile in the page's `theme-color`. An `icon` file is used as it is. 

On Windows the executable has the icon, title and version, and opens no console window. The favicon is used without a tile, and `icon` can be an .ico file. A PNG or SVG image works on both systems. Linux apps have no icon yet.

Settings have one place: the options of a plugin, or the flags of the command. `hylo build` does not read the plugin's options from the Vite config. It takes every setting as a flag: `--app-id`, `--app-version`, `--icon`, `--category`, `--sign`, and `--info-plist` and `--entitlements` with property list files.

[src/mac-app.ts](src/mac-app.ts) puts libraries in `Contents/Frameworks` and other files in `Contents/Resources`, because Apple's signing rejects them beside the executable. [app-folders.ts](../host/webgpu/app-folders.ts) finds them at run time in either layout. The app is signed with the hardened runtime, which needs the entitlement for JIT code. A second entitlement turns off library validation, because the audio library is unpacked from the executable with a signature of its own.

Without `identity` the signature is for the Mac that built it. Signing with a Developer ID certificate and notarization are not tested yet.

## Bun plugin

[src/bun.ts](src/bun.ts) does the same for a game that builds with `Bun.build`:

```ts
import { native } from "../hylo/packages/bundler/src/bun.ts";
await Bun.build({ entrypoints: ["index.html"], outdir: "dist", plugins: [native({ title: "My game" })] });
```

In an installed package the import is `<package>/bun`, which has the plugin compiled by [native/stage.mjs](native/stage.mjs).

The options are those of `hylo build`, with paths from the folder of `index.html`, which must be one of the entrypoints. When the web build succeeds, the plugin runs `Bun.build` again for the app with the same settings and the game's other plugins. It replaces the entrypoints, output folder, names, `publicPath` and source maps. A failed app build fails `Bun.build`.

Bun bundles the page with the version of Bun that runs the script, and the pinned Bun compiles the app. Hidden three.js objects are prepared only when the game gets three.js from `three/webgpu`. There is no dev server for the native window here; `hylo dev` needs Vite.

`node packages/bundler/verify-vite.ts` builds a small game with both plugins and runs each app. Add `vite` or `bun` for one of them.

## Dev server

`vite` with the plugin, or `hylo dev <folder>` without it, also opens the game in the native window. `native({ dev: false })` turns that off. It stays off under Vitest, in middleware mode, and with HTTPS.

[src/dev.ts](src/dev.ts) starts [the host](../host/blitz-dom/dev.ts) in Bun without compiling an app. The host loads the modules that Vite makes for a browser, with Vite's own HMR client, so `import.meta.hot` and CSS updates work as they do there. Where Vite reloads the page, the app starts again. After an error in the page's code, the next saved change starts it again. Closing the window leaves the server running.

The host rewrites each stylesheet for Blitz and puts the files that it names inside it. It saves web fonts and 2D canvas drawings in `hylo` in Vite's cache folder. A drawing that is not there yet closes the app while `bake.mjs` draws the page in Chrome, and then the app opens again. The dev app has no splash screen, no shader recordings and no source maps in its errors.

`node packages/bundler/verify-errors.ts` checks that a game goes on after an error, as in a browser. A run with `--hylo-seconds`, a recording or a play script stops at the first error and exits with 1.

`bun packages/bundler/verify-network.ts` checks that an app with a list of hosts reaches no other, in the page, in a worker and beside a dev server.

`node packages/bundler/verify-dev.ts` edits a small game while it runs. Set `HYLO_DEV_OFFSCREEN=1` to open no window.

## Runtime size

`compile.ts` removes the parts of Bun that a web page has no name for. A call to a removed part throws `ERR_FEATURE_REMOVED`. Bun removes other unused APIs only when it can see every use, so never store the global object, pass it to a function, define an accessor on it or read it by a run-time name. Run `hylo build --explain trim` to see what is kept and why.

## Shaders

With an empty Metal cache, the first use of each pipeline stalls a frame while Metal compiles it. In Match-3D that is 1.5 s in the first frame and 0.6 s when the game starts. Almost all of it is the compile of the shader source, not of the pipeline.

One run cannot reach every shader, so record the game first and build from the recordings:

- `hylo record <folder>` opens the game to play. Each session adds one file to `hylo-shaders/` in the game's folder with the pipelines that no earlier file has. Commit that folder.
- `hylo record <folder> --scripts` runs every script in `hylo-shaders/` off screen instead, for CI. `--play script.ts` runs one from another folder. A script gets the [ScriptApi](src/script.ts) and names its parts with `step`, and the command prints how many pipelines each step added. [scenes.ts](../../examples/match-3d/hylo-shaders/scenes.ts) sets up each scene of Match-3D directly instead of playing until it happens.
- `--check` writes nothing and fails if a session uses a pipeline that is not recorded. `--replace` drops the earlier files, for example after a three.js update.

A recording is JSON with WGSL and complete WebGPU pipeline descriptors under SHA-256 keys ([src/recordings.ts](src/recordings.ts)). It names no GPU, system or Metal output, so sessions from different machines merge. A pipeline whose layout came from `getBindGroupLayout` cannot be recorded and is counted as `skipped`.

A pipeline that the page first makes after the first press of a pointer or key that follows the game's first picture is marked `later: true`. The splash page may then open the game before that pipeline is ready. The desktop app ignores the mark for now and waits for all of them. When recordings are merged, a pipeline keeps the mark only if every recording that has it is marked, so a recording without marks works as before. A press on a title screen that the game draws in its canvas counts too, so the pipelines of the first scene behind it are marked and may still be missing when a player starts quickly.

`hylo build` runs the app once, off screen, for `--shader-seconds` (4 by default, 0 to skip) or as long as the `--play` script, and then creates every recorded pipeline. [shaders.m](../../packages/host/webgpu/shaders.m) keeps each Metal shader source that wgpu compiles and adds each pipeline to a Metal binary archive. [src/shaders.ts](src/shaders.ts) packs them into the app's `shaders` folder with a manifest of SHA-256 hashes.

The app compiles the packed sources on other threads as it starts, and takes pipelines from the archive. A shader that the recording did not reach compiles as before. So does one whose file is missing or changed. The archive only works on the GPU and system build that made it. On any other Mac the app still compiles the packed sources early, and Metal builds the pipelines from them. The report of a run has the counts under `shaders`. Pass `--hylo-no-shaders` to run without them and `--hylo-trace` to see what each slow frame spent its time on. `--hylo-times` measures the frames and [the GPU](../host/blitz-dom/README.md#frame-and-gpu-times).

The app also ships the recording as `shaders/pipelines.json`. Before the game's code loads, it makes every recorded pipeline on other threads with a device of its own. Metal keeps the result, so the game's own pipelines are ready on any GPU and system build.

`createRenderPipelineAsync` and `createComputePipelineAsync` are real here: [async-pipelines.ts](../../packages/host/webgpu/async-pipelines.ts) makes them on other threads, while wgpu-bun would block. While recording they block, so that every pipeline is seen.

[src/scene-precache.ts](src/scene-precache.ts) changes three.js's WebGPU module in the build. After a render it looks for objects that the scene has but does not show, because they are hidden or out of view, and passes them to `compileAsync`. `--no-scene-precache` turns it off. It does not cover an object that is added in view, a material that changes later, shadow passes, or a scene with its own `onBeforeRender`. A recording covers those.

`--metallib` also compiles the sources with Xcode's Metal toolchain, so that the app compiles nothing. Without the toolchain the build says so and packs the sources. This path has not run on a machine with the toolchain yet.

The build prints which compiler made each shader. Today all of them come from the naga inside wgpu-native. The [Hylo shader compiler](../../native/shader/README.md) can now compile 25 of the 30 fragment shaders of Match-3D from their WGSL, and the app can use them when the shaders folder has a `hylo.json`. The build does not write that file yet.

## Workers

`new Worker` works as in a browser. The build compiles each worker into the app, also those that three.js's DRACOLoader and KTX2Loader make from text. If a page can start one from text that the build does not know, the app gets Bun's interpreter, about 9 MB, and the build names the script. [The design](../host/workers/DESIGN.md) has what can be sent, the numbers and the state on Hermes.

A `.wasm` file in the built page is compiled too, and the app finds the code by the file's bytes. WebAssembly from anywhere else is interpreted, which can be more than 10 times slower.

## Splash screen

The window opens with a splash page. It stays while the app prepares its pipelines, loads the game's code and runs the game's first frames out of sight, until one takes less than 40 ms. The window is transparent until macOS has its first frames, so it never shows black. Put `hylo-splash.html` in the game's folder or pass `--splash file`. `--splash none` shows none. `hylo splash <folder>` shows the page with made-up progress, and `--shot out.png` writes one frame.

The page is HTML and CSS without scripts. Its images (PNG, JPEG, WebP), fonts (TTF, OTF) and stylesheets come from files beside it and are built into the app. The host sets these on it:

| On the page | Value |
| --- | --- |
| `--progress` on the root element | 0 to 1, for example `width: calc(var(--progress) * 100%)` |
| `data-state` on the root element | `loading`, then `ready` |
| Text of `[data-progress]` elements | The progress as a percentage |
| Text of `[data-title]` elements | The game's title |

`ready` means that the game's own picture is ready to replace the page.

`<html data-min-ms="1500" data-exit-ms="300">` keeps the page for at least 1.5 s, and for 0.3 s after it is ready so that it can animate out. [src/splash.html](src/splash.html) is the built-in page.

## Store artwork

`hylo artwork . --target steam` lays out a local HTML and CSS page at each storefront size. Choose `steam` (the default), `wavedash`, `ios` or `android`. Like the splash page, it can use the game's own art, fonts and styles. It runs in headless Chrome with scripts disabled. Install Chrome, set `HYLO_CHROME` or run `hylo browser`. No native kit or game build is needed.

Start with `store-artwork.html` in the game folder. The viewport matches the destination pixels. Use media queries for aspect ratios and the root attributes `data-target` and `data-asset` for a specific composition. For example, with a background, transparent title and square icon in `art/`, the page can look like this.

```html
<!doctype html>
<style>
  body { margin: 0; height: 100vh; display: grid; place-items: center;
         background: url(art/scene.jpg) center / cover; }
  img { width: 62vw; max-height: 80vh; object-fit: contain; }
  @media (orientation: portrait) { img { align-self: start; margin-top: 9vh; width: 90vw; } }
  [data-asset=small] img { width: 94vw; }
  [data-asset=library-logo] body { background: transparent; }
  :is([data-asset=library-hero], [data-asset=product-page-header], [data-asset=search-results],
      [data-asset$="-icon"]) img { display: none; }
  [data-asset$="-icon"] body { background-image: url(art/icon.png); }
</style>
<img src="art/title.png" alt="">
```

For a different layout, Hylo looks first for `store-artwork/<target>/<asset>.html`, then `store-artwork/<target>.html`, then `store-artwork.html`. Use `--template path` to override every placement with one page. URLs resolve from the page or stylesheet, within the project. Remote resources are blocked. Hylo waits for images and fonts before capture. To preview a composition in a browser, set both attributes on `<html>` and resize its viewport.

Outputs are PNG unless marked JPG. The asset name is the filename without its extension.

| Target | Asset and viewport in pixels |
| --- | --- |
| [Steam store](https://partner.steamgames.com/doc/store/assets/standard) | `header` 920×430, `small` 462×174, `main` 1232×706, `vertical` 748×896 |
| [Steam library](https://partner.steamgames.com/doc/store/assets/libraryassets) | `library-capsule` 600×900, `library-header` 920×430, `library-hero` 3840×1240 without text, `library-logo` 1280×720 with a transparent background |
| [Steam icons](https://partner.steamgames.com/doc/store/assets/community) | `shortcut-icon` 256×256, `app-icon` 184×184 JPG |
| [Wavedash](https://docs.wavedash.com/publishing/metadata) | `cover` 1920×1080 JPG, full bleed with [only the game title](https://docs.wavedash.com/publishing/content-guidelines) |
| [iOS](https://developer.apple.com/help/app-store-connect/reference/app-information/creative-assets-specifications/) | `app-icon` 1024×1024, optional `product-page-header` 3840×1646 and `search-results` 3840×2560, all opaque |
| [Android](https://support.google.com/googleplay/android-developer/answer/9866151) | Google Play `app-icon` 512×512 RGBA up to 1024 KB and `feature-graphic` 1024×500 RGB |

Check Steam's small capsule at 120×45. Keep key subjects inside Apple's safe areas, 1646×661 at (1097, 493) in the header and 2168×1030 at (836, 765) in search. The [iOS icon goes into the app build](https://developer.apple.com/help/app-store-connect/manage-app-information/add-an-app-icon/). From the game folder, use `hylo build . --target ios --icon dist-artwork/ios/app-icon.png`. Google Play's store icon is separate from Android's adaptive launcher icon.

Files go into `dist-artwork/<target>/` or the exact folder named by `--out`. `--out` and `--template` accept paths relative to the game folder. Use a dedicated output folder per target. Reruns replace matching filenames after rendering the set and leave other files alone. Nothing is uploaded. Review crops, legibility and store rules before submission. Capture screenshots and preview videos separately from the running game.

## Window and page

`--title` sets the window's title. The default is the page's `<title>`. A run with `--hylo-offscreen` opens no window and plays no sound.

`localStorage` is saved in the player's data folder, under the app's id: `~/Library/Application Support/<id>` on macOS, `%APPDATA%\<id>` on Windows and `~/.local/share/<id>` on Linux. Set `app.id` before you share the app, because a new id starts with empty storage. An off-screen run saves nothing, unless `--hylo-data=<folder>` names a folder for it.

[src/fonts.ts](src/fonts.ts) downloads the stylesheets and web fonts at `https:` addresses that the page or its code names into the app, with what those stylesheets import. Packaged desktop pages and workers can fetch local files within the app's resources. The app itself loads no style from the network, but it gets the page's images from there as it runs, and a font that the build could not save. It can reach every server. With `--network "cdn.example.com,*.example.org"`, or `network: ["cdn.example.com"]` in the plugin, only these answer images, `fetch` and `WebSocket`, also after a redirect. `network: false` allows none. The build itself, and the page that it opens in Chrome, still reach every server. With `--preload "https://cdn.example.com/art/*"`, or `preload: [...]` in the plugin, [src/preload.ts](src/preload.ts) puts such images into the app, and the page keeps its addresses. It serves `<img>`, `new Image()` and CSS, but not `fetch`. A `*` means the addresses in the page's files and in its requests in Chrome. A stylesheet with rules is translated for Blitz like the game's own CSS, and the build warns about what Blitz cannot do in it, with the address and line. If a download fails, the build goes on and warns about what is missing. It also warns about a stylesheet with a syntax error, which is kept untranslated. A stylesheet URL that the code puts together at run time is not found. Check that each font's license allows a copy in an app.

In the app the page is a file, so `location` is a `file:` address and a request to the game's own server has nowhere to go. `--web-address https://play.example.com/`, or `webAddress` in the plugin, names the game's address on the web:

- `location`, `origin`, `document.baseURI` and a worker's `location` have that address.
- `fetch`, `<img>` and `<audio>` use the app's own files where it has them and the server for everything else. Relative CSS URLs still resolve against their bundled stylesheet.
- A relative `WebSocket` URL resolves against the page or worker and connects to the server.
- `WebSocket` sends the address's origin as `Origin`. So does `fetch` to another origin, or with a method other than GET and HEAD.
- `import.meta.url` and the assets that the build names stay addresses of the app's files.

An address without a file name at the end is a folder. For a phone it must be an `https:` address. `localStorage` does not depend on the address. With `--network`, the list must also have the server's host. The build warns when the game opens a `WebSocket` at an address made from `location` and there is no web address. `hylo dev` ignores the option, because its page already has a server. [web-address.ts](../host/workers/web-address.ts) decides where a request goes.

`backdrop-filter` works over the game's canvas. Blitz's renderer ignores it, so [backdrop.rs](../../packages/host/blitz-dom/src/backdrop.rs) splits the painted page there and [overlay.ts](../../packages/host/blitz-dom/overlay.ts) filters the picture between the layers. Elements that do not overlap share a layer. [cover.rs](../../packages/host/blitz-dom/src/cover.rs) finds the parts of the page that a layer draws to, and only those are blended over the game. The filtered area is the element's box without its rounded corners. An element inside a group with opacity, a filter or a blend mode has no backdrop.

## Tests

Run `bunx vitest run packages/bundler` for the unit tests. `bun run test:bundler` also checks scene precaching on [a small scene](test/fixtures/hidden-objects/main.js), builds [Match-3D](../../examples/match-3d/README.md), checks the executable's size, moves the app to another folder and plays it there. The play must compile no pipeline, although the build saw only the menu and the recordings. It also checks that the moved app uses its packed shaders and rejects a damaged archive. It needs the host's setup steps and `npm --prefix examples/match-3d ci`. `bun run verify:webgpu:async` checks pipelines made on other threads. `bun run verify:webgpu:shaders` compares the pixels of precompiled and normally compiled shaders and damages each kind of file. For another game pass `--play script.ts` and run the output with `--hylo-offscreen`. A page or library error gives a non-zero exit code.

`node packages/bundler/verify-workers.ts` starts workers in every way and compares the app with Chrome.

Not built yet: the Hylo optimizer passes and WebGL.
