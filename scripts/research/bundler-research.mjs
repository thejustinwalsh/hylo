import { readFileSync } from "node:fs";
import { resolveWindowAccess } from "../../packages/bundler/src/window-access.ts";

const scenes = readFileSync("examples/match-3d/hylo-shaders/scenes.ts", "utf8");
const splash = readFileSync("packages/bundler/src/splash.html", "utf8");
const repo = "https://github.com/thejustinwalsh/hylo";
const checkedRelease = "faba6f98bfa952e5216885116435de49d9a45399";
const releaseSource = `${repo}/blob/${checkedRelease}`;
const nativeChecks = `${repo}/actions/runs/52132821417`;

function excerpt(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < from) throw new Error("Bundler example excerpt not found: " + start);
  return source.slice(from, to).replace(/^ {2}/gm, "").trim();
}

const page = `const size = window.innerWidth;
window.__game = () => game;
if (typeof window !== "undefined") {
  start(window.devicePixelRatio);
}`;
const rewritten = resolveWindowAccess(page);
if (rewritten.dynamic.length) throw new Error("The window example is not static");

export const bundlerImpact = "No new pipelines compiled during the recorded Match-3D playthrough";

export const bundlerResearch = [
  {
    id: "shader-stalls",
    title: "Prepare shaders before the game starts",
    description:
      "Creating a pipeline can stall a frame. Play the game or script its scenes to record the pipelines those paths use. Hylo prepares the recorded pipelines while the loading screen is visible.",
    impact: bundlerImpact,
    detail:
      "The macOS verifier checks that the app loads Metal libraries, uses its pipeline archive, and compiles zero new pipelines during play. A separate three.js test reveals three hidden objects. With preparation, their first appearance triggers zero pipeline compilations and produces the same pixels.",
    inLabel: "Recording script (excerpt)",
    input: excerpt(scenes, '  await step("menu"', '  await step("every gem"'),
    outLabel: "Verifier result",
    output: `Match-3D, prepared shaders
  pipelines compiled during play   0

Hidden objects, when first shown
  pipelines without preparation    at least 3
  pipelines with preparation       0
  captured frame                   identical`,
    source: "examples/match-3d/hylo-shaders/scenes.ts",
    reference: "packages/bundler/verify.ts",
  },
  {
    id: "native-build",
    title: "Build an app from a web project",
    description:
      "Give Hylo the folder that has your game's index.html. It runs the project's own Vite config, then compiles the page's code and the native host into one executable.",
    impact: "One folder that runs without a browser or Node",
    detail:
      "Match-3D's source has no Hylo code. The bundler draws canvas textures into image files during the build, copies the Google Fonts that the page names, and compiles the code with Bun. The verifier moves the finished app to another folder and plays it there.",
    inLabel: "Command",
    input: "hylo build examples/match-3d",
    outLabel: "App folder",
    output: `match-3d      The game, its styles and the host
lib/          WebGPU, window and document libraries
shaders/      Recorded shaders and pipelines
resources/    Images, fonts and other assets`,
    source: "packages/bundler/src/build.ts",
    reference: "packages/bundler/verify.ts",
  },
  {
    id: "loading-screen",
    title: "Use your own loading screen",
    description:
      "Put hylo-splash.html beside index.html to replace the built-in loading screen. It is an HTML and CSS page, and the app sets its progress as a CSS variable.",
    impact: "The loading screen stays until the game draws its first smooth frames",
    detail:
      "The window opens when the loading screen is drawn. The game's first frames run out of sight, and the screen closes after one of them takes less than 40 ms. Run hylo splash to see the page with made-up progress.",
    inLabel: "The built-in page (excerpt)",
    input:
      excerpt(splash, "    .bar {", "  </style>") +
      "\n\n" +
      excerpt(splash, "    <h1", "  </body>"),
    outLabel: "Set by the app",
    output: `--progress        0 to 1
data-state        loading, then ready
[data-title]      The game's title
[data-progress]   The progress as a percentage`,
    source: "packages/bundler/src/splash.html",
    reference: "packages/bundler/test/splash.test.ts",
  },
  {
    id: "window-access",
    title: "Keep unused runtime code out of the app",
    description:
      "Bun can leave out the runtime features that a program never names. Web code often reads them through window, which hides the names, so the bundler points each use at the global object.",
    impact: "Static window access becomes direct global access",
    detail:
      "The build warns about each place that reads the window by a name known only at run time. Those places can keep features in the app that it does not use. This output comes from the bundler's own rewrite.",
    inLabel: "Page code",
    input: page,
    outLabel: "Code that Bun compiles",
    output: rewritten.code,
    source: "packages/bundler/src/window-access.ts",
    reference: "packages/bundler/test/window-access.test.ts",
  },
];

