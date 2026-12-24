// Runs a page from a Vite dev server in the native window. It loads the modules
// that Vite makes for a browser, with Vite's own HMR client, so an update works
// as it does there. packages/bundler/src/dev.ts starts it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fontFile, fontStylesheets, saveStylesheets } from "../../../packages/bundler/src/fonts.ts";
import type { DevMessage } from "../../../packages/bundler/src/dev.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
import { openPage } from "./page.ts";
import "../webgpu/wgpu-source.ts";
import { quit } from "./quit.ts";

const [address, folder, ...flags] = process.argv.slice(2);
if (!address || !folder) throw new Error("usage: dev.ts <server address> <cache folder>");
const base = new URL(address);
const network = fetch;
const send = (message: DevMessage) => process.send!(message);
// The dev server is gone.
process.on("disconnect", () => quit(0));

async function get(url: URL | string, accept: string): Promise<Response> {
  const response = await network(url, { headers: { accept } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

/** The document reads no network, so save the web fonts that this text names. */
async function fonts(text: string) {
  const missing = fontStylesheets(text).filter(
    (url) => !existsSync(join(folder!, "hylo-fonts", fontFile(url))),
  );
  if (!missing.length) return;
  try {
    await saveStylesheets(missing, folder!);
  } catch (error) {
    console.warn("hylo: a web font is not available:", String(error));
  }
}

/** CSS as Blitz needs it, with the files that it names inside it. */
async function stylesheet(source: string, from: string): Promise<string> {
  let { css } = transformNativeCss(source);
  const names = new Set<string>();
  for (const [, a, b, c] of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    const name = a ?? b ?? c ?? "";
    if (name && !/^(?:data:|https:|#)/i.test(name)) names.add(name);
  }
  for (const name of names) {
    const response = await get(new URL(name, from), "*/*");
    const type = response.headers.get("content-type") ?? "application/octet-stream";
    const data = Buffer.from(await response.arrayBuffer()).toString("base64");
    css = css.replaceAll(name, `data:${type};base64,${data}`);
  }
  return css;
}

const inline: string[] = [];
const INLINE = "/@hylo-inline/";
async function load(path: string): Promise<string> {
  const url = new URL(path, base).href;
  let code = path.startsWith(INLINE)
    ? inline[Number(path.slice(INLINE.length))]!
    : await (await get(url, "*/*")).text();
  await fonts(code);
  // Vite's module for a stylesheet holds its text.
  const css = /^const __vite__css = (".*")$/m.exec(code);
  if (css) {
    const text = await stylesheet(JSON.parse(css[1]!), url);
    code = code.replace(css[0], () => "const __vite__css = " + JSON.stringify(text));
  }
  // The terminal shows errors. The overlay needs custom elements.
  if (path.startsWith("/@vite/client"))
    code = code.replace(/^const enableOverlay = .*$/m, "const enableOverlay = false;");
  // Bun gives import.meta.env and import.meta.hot its own meaning.
  return (
    `const __hylo_meta = { url: ${JSON.stringify(url)} };` +
    code.replace(/\bimport\.meta\b/g, "__hylo_meta")
  );
}

Bun.plugin({
  name: "hylo:dev",
  setup(build) {
    // Bun asks with the importer's namespace only for a `vite:` name, and puts a
    // slash before the importer of a dynamic import.
    const resolve = ({ path, importer }: { path: string; importer: string }) => {
      const from = /^\/?vite:(.*)$/.exec(importer)?.[1];
      const { href } = new URL(path.replace(/^vite:/, ""), new URL(from ?? "/", base));
      if (!href.startsWith(base.origin + "/")) throw new Error("A page cannot import " + href);
      return { path: href.slice(base.origin.length), namespace: "vite" };
    };
    build.onResolve({ filter: /.*/, namespace: "vite" }, ({ path, importer }) =>
      resolve({ path: path.startsWith("vite:") ? path : "vite:" + path, importer }),
    );
    build.onResolve({ filter: /.*/ }, ({ path, importer }) =>
      /^\/?vite:/.test(importer) ? resolve({ path, importer }) : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "vite" }, async ({ path }) => ({
      contents: await load(path),
      loader: "js",
    }));
  },
});

const source = await (await get(base, "text/html")).text();
await fonts(source);
const scripts: string[] = [];
const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
let html = source
  .replace(/(<script\b[^>]*>)([^]*?)<\/script>/gi, (_, tag: string, code: string) => {
    const src = attribute(tag, "src");
    if (src) scripts.push(src);
    else if (attribute(tag, "type") === "module") scripts.push(INLINE + (inline.push(code) - 1));
    return "";
  })
  .replace(/<link\b[^>]*>/gi, (tag) => {
    const href = attribute(tag, "href");
    if (attribute(tag, "rel")?.toLowerCase() !== "stylesheet" || !href) return "";
    // As a module, it gets updates.
    if (!/^https:/.test(href)) scripts.push(href);
    else return tag;
    return "";
  });
for (const [all, open, css] of [...html.matchAll(/(<style\b[^>]*>)([^]*?)<\/style>/gi)]) {
  const text = await stylesheet(css!, base.href);
  html = html.replace(all, () => `${open}${text}</style>`);
}

const { run } = openPage({
  title: /<title>([^<]*)/i.exec(source)?.[1]?.trim() || "Hylo",
  html,
  baseUrl: base.href,
  dev: {
    documentUrl: pathToFileURL(join(folder, "index.html")).href,
    reload() {
      send({ type: "reload" });
    },
  },
  drawing(name) {
    const file = join(folder, "hylo-canvas", name);
    if (existsSync(file)) return readFileSync(file);
    send({ type: "bake", key: name });
    return undefined;
  },
  storage: join(folder, "local-storage.json"),
  offscreen: flags.includes("--offscreen"),
});
Object.assign(globalThis, { window: globalThis, self: globalThis });
try {
  for (const script of scripts)
    await import("vite:" + new URL(script, base).href.slice(base.origin.length));
  send({ type: "loaded" });
} catch (error) {
  console.error(error);
  send({ type: "failed" });
}
await run();
quit(0);
