import { dlopen } from "bun:ffi";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { platformOf } from "../../bundler/src/platforms.ts";
import { appFolders } from "./app-folders.ts";

/** The file names and graphics API of this system. */
export const platform = platformOf();

/**
 * An app brings its libraries. A run from source takes them
 * from HYLO_NATIVE_LIB, or else from where setup.sh and cargo build them.
 */
const bundled = Bun.isStandaloneExecutable
  ? appFolders.libraries
  : process.env.HYLO_NATIVE_LIB;
export const libraryDirectory = bundled ?? join(import.meta.dir, ".reports");

/** Blitz has a file of its own, or is inside wgpu-native (../one-wgpu). */
export const domLibrary = bundled
  ? [platform.libraries.dom, platform.wgpuLibraries.native]
      .map((file) => join(bundled, file))
      .find(existsSync)!
  : join(import.meta.dir, "../blitz-dom/target/release", platform.libraries.dom);

export const reportDirectory = Bun.isStandaloneExecutable
  ? join(process.cwd(), ".reports")
  : join(import.meta.dir, ".reports");

export function configureNativeLibraries() {
  if (!bundled) return;
  process.env.WGPU_BUN_IMPL = "wgpu-native";
  process.env.WGPU_NATIVE_LIB = join(bundled, platform.wgpuLibraries.native);
  process.env.WGPU_BUN_SHIM_LIB = join(bundled, platform.wgpuLibraries.shim);
  // wgpu-bun 29.1 refuses wgpu-native 30 unless told. one-wgpu/README.md lists the
  // differences in the C interface, and what was tested.
  if (domLibrary === process.env.WGPU_NATIVE_LIB)
    process.env.WGPU_BUN_ALLOW_UNTESTED_GENERATION = "1";
}

let window: string | undefined;
/** The path of the window library, once the libraries that it needs can be found. */
export function windowLibrary(): string {
  if (window) return window;
  // Windows looks for a DLL's imports beside the executable, not beside the
  // DLL. Load wgpu and SDL first: they then satisfy the window library by name.
  if (platform.os === "win32") {
    dlopen(join(libraryDirectory, platform.wgpuLibraries.native), {
      wgpuGetVersion: { args: [], returns: "u32" },
    });
    dlopen(join(libraryDirectory, platform.libraries.sdl), {
      SDL_GetVersion: { args: [], returns: "i32" },
    });
  }
  return (window = join(libraryDirectory, platform.libraries.window));
}
