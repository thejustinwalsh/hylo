// Builds a game with the Vite plugin and with the Bun plugin, as a game's own
// build script does, and runs the app that each makes.
// Usage: verify-vite.ts [vite | bun]
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingApis, missingMethods } from "./src/missing-apis.ts";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const tools = process.argv.slice(2);
for (const tool of tools.length ? tools : ["vite", "bun"]) verify(tool);

function verify(tool: string) {
  const folder = mkdtempSync(join(tmpdir(), `hylo-${tool}-`));
  try {
    const game = join(folder, "game");
    cpSync(join(repository, "packages/bundler/test/fixtures/hidden-objects"), game, {
      recursive: true,
    });
    // Bun does not find Vite's second config file when node_modules itself is a link.
    const installed = join(repository, "examples/match-3d/node_modules");
    mkdirSync(join(game, "node_modules"));
    for (const name of readdirSync(installed))
      if (name !== ".vite-temp")
        symlinkSync(join(installed, name), join(game, "node_modules", name));
    rmSync(join(game, "vite.config.js"));
    const plugin = JSON.stringify(join(repository, `packages/bundler/src/${tool}.ts`));
    if (tool === "bun")
      writeFileSync(
        join(game, "build.ts"),
        `import { native } from ${plugin};
await Bun.build({
  entrypoints: ["index.html"],
  outdir: "dist",
  minify: true,
  splitting: true,
  define: { WIDTH: "123" },
  plugins: [native({ name: "game", shaderSeconds: 1 })],
});
`,
      );
    else
      writeFileSync(
        join(game, "vite.config.ts"),
        `import { native } from ${plugin};
export default {
  build: { target: "esnext" },
  define: { WIDTH: "123" },
  plugins: [native({ name: "game", shaderSeconds: 1 })],
};
`,
      );
    // Vite links the styles of a module that the game imports later, and waits for them.
    mkdirSync(join(game, "panel"));
    writeFileSync(
      join(game, "panel/panel.css"),
      ".panel { width: 123px; height: 45px }\n.name { border-image: linear-gradient(red, blue) 9 }\n",
    );
    writeFileSync(
      join(game, "panel/panel.js"),
      `import "./panel.css";
const panel = document.createElement("div");
panel.className = "panel";
document.body.appendChild(panel);
const { width, height } = panel.getBoundingClientRect();
if (width !== WIDTH || height !== 45) throw new Error("The panel is " + width + " by " + height);
// The build saves how wide this text is, and the host has no 2D renderer to measure it.
if (!document.fonts.check("20px Arial")) throw new Error("The fonts are not ready");
const canvas = document.createElement("canvas");
canvas.width = canvas.height = 64;
const context = canvas.getContext("2d");
context.font = "20px Arial";
context.fillText("Hylo", (64 - context.measureText("Hylo").width) / 2, 40);
window.__label(canvas);
// The build warns about each of these, so the app must not have it.
const has = (path) => path.split(".").reduce((value, name) => value?.[name], globalThis) != null;
const present = [
  ...${JSON.stringify(Object.keys(missingApis))}.filter(has),
  ...${JSON.stringify(Object.keys(missingMethods))}.filter((name) => canvas[name] != null),
];
// The build also runs the page in Chrome.
if (!navigator.userAgent.includes("Chrome")) {
  if (present.length) throw new Error("The app has " + present.join(", "));
  console.log("missing APIs checked");
}
// Each kind of image reaches the GPU with its own pixels.
const png = await new Promise((resolve) => {
  const image = new Image(20, 30);
  image.onload = () => resolve(image);
  image.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
});
if (png.width !== 20 || png.naturalWidth !== 1) throw new Error("The image is " + png.width + " wide");
const data = new ImageData(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), 1);
const { device } = window.__renderer.backend;
const colours = [];
for (const source of [png, await createImageBitmap(png), await createImageBitmap(data, 0, 1, 1, 1)]) {
  const texture = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: 0x17 });
  device.queue.copyExternalImageToTexture({ source }, { texture }, [1, 1]);
  const buffer = device.createBuffer({ size: 256, usage: 9 });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: 256 }, [1, 1]);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(1);
  colours.push([...new Uint8Array(buffer.getMappedRange(), 0, 4)].join());
}
if (colours.join(" ") !== "255,0,0,255 255,0,0,255 4,5,6,255") throw new Error("The images are " + colours.join(" "));
console.log("images uploaded");
console.log("panel styled");
// The native library calls the listener.
const field = document.createElement("input");
field.addEventListener("focus", () => console.log("field focused"));
document.body.append(field);
field.focus();
field.remove();
// A WAV file with 0.05 seconds of silence.
const wav = new Uint8Array(844);
new Uint32Array(wav.buffer, 0, 11).set([
  0x46464952, 836, 0x45564157, 0x20746d66, 16, 0x10001, 8000, 16000, 0x100002, 0x61746164, 800,
]);
const sound = new Audio(URL.createObjectURL(new Blob([wav], { type: "audio/wav" })));
sound.onended = () => console.log("sound played");
sound.play().catch((error) => console.log("no sound: " + error));
localStorage.setItem("runs", Number(localStorage.getItem("runs")) + 1);
console.log("run " + localStorage.getItem("runs"));
console.log("cookie " + document.cookie);
document.cookie = "kept=yes; max-age=1000";
`,
    );
    appendFileSync(
      join(game, "main.js"),
      `window.__label = (canvas) =>
  scene.add(new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas) })));
window.__renderer = renderer;
await import("./panel/panel.js");
`,
    );
    const command =
      tool === "bun"
        ? ["bun", "build.ts"]
        : [process.execPath, join(game, "node_modules/vite/bin/vite.js"), "build"];
    const log = execFileSync(command[0]!, command.slice(1), {
      cwd: game,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 120_000,
    });
    if (!log.includes("warning: border-image") || !log.includes("panel/panel.css:2:9"))
      throw new Error("The build did not warn about the styles:\n" + log);
    if (!existsSync(join(game, "dist/index.html"))) throw new Error("There is no web build");
    const left = readdirSync(game).filter((name) => name.startsWith("dist-native."));
    if (left.length) throw new Error("The build left " + left.join(", "));

    const play = () =>
      execFileSync(
        join(game, "dist-native/game.app/Contents/MacOS/game"),
        ["--hylo-offscreen", "--hylo-seconds=2", "--hylo-data=" + join(game, "data")],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
      );
    const output = play();
    const again = play();
    if (!output.includes("run 1") || !again.includes("run 2"))
      throw new Error("The app did not keep localStorage for its next run");
    if (output.includes("cookie kept") || !again.includes("cookie kept=yes"))
      throw new Error("The app did not keep a cookie for its next run");
    const report = JSON.parse(output.trim().split("\n").at(-1)!) as {
      presented: number;
      errors: string[];
    };
    if (report.errors.length) throw new Error(report.errors.join("\n"));
    if (!output.includes("missing APIs checked")) throw new Error("The APIs were not checked");
    if (!output.includes("field focused")) throw new Error("The app got no focus event");
    if (!output.includes("sound played")) throw new Error("The app played no sound");
    if (!output.includes("images uploaded")) throw new Error("No image reached the GPU");
    if (!output.includes("panel styled")) throw new Error("The game's lazy styles did not load");
    if (!report.presented) throw new Error("The app drew no frame");
    console.log(
      `${tool}: one build made the web page and an app that drew ${report.presented} frames`,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
