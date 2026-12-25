// Builds a page that starts a worker in every way, and compares what it prints in
// Chrome, in an app compiled ahead of time, in one with Bun's usual runtime and
// beside a dev server.
// Usage: verify-workers.ts [app | no-aot | dev | bun]...
import { execFileSync, spawn } from "node:child_process";
import {
  createReadStream,
  cpSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openChrome } from "../host/blitz-dom/chrome.mjs";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const asked = process.argv.slice(2);
const wanted = asked.length ? asked : ["app", "no-aot", "dev", "bun"];
const folder = mkdtempSync(join(tmpdir(), "hylo-workers-"));
const game = join(folder, "game");
cpSync(here("test/fixtures/workers"), game, { recursive: true });
// HYLO_VITE is a node_modules folder with another version of Vite.
const modules = process.env.HYLO_VITE ?? here("../../examples/match-3d/node_modules");
symlinkSync(modules, join(game, "node_modules"));

/** The page in Chrome, from the web build of the same files. */
async function chrome(): Promise<string[]> {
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
const dev = () => output(process.execPath, [here("src/cli.ts"), "dev", game]);
function app(...flags: string[]): Promise<string[]> {
  const command = [here("src/cli.ts"), "build", game, "--shader-seconds", "0", ...flags];
  execFileSync(process.execPath, command, { stdio: ["ignore", "ignore", "inherit"] });
  return run(join(game, "dist-native/game.app/Contents/MacOS/game"));
}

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

try {
  const expected = await chrome();
  if (expected.at(-1) !== "worker: end" || expected.some((line) => line.includes("no answer")))
    throw new Error("The page does not work in Chrome:\n" + expected.join("\n"));
  let failed = false;
  for (const name of wanted) {
    const found =
      name === "dev"
        ? await dev()
        : name === "bun"
          ? await bun()
          : await app(...(name === "no-aot" ? ["--no-aot"] : []));
    const compared =
      name === "bun" ? expected.filter((line) => line.includes(" new URL: ")) : expected;
    const wrong = compared.filter((line, index) => found[index] !== line);
    failed ||= wrong.length > 0;
    console.log(
      `${name}: ${compared.length - wrong.length} of ${compared.length} lines are as in Chrome`,
    );
    for (const line of wrong)
      console.log(`  Chrome ${line}\n  ${name}    ${found[compared.indexOf(line)] ?? "nothing"}`);
  }
  if (failed) process.exitCode = 1;
} finally {
  rmSync(folder, { recursive: true, force: true });
}
