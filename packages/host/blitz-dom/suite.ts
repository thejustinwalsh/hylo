// The Blitz integration suite, against the library that apps ship. On each system:
//   bun suite.ts <package.json | folder with the libraries> [part...]
// The package.json is that of a project which has a platform package installed.
// Chrome is the reference: HYLO_CHROME names another one than the installed Chrome.
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findNativeFiles } from "../../bundler/src/native-files.ts";
import { platformOf } from "../../bundler/src/platforms.ts";

/** A folder for the pictures of both. */
const images = process.env.HYLO_SUITE_IMAGES;
const parts: Record<string, string[]> = {
  dom: ["dom-support.ts"],
  input: ["input-support.ts"],
  audio: ["audio-support.ts"],
  window: ["window-support.ts"],
  downloads: ["download-support.ts"],
  // Paints on a device of wgpu-native, as in an app, and reads the texture back.
  css: ["css-support.ts", "--check", ...(images ? [images] : [])],
  // The same with two pixels for each CSS pixel, as on a Retina display.
  retina: ["css-support.ts", "--check", "--scale=2", ...(images ? [join(images, "retina")] : [])],
  emoji: ["emoji-support.ts", ...(images ? [images] : [])],
  mutations: ["mutation-support.ts", "60"],
  // One page for each fault that ended an app or lost its picture. All pages take longer.
  probe: ["probe-support.ts", "--corrected"],
  gpu: ["../webgpu/release-objects-proof.ts"],
  "gpu-limits": ["gpu-limits-support.ts"],
  frame: ["frame-support.ts"],
  times: ["../webgpu/frame-times-proof.ts"],
  // Reads the sources of Blitz, which patch-crates.sh gets.
  ...(existsSync(join(import.meta.dir, "vendor/stylo")) && { api: ["api-support.ts"] }),
};
const [source, ...wanted] = Bun.argv.slice(2);
if (!source || wanted.some((name) => !parts[name])) {
  console.error(`usage: bun suite.ts <package.json | folder> [${Object.keys(parts).join("|")}]...`);
  process.exit(2);
}

const platform = platformOf();
// An app has every library in one folder, and each finds the others there.
const folder = mkdtempSync(join(tmpdir(), "hylo-suite-"));
const copy = (from: string, name: string) => cpSync(join(from, name), join(folder, name));
if (statSync(source).isDirectory()) {
  for (const name of [platform.wgpuLibraries.native, platform.libraries.window, platform.libraries.sdl])
    copy(resolve(source), name);
  const released = join(import.meta.dir, "../webgpu/node_modules", platform.wgpu, "lib");
  copy(platform.rebuilt ? resolve(source) : released, platform.wgpuLibraries.shim);
} else {
  const files = findNativeFiles(resolve(source));
  for (const name of new Set(Object.values(files.platform.libraries))) copy(files.libraries, name);
  const own = existsSync(join(files.libraries, platform.wgpuLibraries.native));
  copy(own ? files.libraries : files.wgpu, platform.wgpuLibraries.native);
  cpSync(files.shim, join(folder, platform.wgpuLibraries.shim));
  if (files.audio) cpSync(files.audio, join(folder, platform.audio));
}

const environment = {
  ...process.env,
  HYLO_NATIVE_LIB: folder,
  WGPU_BUN_IMPL: "wgpu-native",
  WGPU_NATIVE_LIB: join(folder, platform.wgpuLibraries.native),
  WGPU_BUN_SHIM_LIB: join(folder, platform.wgpuLibraries.shim),
  WGPU_BUN_ALLOW_UNTESTED_GENERATION: "1",
};
const names = wanted.length ? wanted : Object.keys(parts);
const failed: string[] = [];
const run = async (name: string) => {
  const [file, ...options] = parts[name]!;
  if (name === "window") options.push(join(folder, platform.libraries.sdl));
  const started = performance.now();
  // As in an app: Linux has its own build of the sound library.
  const binding = join(folder, platform.audio);
  const own = existsSync(binding);
  const preload = own ? ["--preload", join(import.meta.dir, "../webgpu/audio/native-binding.ts")] : [];
  const child = Bun.spawn([process.execPath, ...preload, join(import.meta.dir, file!), ...options], {
    env: { ...environment, ...(own && { HYLO_AUDIO_BINDING: binding }) },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 300_000,
  });
  const [out, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (code) failed.push(name);
  console.log(`\n== ${name}: ${code ? `FAILED with ${code}` : "passed"} in ${seconds} s`);
  console.log(code ? out + errors : out.trimEnd().split("\n").at(-1));
};
// Two at a time: each has a Chrome, and CI has few cores.
const queue = [...names];
const worker = async () => {
  for (let name = queue.shift(); name; name = queue.shift()) await run(name);
};
await Promise.all([worker(), worker()]);
rmSync(folder, { recursive: true, force: true });
console.log(
  failed.length
    ? `\nBlitz on ${platform.key}: ${failed.join(", ")} failed`
    : `\nBlitz on ${platform.key}: ${names.join(", ")} passed`,
);
process.exit(failed.length ? 1 : 0);
