// Runs `hylo dev` on a small game, edits its files and checks that each change
// reaches the running app. `verify-dev.ts ios|android <device>` does it on a phone.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { linkPackages } from "./test/link-packages.ts";

const [target, device] = process.argv.slice(2);
const phone = target ? ["--target", target, ...(device ? ["--device", device] : [])] : [];
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-dev-"));
const game = join(folder, "game");
cpSync(here("test/fixtures/hot"), game, { recursive: true });
linkPackages(here("../../examples/match-3d/node_modules"), game);
// Another server has the port, so the dev server takes the next one.
const other = createServer();
await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
const { port } = other.address() as AddressInfo;
writeFileSync(
  join(game, "vite.config.js"),
  `export default { cacheDir: "cache", server: { host: "127.0.0.1", port: ${port} } };`,
);
const write = (file: string, text: string) => writeFileSync(join(game, file), text);

const server = spawn(process.execPath, [here("src/cli.ts"), "dev", game, ...phone], {
  env: { ...process.env, HYLO_DEV_OFFSCREEN: "1" },
});
let log = "";
let read = 0;
for (const stream of [server.stdout, server.stderr])
  stream.setEncoding("utf8").on("data", (text: string) => (log += text));

/** Wait for new output that matches. */
async function until(pattern: RegExp): Promise<RegExpExecArray> {
  const limit = performance.now() + (target ? 60_000 : 20_000);
  while (performance.now() < limit && server.exitCode === null) {
    const match = pattern.exec(log.slice(read));
    if (match) {
      read += match.index + match[0].length;
      return match;
    }
    await new Promise((next) => setTimeout(next, 20));
  }
  throw new Error(`The app did not print ${pattern}:\n${log}`);
}

try {
  const [, boot] = await until(/^game (\S+) 1,0,0,1$/m);
  const start = performance.now();
  write("color.js", "export const color = [0, 1, 0, 1];\n");
  const [, same] = await until(/^game (\S+) 0,1,0,1$/m);
  const time = performance.now() - start;
  if (same !== boot) throw new Error("The update started the game again:\n" + log);
  write("style.css", "p {\n  color: lime;\n}\n");
  await until(/hot updated: \/style\.css/);

  write("color.js", "export const color = [;\n");
  await until(/Failed to reload|error/i);
  write("color.js", "export const color = [0, 0, 1, 1];\n");
  await until(/^game \S+ 0,0,1,1$/m);

  write("index.html", `<canvas id="game"></canvas><script type="module" src="/main.js"></script>`);
  const [, next] = await until(/^game (\S+) 0,0,1,1$/m);
  if (next === boot) throw new Error("A page change did not load the page again");
  if (!/http:\/\/127\.0\.0\.1:\d+/.test(log)) throw new Error("No address was printed:\n" + log);
  const stopped = new Promise((done) => server.once("exit", done));
  server.kill();
  const late = setTimeout(() => {
    server.kill("SIGKILL");
    throw new Error("The dev server did not stop within 5 s");
  }, 5000);
  await stopped;
  clearTimeout(late);
  console.log(`A change of the code reached the running app in ${time.toFixed(0)} ms`);
} finally {
  server.kill("SIGKILL");
  other.close();
  rmSync(folder, { recursive: true, force: true });
}
