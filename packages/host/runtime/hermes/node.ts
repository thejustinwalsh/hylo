// What wgpu-bun and the host use of Node and Bun. The app links its libraries,
// so the files that wgpu-bun looks for are only names here.
import { setImmediate } from "./apis/timers.ts";
import { native, setExitCode } from "./native.ts";

const system = native.system;
export const linkedLibraries = { wgpu: "/linked/wgpu-native", shim: "/linked/wgpu-shim" };

Object.assign(globalThis, {
  process: {
    platform: system === "android" ? "android" : "darwin",
    arch: "arm64",
    env: {
      WGPU_BUN_IMPL: "wgpu-native",
      WGPU_NATIVE_LIB: linkedLibraries.wgpu,
      WGPU_BUN_SHIM_LIB: linkedLibraries.shim,
    } as Record<string, string | undefined>,
    memoryUsage: () => ({ rss: 0 }),
  },
  Bun: { inspect: (value: unknown) => (value instanceof Error ? value.stack : String(value)) },
  setImmediate,
  // native-window.ts makes a C string with it.
  Buffer: { from: (text: string) => new TextEncoder().encode(text) },
});

const none = (name: string) => () => {
  throw new Error(`Hylo on Hermes has no ${name}`);
};
// node:fs
export const existsSync = (path: string) =>
  path === linkedLibraries.wgpu || path === linkedLibraries.shim;
export const readFileSync = none("fs.readFileSync");
export const readdirSync = none("fs.readdirSync");
export const writeFileSync = none("fs.writeFileSync");
export const mkdirSync = none("fs.mkdirSync");
export const renameSync = none("fs.renameSync");
// node:zlib
export const deflateSync = none("zlib.deflateSync");
// node:crypto
export const createHash = none("crypto.createHash");
// node:os
export const homedir = none("os.homedir");
/** blitz-dom/quit.ts. An app on a phone ends when the system ends it. */
export function quit(code: number): never {
  setExitCode(code);
  throw new Error("The app has quit");
}
// node:url and node:path
export const fileURLToPath = (url: string) => decodeURIComponent(new URL(url).pathname);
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
