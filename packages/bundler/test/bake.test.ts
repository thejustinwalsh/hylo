import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const script = join(import.meta.dirname, "../../host/blitz-dom/bake.mjs");
let folder: string;
let server: Server;
let asked: string[];
let address: string;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "hylo-bake-"));
  asked = [];
  server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    response.setHeader("access-control-allow-origin", "*");
    if (request.url === "/down") response.writeHead(503).end();
    // This one never answers.
    else if (request.url !== "/slow") response.end("6");
  });
  server.on("upgrade", (request, socket) => {
    asked.push(`WebSocket ${request.url}`);
    socket.destroy();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

/** Bake a page with a drawing and this script. */
async function bake(code: string) {
  writeFileSync(
    join(folder, "index.html"),
    `<!doctype html><script type="module">
      const draw = (size) => document.createElement("canvas").getContext("2d").fillRect(0, 0, size, size);
      draw(4);
      const server = "http://${address}";
      ${code}
    </script>`,
  );
  const [status, text] = await new Promise<[number, string]>((done) =>
    execFile(
      process.execPath,
      [script, join(folder, "index.html")],
      { env: { ...process.env, HYLO_BAKE_MS: "200" } },
      (error, _, stderr) => done([error ? 1 : 0, stderr]),
    ),
  );
  let drawings = 0;
  try {
    drawings = readdirSync(join(folder, "hylo-canvas")).filter((name) =>
      name.endsWith(".png"),
    ).length;
  } catch {}
  return { failed: status !== 0, text, drawings };
}

test("a page sends nothing to other hosts, and the build goes on", async () => {
  const result = await bake(`
    navigator.sendBeacon(server + "/seen", "1");
    new WebSocket(server.replace("http", "ws") + "/room");
    await fetch(server + "/scores", { method: "POST", body: "1" });
  `);
  expect(result).toMatchObject({ failed: false, drawings: 1 });
  expect(result.text).toContain(`POST ${address}/scores`);
  expect(asked).toEqual([]);
}, 60_000);

test("a page can draw what it reads from another host", async () => {
  const result = await bake(`draw(Number(await (await fetch(server + "/size")).text()));`);
  expect(result).toEqual({ failed: false, text: "", drawings: 2 });
  expect(asked).toEqual(["GET /size"]);
}, 60_000);

test("a server that does not work is a warning", async () => {
  const down = `const answer = await fetch(server + "/down"); if (!answer.ok) throw new Error("no levels");`;
  const result = await bake(down);
  expect(result).toMatchObject({ failed: false, drawings: 1 });
  expect(result.text).toContain("no levels");
  expect(result.text).toContain(`GET ${address}/down`);
  // The game's own server is not there while it builds.
  const own = await bake(`JSON.parse(await (await fetch("/api/player")).text());`);
  expect(own).toMatchObject({ failed: false, drawings: 1 });
  expect(own.text).toContain("GET /api/player");
}, 60_000);

test("a request without an answer does not stop the build", async () => {
  expect(await bake(`void fetch(server + "/slow");`)).toMatchObject({ failed: false, drawings: 1 });
  expect(asked).toEqual(["GET /slow"]);
}, 60_000);

test("a page with a fault of its own fails the build", async () => {
  const result = await bake(`missing();`);
  expect(result.failed).toBe(true);
  expect(result.text).toContain("missing is not defined");
}, 60_000);
