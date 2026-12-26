// What wgpu-bun and the host use of Node and Bun. The app links its libraries,
// so the files that wgpu-bun looks for are only names here.
import { setImmediate } from "./apis/timers.ts";
import { native, setExitCode } from "./native.ts";

const system = native.system;
export const linkedLibraries = { wgpu: "/linked/wgpu-native", shim: "/linked/wgpu-shim" };

/** What blitz-dom/media.ts uses of a Buffer, for the images of `hylo dev`. */
class Bytes extends Uint8Array {
  override toString(encoding?: "base64"): string {
    if (encoding !== "base64") return new TextDecoder().decode(this);
    let text = "";
    // An argument list has a limit.
    for (let at = 0; at < this.length; at += 8192)
      text += String.fromCharCode(...this.subarray(at, at + 8192));
    return btoa(text);
  }
}

Object.assign(globalThis, {
  process: {
    // browser-state.ts picks the folder of localStorage by it.
    platform: system === "android" ? "android" : "darwin",
    arch: "arm64",
    env: {
      WGPU_BUN_IMPL: "wgpu-native",
      WGPU_NATIVE_LIB: linkedLibraries.wgpu,
      WGPU_BUN_SHIM_LIB: linkedLibraries.shim,
      // wgpu-bun 29.1 refuses wgpu-native 30 unless told, see one-wgpu/README.md.
      WGPU_BUN_ALLOW_UNTESTED_GENERATION: native.calls?.dom_share_device ? "1" : undefined,
      XDG_DATA_HOME: native.dataFolder() || undefined,
      XDG_CACHE_HOME: native.cacheFolder?.() || undefined,
    } as Record<string, string | undefined>,
    memoryUsage: () => ({ rss: 0 }),
  },
  Bun: { inspect: (value: unknown) => (value instanceof Error ? value.stack : String(value)) },
  setImmediate,
  // native-window.ts makes a C string with it.
  Buffer: {
    from: (source: string | Uint8Array) =>
      typeof source === "string" ? new TextEncoder().encode(source) : new Bytes(source),
    // node-web-audio-api joins the channels of a ScriptProcessorNode with it.
    concat: (parts: Uint8Array[]) => {
      const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      return all;
    },
  },
});

const none = (name: string) => () => {
  throw new Error(`Hylo on Hermes has no ${name}`);
};
// node:fs
export const existsSync = (path: string | URL) => {
  const file = path instanceof URL ? fileURLToPath(path) : path;
  return file === linkedLibraries.wgpu || file === linkedLibraries.shim || native.exists(file);
};
export function readFileSync(path: string, encoding?: "utf8"): string | Uint8Array {
  const bytes = native.readFile(path);
  if (!bytes) throw new Error("No file " + path);
  return encoding ? new TextDecoder().decode(bytes) : new Uint8Array(bytes);
}
const done = (what: string, path: string, reason: string | undefined) => {
  if (reason) throw new Error(`${what} ${path}: ${reason}`);
};
export const writeFileSync = (path: string, data: string | Uint8Array) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  done("write", path, native.writeFile(path, bytes.slice().buffer as ArrayBuffer));
};
export const mkdirSync = (path: string) => done("make the folder", path, native.makeFolder(path));
export const renameSync = (from: string, to: string) =>
  done("rename", from, native.rename(from, to));
export const readdirSync = none("fs.readdirSync");
export const statSync = none("fs.statSync");
export const rmSync = none("fs.rmSync");
export function mkdtempSync(start: string): string {
  const path = start + Math.random().toString(36).slice(2);
  mkdirSync(path);
  return path;
}
// node:zlib
export const deflateSync = none("zlib.deflateSync");
// node:crypto
export const createHash = none("crypto.createHash");
// node:os
export const EOL = "\n";
export const homedir = () => native.env("HOME") ?? "/";
/** For input.sh. An app on a phone has no `/tmp`. */
export const tmpdir = () => native.dataFolder() || "/tmp";
/** blitz-dom/quit.ts. An app on a phone ends when the system ends it. */
export function quit(code: number): never {
  // The script goes on to the end of its task, as in a browser.
  if (native.restarts()) return undefined as never;
  setExitCode(code);
  throw new Error("The app has quit");
}
// node:url and node:path
export const fileURLToPath = (url: string | URL) => decodeURIComponent(new URL(url).pathname);
export const dirname = (path: string) => path.replace(/\/[^/]*$/, "") || "/";
export const resolve = (...paths: string[]) => {
  const parts: string[] = [];
  for (const part of paths.join("/").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
};
export const join = resolve;
export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const relative = none("path.relative");
export default { dirname, join, resolve };