export function bundlerHero() {
  return `<figure id="recording" class="recording"><video controls playsinline loop preload="none" poster="match-3d.jpg" width="1600" height="582" aria-label="The same Match-3D game in Chrome on the left and in the Hylo app on the right"><source src="match-3d.mp4" type="video/mp4"></video>
    <figcaption>Match-3D in Chrome (left) and as a Hylo app (right). Both windows were recorded together on one Mac, with the same pieces and the same scripted moves. The sound is from the Hylo app.</figcaption></figure>`;
}

const viteConfig = `import { defineConfig } from "vite";
import { native } from "../hylo/packages/bundler/src/vite.ts";

export default defineConfig({
  plugins: [native({ title: "My game" })],
});`;

const bunBuild = `import { native } from "../hylo/packages/bundler/src/bun.ts";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  plugins: [native({ title: "My game" })],
});`;

const appOptions = `native({
  title: "My game",
  app: { id: "com.example.game", version: "1.2.0", icon: "icon.png" },
})`;

const networkOptions = `native({
  network: ["api.example.com", "*.example.org"],
  preload: ["https://cdn.example.com/art/*"],
})`;

export function bundlerRun() {
  const command = (label, code) =>
    `<p>${label}</p><div class="step"><pre><code>${code}</code></pre><button type="button" aria-label="Copy command">Copy</button></div>`;
  return `<section class="optimizer-setup" id="vite"><h2>Add it to your Vite project</h2>
  <p>Use the native plugin from a <a href="#try">Hylo checkout</a> with a game that draws in WebGPU. On a supported desktop host, <code>vite build</code> writes the web build to <code>dist</code> and the native app to <code>dist-native</code>. Other hosts receive a warning and the web build.</p>
  ${command("Add the plugin to <code>vite.config.ts</code> and adjust the path to your Hylo checkout.", viteConfig)}
  <h2 id="dev">Edit the running app</h2>
  <p><code>vite</code> opens a native window beside the dev server. Modules that accept <code>import.meta.hot</code> update in place. Other edits restart the game. Set <code>dev: false</code> to serve just the web page.</p>
  <figure class="recording"><img src="hot-update.jpg" width="1600" height="520" loading="lazy" alt="Two captures of one native window. The game's title is purple, then larger and green.">
    <figcaption>One Match-3D window before and after a change to the title in <code>ui.css</code>. The game did not restart.</figcaption></figure>
  <h2 id="bun">Build with Bun</h2>
  <p>The Bun plugin accepts the same native options and writes both builds. Use Vite if you need hot updates in the native window.</p>
  ${command("Save this as build.ts beside index.html and run <code>bun build.ts</code>.", bunBuild)}
  <h2 id="app">Set the icon, name and version</h2>
  <p>The app starts with the page favicon and the version from <code>package.json</code>. Set <code>app</code> to supply an identifier, version, icon, or platform entitlements. Use <code>app: false</code> for a plain executable folder.</p>
  ${command("Give the app its own identifier before you share it.", appOptions)}
  <p>A macOS build uses an ad hoc signature by default. Set <code>app.macos.identity</code> to sign with a certificate. Notarization still needs testing.</p>
  <h2 id="cli">Use the command line</h2>
  <p>Run these commands in the Hylo checkout. The CLI runs the game's Vite configuration and reads Hylo options from flags. Use <code>bun run hylo build --help</code> to list them.</p>
  ${command("Open the game in a native window with hot updates.", "bun run hylo dev path/to/your-game")}
  ${command("Build the app from the folder that has your game's <code>index.html</code>.", "bun run hylo build path/to/your-game")}
  ${command("Play the game once to record its shaders. The next build prepares them.", "bun run hylo record path/to/your-game")}
  <p>Record the menus, effects, and other scenes players will see. The <a href="${releaseSource}/packages/bundler/verify.ts">Match-3D archive check</a> and the <a href="${releaseSource}/packages/bundler/verify-scenes.ts">hidden-object check</a> exercise two ways to prepare pipelines before they appear on screen.</p>
  <h2 id="check">Check browser compatibility</h2>
  <p>Build warnings name unsupported CSS, HTML, script, and audio features and point to the source. Use the <a href="${releaseSource}/packages/bundler/AGENTS.md#css-and-browser-apis">Oxlint or ESLint adapter</a> to see script warnings in your editor.</p>
  ${command("List the warnings without a build. The command fails if there are any, for use in CI.", "bun run hylo check path/to/your-game")}
  <h2 id="targets">Choose a build target</h2>
  <p>The experimental bundler builds from a source checkout. <a href="${nativeChecks}">Release CI</a> builds and runs the test game on macOS arm64, Windows x64, Linux x64 and arm64, and Steam Runtime 4 x64.</p>
  <h3 id="desktop">macOS, Windows and Linux</h3>
  <p>The default build uses your desktop host. Apple silicon uses Metal and Windows x64 uses Direct3D 12. Generic Linux uses Vulkan and targets a Debian baseline with glibc 2.31. Its x64 and arm64 targets build in Docker.</p>
  ${command("Choose a generic Linux target.", "bun run hylo build path/to/your-game --target linux-x64\nbun run hylo build path/to/your-game --target linux-arm64")}
  <p>CI runs Linux tests on software Vulkan. Use <code>--no-aot</code> with that driver. Generic Linux ahead-of-time builds still need real-GPU validation. See the <a href="${releaseSource}/packages/bundler/AGENTS.md">desktop build guide</a> for the target matrix and prerequisites.</p>
  <h3 id="phones">iOS and Android</h3>
  <p>Experimental phone builds run from a Hylo checkout on an Apple silicon Mac. iOS release builds compile the game ahead of time with Static Hermes. Android release builds use Hermes bytecode by default. Add <code>--aot</code> to compile the game and its bundled workers ahead of time on Android as well.</p>
  <p>The default release kit builds the pinned lean Hermes VM with the JIT disabled. Install Xcode for iOS, or the Android SDK, Java and NDK 28 or newer for Android. The <a href="${repo}/blob/release/packages/bundler/native/hermes/PLAN.md#kits">mobile kit guide</a> covers LLVM 22 and the native host libraries.</p>
  ${command("After setting up the host prerequisites, build the iOS Simulator or Android release kit.", "packages/bundler/native/hermes/kit.sh ios-sim release\npackages/bundler/native/hermes/kit.sh android release")}
  ${command("Build for the iOS Simulator with Xcode. A device build needs the <code>ios</code> release kit, a provisioning profile and a signing identity.", "bun run hylo build path/to/your-game --target ios")}
  ${command("Build an arm64 APK as bytecode or with Static Hermes. The <code>--aot</code> option and builds with WebAssembly require Android NDK 28 or newer.", "bun run hylo build path/to/your-game --target android\nbun run hylo build path/to/your-game --target android --aot")}
  <p>Use <code>hylo dev --target ios</code> or <code>hylo dev --target android</code> with the corresponding development kit for hot updates.</p>
  <p>In the earlier <a href="${releaseSource}/packages/bundler/native/hermes/PLAN.md#L997-L1010">12-second Match-3D measurements</a>, the iOS Simulator delivered <strong>59.2–59.3 FPS</strong> across two runs and the Android emulator with its JIT enabled delivered <strong>58.1–58.2 FPS</strong> across three.</p>
  <h3 id="android-render-passes">Inside a 90 Hz Android render loop</h3>
  <p>A 90 Hz display gives the game <strong>11.11 ms</strong> to deliver each frame. In one physical Moto G trace, Static Hermes recorded <strong>1,482,496 WebGPU commands</strong> in JavaScript and sent them to native code in <strong>13,289 batches</strong>. That averages 112 commands per replay call across six render pass methods.</p>
  <p>The writer packs up to 256 commands at a time. A scissor change, for example, flushes earlier draws before changing the clipping rectangle. The native host checks resource handles and plays the commands in order. The GPU still has to draw every object.</p>
  <p>We trained Static Hermes on gameplay, then measured four 65-second runs on the same phone. Android’s SurfaceFlinger recorded <strong>76.6 FPS with direct calls</strong> and <strong>76.1 FPS with batches</strong> on average. Reversing the test order reversed the winner. Both paths delivered 95% of frames within 22.3 ms. Direct calls remain the default.</p>
  <p>The <a href="${repo}/tree/release/packages/host/webgpu/packets#static-hermes-integration">packet recorder</a> is opt-in. Build the phone kit with <code>HYLO_GPU_PACKETS=1</code> to try it. For <a href="${repo}/blob/release/packages/bundler/AGENTS.md">profile-guided optimization</a>, train on representative gameplay and rebuild with the matching profile after each code change.</p>
  <h3 id="steam">Steam Runtime 4 and Steam Deck</h3>
  <p>The <code>steam</code> target uses Docker, Valve's pinned Steam Linux Runtime 4 SDK, and the dedicated x64 kit. It uses Bun's JIT by default. <a href="${nativeChecks}">CI runs a packaged game inside Steam Runtime 4</a>. Physical Deck validation is pending.</p>
  ${command("Build the game and preview the upload plan without contacting the Deck.", "bun run hylo build path/to/your-game --target steam --name my-game\nbun run hylo deploy path/to/your-game/dist-steam --target steam-deck --device my-deck --name my-game --dry-run")}
  ${command("Configure the OpenSSH host and verify its host key, then upload with rsync.", "bun run hylo deploy path/to/your-game/dist-steam --target steam-deck --device my-deck --name my-game")}
  <p>Add the printed path as a non-Steam shortcut on the Deck and select Steam Linux Runtime 4.0. Later uploads keep the same shortcut path. See the <a href="${releaseSource}/README.md#steam-deck-and-linux">Steam setup notes</a> for container inputs and custom launchers.</p>
  <h2 id="network">Choose the servers that the app reaches</h2>
  <p>Use <code>network</code> to allow only named hosts for runtime images, <code>fetch</code>, and <code>WebSocket</code>. Set <code>network: false</code> to block runtime network access. Phone apps use HTTPS and secure WebSocket URLs.</p>
  <p>Use <code>preload</code> to package selected remote images while keeping their original URLs in the game. The build tries to copy referenced web fonts. Check the fonts' redistribution terms before shipping.</p>
  ${command("The CLI exposes <code>--network</code>, <code>--no-network</code>, and <code>--preload</code>.", networkOptions)}
  <h2 id="times">Measure frames and the GPU</h2>
  <p>Start a desktop app with <code>--hylo-times</code> to report frame intervals, time spent running game code, and GPU time per pass. The <a href="${releaseSource}/packages/host/blitz-dom/README.md#frame-and-gpu-times">timing guide</a> shows how to run the same comparison in Chrome.</p>
  ${command("Measure for ten seconds.", "path/to/your-game/dist-native/your-game.app/Contents/MacOS/your-game --hylo-times --hylo-seconds=10")}</section>`;
}
