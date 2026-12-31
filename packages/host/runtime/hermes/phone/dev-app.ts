// The main program of the app that `hylo dev --target ios|android` starts. It gets the page and its
// modules from Vite's dev server on the computer, with hot updates, and shows errors over the page.
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { builtins } from "../../../workers/builtins.ts";
import "../../../workers/embind.ts";
import { installWorkers } from "../../../workers/worker.ts";
import { endApp, native } from "../native.ts";
import {
  connect,
  devFolder,
  DevSocket,
  forwardConsole,
  shareTexts,
  trace,
  send,
  useNetwork,
  type DevPage,
} from "./dev-channel.ts";
import { load, serveModules } from "./dev-modules.ts";
import { workerOf } from "./dev-worker-name.ts";
import type { Display } from "./manifest.ts";
import { cacheFolder } from "./browser-state.ts";
import { openPage } from "./page.ts";

const start = (globalThis as unknown as { hyloDevApp: { id: string; display: Display } })
  .hyloDevApp;
const folder = devFolder();
const files = new Map<string, Uint8Array>();

const clearError = () => document.getElementById("hylo-dev-error")?.remove();
/** The last error, over the page, until the next update or a tap. */
function showError(message: string): void {
  clearError();
  const box = document.createElement("div");
  box.id = "hylo-dev-error";
  box.setAttribute(
    "style",
    "position:fixed;left:0;right:0;bottom:0;max-height:60%;overflow:auto;z-index:2147483647;" +
      "box-sizing:border-box;padding:16px 16px 40px;background:#2a0d12;color:#ffd7dc;" +
      "border-top:3px solid #ff4d5e;font:13px/1.45 monospace;white-space:pre-wrap",
  );
  box.textContent = message;
  box.addEventListener("click", () => box.remove());
  document.body.append(box);
}

function text(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const stack = error.stack ?? "";
  return stack.includes(error.message) ? stack : `${error}\n${stack}`;
}

async function open(page: DevPage): Promise<void> {
  provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
  for (const [name, bytes] of files) {
    const path = `${folder}/${name}`;
    native.makeFolder(path.slice(0, path.lastIndexOf("/")));
    const reason = native.writeFile(path, bytes.slice().buffer);
    if (reason) console.error(`hylo: ${path}: ${reason}`);
  }
  useNetwork(page.base);
  shareTexts();
  serveModules(page.base);
  const reload = () => send({ type: "reload" });
  const { run } = openPage({
    title: page.title,
    html: page.html,
    display: start.display,
    baseUrl: page.base,
    dev: { documentUrl: "file://" + encodeURI(folder) + "/index.html", reload },
    storage: folder + "/local-storage.json",
    cache: cacheFolder(start.id) + "/dev",
    drawing(name) {
      const file = files.get("hylo-canvas/" + name);
      if (!file) send({ type: "bake", key: name });
      return file;
    },
  });
  Object.assign(globalThis, {
    window: globalThis,
    self: globalThis,
    parent: globalThis,
    top: globalThis,
    frames: globalThis,
    // The dev server is on this Mac, and the app has only its own connection to it.
    WebSocket: new Proxy(WebSocket, {
      construct: (type, [url, protocols]: [string | URL, string[]?]) =>
        new URL(url, page.base).host === new URL(page.base).host
          ? new DevSocket(url, protocols)
          : new type(url, protocols),
    }),
  });
  Object.assign(globalThis.window, builtins);
  installWorkers({ href: page.base, base: page.base, module: workerOf(page.base) });
  const failed = (error: unknown) => void trace(text(error)).then(showError, () => {});
  window.addEventListener("error", (event) => failed(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => failed(event.reason));
  // Vite's client shows an error in a custom element, which this document does not have.
  DevSocket.onMessage = (text) => {
    const message = JSON.parse(text) as {
      type: string;
      err?: { message: string; id?: string; frame?: string; loc?: { file?: string; line: number } };
    };
    if (message.type === "update") clearError();
    if (message.type !== "error" || !message.err) return;
    const { message: reason, frame = "" } = message.err;
    showError(reason.includes(frame) ? reason : `${reason}\n${frame}`);
  };
  const loadAll = async () => {
    let loaded = true;
    for (const script of page.scripts) {
      const url = new URL(script, page.base);
      try {
        await load(url.href.slice(url.origin.length));
      } catch (error) {
        // As in browsers, the next one runs.
        loaded = false;
        console.error(error);
        failed(error);
        send({ type: "failed", message: String(error) });
      }
    }
    if (loaded) send({ type: "loaded" });
  };
  await run([loadAll]);
  endApp();
}

const port = Number(native.env("HYLO_DEV"));
if (!port)
  throw new Error(
    "This app shows a page of `hylo dev`. Start it with that command, not by its icon.",
  );
connect(port, (message, body) => {
  if (message.type === "file") files.set(message.name, body);
  else if (message.type === "page") void open(message).catch((error) => console.error(error));
});
forwardConsole();
