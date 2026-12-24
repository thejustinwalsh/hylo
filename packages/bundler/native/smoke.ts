// Loads the libraries of an installed platform package the way an app does,
// opens a window and asks its graphics API for an adapter. Run it with the
// pinned Bun: bun smoke.ts <package.json that lists the platform package> [--no-window]
import { CString, dlopen, ptr } from "bun:ffi";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findNativeFiles } from "../src/native-files.ts";

const [manifest, ...flags] = process.argv.slice(2);
if (!manifest) throw new Error("usage: bun smoke.ts <package.json> [--no-window]");
const files = findNativeFiles(resolve(manifest));
const { platform } = files;

// An app has every library in one folder, and each finds the others there.
const folder = mkdtempSync(join(tmpdir(), "hylo-smoke-"));
const copy = (from: string, names: object) => {
  for (const name of Object.values(names) as string[]) cpSync(join(from, name), join(folder, name));
};
copy(files.wgpu, platform.wgpuLibraries);
copy(files.libraries, platform.libraries);
cpSync(files.shim, join(folder, platform.wgpuLibraries.shim));
const report: Record<string, unknown> = { platform: platform.key, bun: Bun.version };
try {
  // Windows looks for a DLL's imports beside the executable, not beside the
  // DLL. SDL and wgpu load first, and then satisfy the window library by name.
  const sdl = dlopen(join(folder, platform.libraries.sdl), {
    SDL_GetVersion: { args: [], returns: "i32" },
  }).symbols;
  report.sdl = sdl.SDL_GetVersion();
  const wgpu = dlopen(join(folder, platform.wgpuLibraries.native), {
    wgpuGetVersion: { args: [], returns: "u32" },
    wgpuCreateInstance: { args: ["ptr"], returns: "ptr" },
    wgpuInstanceRelease: { args: ["ptr"], returns: "void" },
    wgpuAdapterRelease: { args: ["ptr"], returns: "void" },
  }).symbols;
  report.wgpu = "0x" + wgpu.wgpuGetVersion().toString(16);
  // The shim and the audio binding: on Linux the package's own builds.
  const shim = dlopen(join(folder, platform.wgpuLibraries.shim), {
    wgpu_bun_shim_abi_version: { args: [], returns: "u32" },
  }).symbols;
  report.shim = shim.wgpu_bun_shim_abi_version();
  if (files.audio) report.audio = Object.keys(require(files.audio)).length;
  const window = dlopen(join(folder, platform.libraries.window), {
    hylo_window_error: { args: [], returns: "cstring" },
    // The signatures are copies of the host's. The game jobs test the host's own.
    hylo_window_create: { args: ["ptr", "ptr", "i32", "i32", "bool", "bool"], returns: "ptr" },
    hylo_window_set_opacity: { args: ["ptr", "f32"], returns: "i32" },
    hylo_pipeline_start: { args: ["ptr", "ptr", "bool"], returns: "ptr" },
    hylo_window_close: { args: ["ptr"], returns: "void" },
    hylo_window_pump: { args: ["ptr"], returns: "i32" },
    hylo_window_metrics: { args: ["ptr", "ptr"], returns: "i32" },
    hylo_window_request_adapter: { args: ["ptr"], returns: "ptr" },
    hylo_window_preferred_format: { args: ["ptr"], returns: "u32" },
  }).symbols;
  const dom = dlopen(join(folder, platform.libraries.dom), {
    dom_new: { args: ["ptr", "usize", "ptr", "usize", "u32", "u32", "f32"], returns: "ptr" },
    dom_layer: { args: ["ptr", "u32", "ptr", "ptr", "usize"], returns: "bool" },
    dom_free: { args: ["ptr"], returns: "void" },
    dom_query: { args: ["ptr", "u32", "ptr", "usize", "ptr", "usize"], returns: "usize" },
  }).symbols;

  const html = Buffer.from("<!doctype html><html><body><p id=a>one</p><p>two</p></body></html>");
  const base = Buffer.from("file:///smoke/index.html");
  const document = dom.dom_new(ptr(html), html.length, ptr(base), base.length, 320, 240, 1);
  if (!document) throw new Error("dom_new returned null");
  const selector = Buffer.from("p");
  const found = new Uint32Array(8);
  report.paragraphs = Number(
    dom.dom_query(document, 0, ptr(selector), selector.length, ptr(found), found.length),
  );
  dom.dom_free(document);
  if (report.paragraphs !== 2) throw new Error("the document has two paragraphs");

  if (!flags.includes("--no-window")) {
    const fail = (step: string): never => {
      throw new Error(`${step}: ${new CString(window.hylo_window_error() as never)}`);
    };
    const instance = wgpu.wgpuCreateInstance(null);
    if (!instance) throw new Error("wgpuCreateInstance returned null");
    const handle =
      // Hidden and in the background, as an off-screen run opens it.
      window.hylo_window_create(instance, ptr(Buffer.from("Hylo smoke\0")), 320, 240, true, true) ??
      fail("create window");
    const adapter = window.hylo_window_request_adapter(handle) ?? fail("request adapter");
    const sizes = new Int32Array(4);
    if (window.hylo_window_pump(handle) < 0 || !window.hylo_window_metrics(handle, ptr(sizes)))
      fail("pump");
    report.window = [...sizes];
    report.format = ["none", "bgra8unorm", "rgba8unorm"][
      window.hylo_window_preferred_format(handle)
    ];
    report.backend = platform.backend;
    if (report.format === "none") throw new Error("the surface has no 8-bit format");
    wgpu.wgpuAdapterRelease(adapter);
    window.hylo_window_close(handle);
    wgpu.wgpuInstanceRelease(instance);
  }
  console.log(JSON.stringify(report));
} finally {
  // Windows cannot remove a DLL that is still loaded.
  if (platform.os !== "win32") rmSync(folder, { recursive: true, force: true });
}
