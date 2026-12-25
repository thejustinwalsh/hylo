// Builds a page that starts a worker in every way, and compares what it prints in
// Chrome, in an app compiled ahead of time, in one with Bun's usual runtime and
// beside a dev server. "loaders" does it with three.js's DRACOLoader and KTX2Loader.
// Usage: verify-workers.ts [app | no-aot | dev | bun | loaders | hermes]...
// "hermes" runs only when asked. It is a program without a window, and it needs what
// host/workers/hermes/test/build.sh names.
// HYLO_KTX2 is a texture for KTX2Loader. Without one, that loader is not tested.
import { execFileSync, spawn } from "node:child_process";
import {
  createReadStream,
  cpSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { linkPackages } from "./test/link-packages.ts";
import { openChrome } from "../host/blitz-dom/chrome.mjs";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const asked = process.argv.slice(2);
const wanted = asked.length ? asked : ["app", "no-aot", "dev", "bun", "loaders"];
const folder = mkdtempSync(join(tmpdir(), "hylo-workers-"));
// HYLO_VITE is a node_modules folder with another version of Vite.
const modules = process.env.HYLO_VITE ?? here("../../examples/match-3d/node_modules");
function copyGame(fixture: string): string {
  const game = join(folder, fixture, "game");
  cpSync(here("test/fixtures/" + fixture), game, { recursive: true });
  linkPackages(modules, game);
  return game;
}

/** The page in Chrome, from the web build of the same files. */
async function chrome(game: string): Promise<string[]> {
  execFileSync(process.execPath, [join(game, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: game,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript" };
  const server = createServer((request, response) => {
    const path = join(game, "dist", request.url === "/" ? "index.html" : request.url!);
    // Chrome has shared memory only on a page with these headers.
    response.setHeader("cross-origin-opener-policy", "same-origin");
    response.setHeader("cross-origin-embedder-policy", "require-corp");
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
    response.setHeader("content-type", types[extname(path)] ?? "application/octet-stream");
    createReadStream(path).pipe(response);
  }).listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready));
  const browser = await openChrome("compare the workers");
  try {
    const tab = await browser.newPage();
    const found: string[] = [];
    tab.on("console", (message) => found.push(message.text()));
    await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const limit = Date.now() + 60_000;
    while (!found.includes("worker: end") && Date.now() < limit) await tab.waitForTimeout(50);
    return found.filter((line) => line.startsWith("worker: "));
  } finally {
    await browser.close();
    server.close();
  }
}

/** What a command prints until the page has started its last worker. */
async function output(command: string, args: string[]): Promise<string[]> {
  const child = spawn(command, args, {
    env: { ...process.env, HYLO_DEV_OFFSCREEN: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let log = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (log += text));
  const limit = Date.now() + 60_000;
  while (!log.includes("worker: end") && Date.now() < limit && child.exitCode === null)
    await new Promise((next) => setTimeout(next, 50));
  child.kill();
  return log.split("\n").filter((line) => line.startsWith("worker: "));
}
const run = (executable: string) => output(executable, ["--hylo-offscreen"]);
const dev = (game: string) => output(process.execPath, [here("src/cli.ts"), "dev", game]);
function app(game: string, ...flags: string[]): Promise<string[]> {
  const command = [here("src/cli.ts"), "build", game, "--shader-seconds", "0", ...flags];
  execFileSync(process.execPath, command, { stdio: ["ignore", "ignore", "inherit"] });
  return run(join(game, "dist-native/game.app/Contents/MacOS/game"));
}

const hermesTest = here("../host/workers/hermes/test/app.sh");
const hermesOut = here("../../.reports/hermes-workers/");
function hermes(game: string, name: string): Promise<string[]> {
  execFileSync(hermesTest, [game, name], { stdio: ["ignore", "ignore", "inherit"] });
  process.env.HYLO_FILES = join(hermesOut, name, "page/");
  return output(join(hermesOut, name, "run"), []);
}
/** Workers from a text that the build does not know, and SharedArrayBuffer. */
const notOnHermes = /: (?:a Blob|a Blob as a module|a data URL|importScripts|shared memory): /;

/** A game that builds with Bun has its workers as entrypoints. */
function bun(): Promise<string[]> {
  const plain = join(folder, "plain");
  cpSync(here("test/fixtures/workers/shared.ts"), join(plain, "shared.ts"));
  cpSync(here("test/fixtures/workers/inline.ts"), join(plain, "worker.ts"));
  writeFileSync(join(plain, "index.html"), `<script type="module" src="./main.ts"></script>`);
  writeFileSync(
    join(plain, "main.ts"),
    `const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
worker.onmessage = ({ data }) => console.log("worker: new URL: " + JSON.stringify(data) + "\\nworker: end");
worker.postMessage([20, new Map([[1, 2]])]);`,
  );
  writeFileSync(
    join(plain, "build.ts"),
    `import { native } from ${JSON.stringify(here("src/bun.ts"))};
await Bun.build({
  entrypoints: ["index.html", "worker.ts"],
  outdir: "dist",
  minify: true,
  plugins: [native({ name: "game", shaderSeconds: 0 })],
});`,
  );
  execFileSync("bun", ["build.ts"], { cwd: plain, stdio: ["ignore", "ignore", "inherit"] });
  return run(join(plain, "dist-native/game.app/Contents/MacOS/game"));
}

/** three.js's decoders, and a shape from its own encoder. */
async function addLoaderFiles(game: string): Promise<void> {
  const three = join(realpathSync(join(modules, "three")), "examples/jsm");
  const files = join(game, "public");
  for (const name of [
    "draco/draco_decoder.js",
    "draco/draco_wasm_wrapper.js",
    "draco/draco_decoder.wasm",
    "basis/basis_transcoder.js",
    "basis/basis_transcoder.wasm",
  ])
    cpSync(join(three, "libs", name), join(files, name));
  if (process.env.HYLO_KTX2) {
    cpSync(process.env.HYLO_KTX2, join(files, "texture.ktx2"));
    process.env.VITE_KTX2 = "1";
  }
  const load = createRequire(import.meta.url);
  // The encoder is a CommonJS file in a package of modules.
  cpSync(join(three, "libs/draco/draco_encoder.js"), join(game, "encoder.cjs"));
  Object.assign(globalThis, { DracoEncoderModule: load(join(game, "encoder.cjs")) });
  const { DRACOExporter } = await import(
    pathToFileURL(join(three, "exporters/DRACOExporter.js")).href
  );
  const { Mesh, TorusKnotGeometry } = await import(
    pathToFileURL(join(three, "../../build/three.module.js")).href
  );
  const shape = new Mesh(new TorusKnotGeometry(1, 0.3, 200, 30));
  writeFileSync(join(files, "shape.drc"), new DRACOExporter().parse(shape, {}));
}

function compare(name: string, expected: string[], found: string[]): boolean {
  const wrong = expected.filter((line, index) => found[index] !== line);
  console.log(
    `${name}: ${expected.length - wrong.length} of ${expected.length} lines are as in Chrome`,
  );
  for (const line of wrong)
    console.log(`  Chrome ${line}\n  ${name}    ${found[expected.indexOf(line)] ?? "nothing"}`);
  return wrong.length === 0;
}
async function inChrome(game: string): Promise<string[]> {
  const lines = await chrome(game);
  if (lines.at(-1) !== "worker: end" || lines.some((line) => line.includes("no answer")))
    throw new Error("The page does not work in Chrome:\n" + lines.join("\n"));
  return lines;
}

try {
  let ok = true;
  const names = wanted.filter((name) => name !== "loaders");
  if (names.length) {
    const game = copyGame("workers");
    const expected = await inChrome(game);
    for (const name of names) {
      let found: string[];
      if (name === "dev") found = await dev(game);
      else if (name === "bun") found = await bun();
      else if (name === "hermes") found = await hermes(game, "fixture");
      else found = await app(game, ...(name === "no-aot" ? ["--no-aot"] : []));
      const some = expected.filter((line) => /: (?:new URL: |end$)/.test(line));
      if (name === "hermes") {
        const able = (line: string) => !notOnHermes.test(line);
        ok = compare(name, expected.filter(able), found.filter(able)) && ok;
      } else ok = compare(name, name === "bun" ? some : expected, found) && ok;
    }
  }
  if (wanted.includes("loaders")) {
    const game = copyGame("worker-loaders");
    await addLoaderFiles(game);
    const expected = await inChrome(game);
    ok = compare("loaders, app", expected, await app(game)) && ok;
    ok = compare("loaders, dev", expected, await dev(game)) && ok;
    if (wanted.includes("hermes"))
      ok = compare("loaders, hermes", expected, await hermes(game, "loaders")) && ok;
  }
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
