// Where the native files and the host's sources are, and how to run the host
// from source with the pinned Bun.
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findNativeFiles, type NativeFiles } from "./native-files.ts";

const manifest = fileURLToPath(new URL("../package.json", import.meta.url));

/** The folder with the host's sources: webgpu/ and blitz-dom/. */
export const hostFolder = fileURLToPath(new URL("../../host", import.meta.url));

/** The native files of this system. Throws with the reason when there are none. */
export function nativeFiles(): NativeFiles {
  return findNativeFiles(manifest);
}

/** Copy every library into one folder, where each finds the others. */
export function copyLibraries(native: NativeFiles, folder: string): void {
  mkdirSync(folder, { recursive: true });
  const { libraries, wgpuLibraries } = native.platform;
  for (const file of Object.values(libraries))
    cpSync(join(native.libraries, file), join(folder, file));
  for (const file of Object.values(wgpuLibraries))
    cpSync(join(native.wgpu, file), join(folder, file));
}

/**
 * The command and environment that run one of the host's scripts from source.
 * `libraries` is an empty or missing folder that the caller removes afterwards.
 */
export function hostCommand(script: string, libraries: string) {
  const native = nativeFiles();
  copyLibraries(native, libraries);
  return {
    command: native.bun,
    script: join(hostFolder, script),
    env: { ...process.env, HYLO_NATIVE_LIB: libraries },
  };
}
