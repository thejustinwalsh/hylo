// Runs a built page in Chrome and saves its 2D canvases, both as uploaded to
// WebGPU and as they are at the end for textures the first screen does not show.
// Usage: node bake.mjs dist/index.html [--report]
//        node bake.mjs http://localhost:5173/ --out=folder  Adds to a dev server's images.
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { createCanvasTracer } from "./canvas-trace.mjs";
import { openChrome } from "./chrome.mjs";

const [page, ...flags] = process.argv.slice(2);
if (!page) throw new Error("usage: node bake.mjs dist/index.html [--report]");
const served = /^https?:/.test(page);
const root = served
  ? resolve(flags.find((flag) => flag.startsWith("--out=")).slice(6))
  : dirname(resolve(page));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const file = join(root, path === "/" ? "index.html" : path);
  if (!file.startsWith(root + sep) || !existsSync(file)) return response.writeHead(404).end();
  response.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
  createReadStream(file).pipe(response);
}).listen(0, "127.0.0.1");
await new Promise((ready) => server.once("listening", ready));

// Chrome asks the player before a page can reach a server on this computer, such as the game's own
// while it is developed. Nobody can answer here.
const browser = await openChrome("draw the page's canvas textures", [
  "--disable-features=LocalNetworkAccessChecks",
]);
try {
  const tab = await browser.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  const own = served ? new URL(page).origin : `http://127.0.0.1:${server.address().port}`;
  // A build must not add scores, players or statistics to the game's real servers. The page can
  // read files from other hosts, which it may draw, but it sends nothing.
  const missing = new Set();
  /** The files that it gets from other servers, for the `preload` option. */
  const requested = new Set();
  tab.on("request", (request) => {
    const url = request.url();
    if (request.method() === "GET" && /^https?:/.test(url) && new URL(url).origin !== own)
      requested.add(url);
  });
  const miss = (method, url) => {
    const { origin, host, pathname } = new URL(url);
    missing.add(`${method} ${origin === own ? "" : host}${pathname}`);
  };
  await tab.route("**/*", (route) => {
    const request = route.request();
    if (["GET", "HEAD"].includes(request.method()) && request.resourceType() !== "ping")
      return route.fallback();
    miss(request.method(), request.url());
    return route.abort();
  });
  await tab.routeWebSocket(
    (url) => url.host !== new URL(own).host,
    (socket) => {
      miss("WebSocket", socket.url());
      void socket.close();
    },
  );
  tab.on("requestfailed", (request) => {
    if (new URL(request.url()).origin !== own) miss(request.method(), request.url());
  });
  tab.on("response", (response) => {
    const { origin, pathname } = new URL(response.url());
    // A path without an extension is a server's address, not a file that the build forgot.
    if (response.status() >= 400 && (origin !== own || !extname(pathname)))
      miss(response.request().method(), response.url());
  });
  await tab.addInitScript(`(${(create) => {
    const tracer = create();
    const contexts = new Map();
    const baked = new Map();
    // A native app has its fonts from the start. Load them here before the game
    // draws, or it would draw and measure text in another font first.
    const loadFonts = () =>
      Promise.all([...document.fonts].map((face) => face.load().catch(() => {})));
    globalThis.__hyloFonts = loadFonts;
    globalThis.__hyloText = () => tracer.measurements;
    addEventListener(
      "load",
      (event) => {
        const link = event.target;
        if (!(link instanceof HTMLLinkElement) || link.rel !== "stylesheet" || link.hyloFonts) return;
        event.stopImmediatePropagation();
        link.hyloFonts = true;
        void loadFonts().then(() => link.dispatchEvent(new Event("load")));
      },
      true,
    );
    const save = (canvas) => {
      const key = contexts.has(canvas) && tracer.key(canvas);
      if (key && !baked.has(key))
        baked.set(key, { png: canvas.toDataURL("image/png"), counts: tracer.counts(canvas) });
    };
    globalThis.__hyloBaked = () => {
      for (const canvas of contexts.keys()) save(canvas);
      return [...baked];
    };
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...options) {
      const context = getContext.call(this, type, ...options);
      if (type !== "2d" || !context) return context;
      if (!contexts.has(this)) contexts.set(this, tracer.trace(this, context));
      return contexts.get(this);
    };
    const upload = GPUQueue.prototype.copyExternalImageToTexture;
    GPUQueue.prototype.copyExternalImageToTexture = function (source, ...rest) {
      save(source.source);
      return upload.call(this, source, ...rest);
    };
  }})(${createCanvasTracer})`);
  // The page's own modules wait for the fonts of its first stylesheets.
  await tab.route(
    (url) => url.href === (served ? page : `${own}/`),
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /<script\b[^>]*\btype\s*=\s*["']?module\b[^>]*>\s*<\/script>/gi,
        (tag) => {
          const src = /\ssrc\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
          return src
            ? `<script type="module">await __hyloFonts(); await import(new URL(${JSON.stringify(src)}, document.baseURI).href);</script>`
            : tag;
        },
      );
      await route.fulfill({ response, body });
    },
  );
  await tab.goto(served ? page : `${own}/`, { waitUntil: "domcontentloaded" });
  // A page that asks a server again and again is never idle.
  await tab.waitForLoadState("networkidle", { timeout: 15_000 }).catch((error) => {
    if (error.name !== "TimeoutError") throw error;
  });
  await tab.waitForTimeout(Number(process.env.HYLO_BAKE_MS ?? 2000));
  if (errors.length) {
    const failure = "The page failed while baking: " + errors.join("; ");
    if (!missing.size) throw new Error(failure);
    // The page can fail only because it has no server here.
    console.error(
      `${failure}\nIt got no answer for ${[...missing].join(", ")}. The build goes on. ` +
        "Drawings that the page makes after such an answer can be missing.",
    );
  }
  const list = flags.find((flag) => flag.startsWith("--requests="))?.slice(11);
  if (list) writeFileSync(list, JSON.stringify([...requested]));
  const canvases = await tab.evaluate(() => globalThis.__hyloBaked());
  const out = join(root, "hylo-canvas");
  if (!served) rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const text = join(out, "text.json");
  const known = served && existsSync(text) ? JSON.parse(readFileSync(text, "utf8")) : {};
  writeFileSync(text, JSON.stringify({ ...known, ...(await tab.evaluate(() => __hyloText())) }));
  for (const [key, { png, counts }] of canvases) {
    const bytes = Buffer.from(png.slice(png.indexOf(",") + 1), "base64");
    writeFileSync(join(out, key + ".png"), bytes);
    console.log(key, bytes.length, "bytes");
    if (flags.includes("--report")) console.log("  ", JSON.stringify(counts));
  }
} finally {
  await browser.close();
  server.close();
}
