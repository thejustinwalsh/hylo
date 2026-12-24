// Runs a built page in Chrome and saves its 2D canvases, both as uploaded to
// WebGPU and as they are at the end for textures the first screen does not show.
// Usage: node bake.mjs dist/index.html [--report]
//        node bake.mjs http://localhost:5173/ --out=folder  Adds to a dev server's images.
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { createCanvasTracer } from "./canvas-trace.mjs";

const [page, ...flags] = process.argv.slice(2);
if (!page) throw new Error("usage: node bake.mjs dist/index.html [--report]");
const served = /^https?:/.test(page);
const root = served
  ? resolve(flags.find((flag) => flag.startsWith("--out=")).slice(6))
  : dirname(resolve(page));
const { chromium } = createRequire(import.meta.url)("playwright-core");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const file = join(root, path === "/" ? "index.html" : path);
  if (!file.startsWith(root + sep) || !existsSync(file)) return response.writeHead(404).end();
  response.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
  createReadStream(file).pipe(response);
}).listen(0, "127.0.0.1");
await new Promise((ready) => server.once("listening", ready));

// HYLO_CHROME names a browser. Otherwise use the Chrome that is installed.
// Then the Chromium that `playwright-core install chromium` downloads.
const browser = await chromium
  .launch(process.env.HYLO_CHROME ? { executablePath: process.env.HYLO_CHROME } : { channel: "chrome" })
  .catch((error) => (process.env.HYLO_CHROME ? Promise.reject(error) : chromium.launch()))
  .catch((error) => {
    throw new Error(
      "Google Chrome is needed to draw the page's canvas textures. Install it, or set HYLO_CHROME " +
        "to a Chromium browser. " + error.message.split("\n")[0],
    );
  });
try {
  const tab = await browser.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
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
    (url) => url.href === (served ? page : `http://127.0.0.1:${server.address().port}/`),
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
  await tab.goto(served ? page : `http://127.0.0.1:${server.address().port}/`);
  await tab.waitForLoadState("networkidle");
  await tab.waitForTimeout(Number(process.env.HYLO_BAKE_MS ?? 2000));
  if (errors.length) throw new Error("The page failed while baking: " + errors.join("; "));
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
