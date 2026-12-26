// Builds a page with a list of hosts, and checks that the app reaches these and no other: in the
// page and in a worker, for images, fetch, redirects and WebSocket. Then the same beside a dev server.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
/** What reached each server. */
const seen: Record<string, string[]> = { allowed: [], other: [] };
const serve = (name: string): ReturnType<typeof Bun.serve> =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request, server) {
      const { pathname, searchParams } = new URL(request.url);
      seen[name]!.push(pathname);
      if (pathname === "/socket")
        return server.upgrade(request) ? undefined : new Response("", { status: 400 });
      const headers = { "access-control-allow-origin": "*" };
      const to = searchParams.get("to");
      if (to)
        return new Response("", {
          status: Number(searchParams.get("status") ?? 302),
          headers: { ...headers, location: to },
        });
      if (pathname.endsWith(".png")) return new Response(picture, { headers });
      const secret = request.headers.get("authorization") ?? "none";
      return new Response([request.method, await request.text(), secret].join(), { headers });
    },
    websocket: { message() {}, open: (socket) => void socket.send("hello") },
  });
const [allowed, other] = [serve("allowed"), serve("other")];
const [good, bad] = [allowed, other].map(({ port }) => `http://127.0.0.1:${port}`) as [
  string,
  string,
];

/** Runs in the page and in the worker. */
const script = `
const good = ${JSON.stringify(good)}, bad = ${JSON.stringify(bad)};
const text = (url, init) => fetch(url, init).then((r) => r.text().then((t) => [t, r.redirected, new URL(r.url).pathname].join()), (e) => e.name);
const socket = (url) => new Promise((done) => {
  try {
    const s = new WebSocket(url.replace("http", "ws") + "/socket");
    s.onmessage = (e) => { done(e.data); s.close(); };
    // The build closes a socket without an error.
    s.onerror = s.onclose = () => done("error");
  } catch (e) { done(e.name); }
});
export const all = async () => ({
  plain: await text(good + "/a"),
  sent: await text(good + "/a", { method: "POST", body: "hi", headers: { authorization: "me" } }),
  again: await text(good + "/b?to=/c&status=307", { method: "POST", body: "hi" }),
  asGet: await text(good + "/b?to=/c", { method: "POST", body: "hi" }),
  request: await text(new Request(good + "/a", { method: "PUT", body: "x" })),
  stopped: await text(good + "/a", { signal: AbortSignal.abort() }),
  data: await fetch("data:,own").then((r) => r.text()),
  other: await text(bad + "/fetch"),
  redirect: await text(good + "/r?to=" + encodeURIComponent(bad + "/redirect")),
  socket: await socket(good),
  otherSocket: await socket(bad),
});
`;
const expected = {
  plain: "GET,,none,false,/a",
  sent: "POST,hi,me,false,/a",
  again: "POST,hi,none,true,/c",
  asGet: "GET,,none,true,/c",
  request: "PUT,x,none,false,/a",
  stopped: "AbortError",
  data: "own",
  other: "TypeError",
  redirect: "TypeError",
  socket: "hello",
  otherSocket: "SecurityError",
};
const main = `
import { all } from "./all.js";
const image = (url) => new Promise((done) => {
  const i = document.createElement("img");
  i.onload = () => done("load"); i.onerror = () => done("error");
  i.src = url; document.body.append(i);
});
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
const inWorker = new Promise((done) => (worker.onmessage = (e) => done(e.data)));
worker.onerror = (e) => console.log("worker: " + e.message);
const page = await all();
const images = [await image(good + "/i.png"), await image(bad + "/i.png"), await image(bad + "/pre-" + "a.png")];
console.log("result " + JSON.stringify({ page, worker: await inWorker, images }));
`.replace(
  "const image",
  `const good = ${JSON.stringify(good)}, bad = ${JSON.stringify(bad)};\nconst image`,
);

const folder = mkdtempSync(join(tmpdir(), "hylo-network-"));
const game = join(folder, "game");
mkdirSync(game);
const hosts = new URL(good).host;
const write = (name: string, code: string) => writeFileSync(join(game, name), code);
write("package.json", '{"name":"game","type":"module"}');
write(
  "index.html",
  `<!doctype html><title>t</title><body><div style="width:9px;height:9px;background:url(${bad}/background.png)"></div><script type="module" src="./main.js"></script>`,
);
write("all.js", script);
write("main.js", main);
write("worker.js", 'import { all } from "./all.js";\nall().then((result) => postMessage(result));');
write(
  "vite.config.ts",
  `import { native } from ${JSON.stringify(here("src/vite.ts"))};\nexport default { plugins: [native({ network: [${JSON.stringify(hosts)}] })] };`,
);

function check(where: string, output: string, preloaded: string): void {
  const line = /^.*result (\{.*\})$/m.exec(output)?.[1];
  if (!line) throw new Error(`${where}: the page gave no result:\n${output}`);
  const wanted = { page: expected, worker: expected, images: ["load", "error", preloaded] };
  if (!Bun.deepEquals(JSON.parse(line), wanted))
    throw new Error(`${where}: got ${line}\nwanted ${JSON.stringify(wanted)}`);
  if (seen.other!.length) throw new Error(`${where}: the app reached ${seen.other!.join(" ")}`);
  if (!output.includes("the build does not allow"))
    throw new Error(`${where}: nothing says why:\n${output}`);
}
/** Waits for the result, and then a little for what comes late. */
async function output(command: string, args: string[], env = {}): Promise<string> {
  const child = spawn(command, args, { env: { ...process.env, ...env }, cwd: game });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (text += data));
  for (const end = Date.now() + 40_000; Date.now() < end && !/result \{.*\}\n/.test(text); )
    await Bun.sleep(100);
  await Bun.sleep(500);
  child.kill();
  return text;
}
try {
  const cli = here("src/cli.ts");
  // Not spawnSync, because the servers of this process must answer the build.
  const build = async (...more: string[]) => {
    const child = Bun.spawn(
      [process.execPath, cli, "build", game, "--no-app", "--shader-seconds", "0", ...more],
      { stdout: "ignore", stderr: "pipe" },
    );
    const stderr = await new Response(child.stderr).text();
    return { status: await child.exited, stderr };
  };
  const wrong = await build("--network", good);
  if (wrong.status === 0 || !wrong.stderr.includes("is not a host"))
    throw new Error(`A wrong host built: ${wrong.stderr}`);
  const built = await build("--network", hosts, "--preload", bad + "/pre-*");
  if (built.status !== 0) throw new Error(`The page did not build:\n${built.stderr}`);
  // The build looks at the page in Chrome.
  console.log("the build reached:", seen.other!.splice(0).join(" ") || "nothing");
  const flags = ["--hylo-offscreen", `--hylo-data=${folder}`];
  check("app", await output(join(game, "dist-native/game"), flags), "load");
  check(
    "dev",
    await output(process.execPath, [cli, "dev", game], { HYLO_DEV_OFFSCREEN: "1" }),
    "error",
  );
  console.log("network: the app and the dev server reach the allowed host only");
} finally {
  await Promise.all([allowed.stop(true), other.stop(true)]);
  rmSync(folder, { recursive: true, force: true });
}
