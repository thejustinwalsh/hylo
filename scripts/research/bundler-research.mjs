import { readFileSync } from "node:fs";
import { resolveWindowAccess } from "../../packages/bundler/src/window-access.ts";

const scenes = readFileSync("examples/match-3d/hylo-shaders/scenes.ts", "utf8");
const splash = readFileSync("packages/bundler/src/splash.html", "utf8");
const repo = "https://github.com/thejustinwalsh/hylo";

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

export const bundlerImpact = "No shader compiles while Match-3D plays from its prepared set";

export const bundlerResearch = [
  {
    id: "shader-stalls",
    title: "Prepare shaders before the game starts",
    description:
      "The first use of a shader stops a frame while Metal compiles it. Play the game once, or script its scenes, and Hylo records every pipeline it creates. The app then makes those pipelines behind a loading screen.",
    impact: bundlerImpact,
    detail:
      "The verifier plays the built game and fails if the app compiles a shader library or a pipeline. A second check hides three objects from the first frame. They needed three pipelines when they appeared, and none after the bundled three.js prepared them, with the same pixels.",
    inLabel: "Recording script (excerpt)",
    input: excerpt(scenes, '  await step("menu"', '  await step("every gem"'),
    outLabel: "Verifier result",
    output: `Match-3D, prepared shaders
  libraries compiled during play   0
  pipelines compiled during play   0

Hidden objects, when first shown
  pipelines without preparation    3
  pipelines with preparation       0`,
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
  return `<figure class="recording"><video controls playsinline loop preload="none" poster="match-3d.jpg" width="1600" height="582" aria-label="The same Match-3D game in Chrome on the left and in the Hylo app on the right"><source src="match-3d.mp4" type="video/mp4"></video>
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
  <p>With the plugin, <code>vite build</code> writes the web build to <code>dist</code> and the native app to <code>dist-native</code>. On a system that cannot build apps yet, it warns and makes only the web build. The game must draw with WebGPU.</p>
  ${command("Add the plugin to vite.config.ts. The path leads to your Hylo checkout.", viteConfig)}
  <p>The bundler is not on npm yet, so <a href="#try">set up a checkout first</a>.</p>
  <h2 id="dev">Edit the running app</h2>
  <p>With the same plugin, <code>vite</code> also opens the game in a native window beside the dev server. A saved change reaches the window through Vite's hot updates, as it does in a browser tab. Set <code>dev: false</code> to serve only the web page.</p>
  <figure class="recording"><img src="hot-update.jpg" width="1600" height="520" loading="lazy" alt="Two captures of one native window. The game's title is purple, then larger and green.">
    <figcaption>One Match-3D window before and after a change to the title in <code>ui.css</code>. The game did not restart.</figcaption></figure>
  <p>Code updates in place where a module accepts them with <code>import.meta.hot</code>. Any other change starts the game again, as Vite reloads a page. A game that paints textures on a 2D canvas needs Google Chrome on the Mac, which draws them once.</p>
  <h2 id="bun">Build with Bun instead of Vite</h2>
  <p>The Bun plugin takes the same options, and <code>Bun.build</code> then writes both builds. The app gets the same settings and plugins as the web build. Hot updates in the native window need Vite.</p>
  ${command("Save this as build.ts beside index.html and run <code>bun build.ts</code>.", bunBuild)}
  <h2 id="app">Set the icon, name and version</h2>
  <p>The app's icon is the page's favicon, and its version comes from <code>package.json</code>. On a Mac the build makes a signed <code>.app</code>. On Windows the <code>.exe</code> has the icon and version. Linux apps have no icon yet. Both plugins take other values, and entitlements, in <code>app</code>. Set <code>app: false</code> to get a plain folder with the executable instead.</p>
  ${command("Give the app its own identifier before you share it.", appOptions)}
  <p>Without a certificate in <code>app.macos.identity</code>, the signature is only for the Mac that built the app. Notarization is not tested yet.</p>
  <h2>Or use the command line</h2>
  <p>The commands work with a Vite game and need no change to its config. Every plugin option has a flag, listed by <code>bun run hylo build --help</code>. The command does not read options from the Vite config. Run it in the Hylo checkout.</p>
  ${command("Open the game in a native window with hot updates.", "bun run hylo dev path/to/your-game")}
  ${command("Build the app from the folder that has your game's <code>index.html</code>.", "bun run hylo build path/to/your-game")}
  ${command("Play the game once to record its shaders. The next build prepares them.", "bun run hylo record path/to/your-game")}
  <h2 id="check">Find what an app cannot do</h2>
  <p>An app does not have every feature of a browser. The build warns about CSS, HTML, scripts and sound files that the app cannot reproduce, with the place in your source and what to use instead. A warning does not stop the build. An Oxlint and ESLint plugin shows the same for scripts in your editor: <a href="https://github.com/thejustinwalsh/hylo/blob/HEAD/packages/bundler/AGENTS.md#css-and-browser-apis">see how to set it up</a>.</p>
  ${command("List the warnings without a build. The command fails if there are any, for use in CI.", "bun run hylo check path/to/your-game")}
  <h2 id="phones">Build for phones and Linux</h2>
  <p>Without <code>--target</code> the app is for the system that builds it. The option also makes an iPhone or Android app, on a Mac with Apple silicon, and a Linux app from any system with Docker. Phone apps run in the iOS Simulator and the Android emulator. Nobody has tested one on a real phone yet, and some features are missing, such as file pickers.</p>
  ${command("An app for the iOS Simulator needs Xcode. For a real iPhone, also give <code>--profile</code> and <code>--sign</code>.", "bun run hylo build path/to/your-game --target ios")}
  ${command("An <code>.apk</code> for arm64 phones with Android 8 or newer needs the Android SDK and Java.", "bun run hylo build path/to/your-game --target android")}
  ${command("A Linux app builds in a Docker container. There is also <code>linux-arm64</code>.", "bun run hylo build path/to/your-game --target linux-x64")}
  <p>If the game uses WebAssembly, the Android build also needs the Android NDK 28 or newer. <code>hylo dev --target ios</code> and <code>--target android</code> open the game on a simulator, an emulator or an Android phone, with hot updates.</p>
  <h2 id="network">Choose the servers that the app reaches</h2>
  <p>An app can reach every server. With <code>network</code>, only the hosts in the list answer images, <code>fetch</code> and <code>WebSocket</code>. <code>network: false</code> allows none, and an Android app then does not ask for the internet permission. A phone app reaches only <code>https:</code> and <code>wss:</code> addresses.</p>
  <p>The app downloads the page's images from other servers as it runs and keeps them on the disk. <code>preload</code> puts such images into the app instead, and the game keeps its addresses. The build always copies web fonts into the app.</p>
  ${command("Both options also have flags: <code>--network</code>, <code>--no-network</code> and <code>--preload</code>.", networkOptions)}
  <h2 id="times">Measure frames and the GPU</h2>
  <p>Start a built desktop app with <code>--hylo-times</code>. When you close the window it prints the time between frames, the time of the game's code and the GPU time of each pass. The same measurement runs in Chrome, so you can compare both: <a href="https://github.com/thejustinwalsh/hylo/blob/HEAD/packages/host/blitz-dom/README.md#frame-and-gpu-times">read how</a>.</p>
  ${command("Measure for ten seconds.", "path/to/your-game/dist-native/your-game.app/Contents/MacOS/your-game --hylo-times --hylo-seconds=10")}</section>`;
}
