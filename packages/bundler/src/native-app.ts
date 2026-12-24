// Where the native files and the host's sources are, and how to run the host
// from source with the pinned Bun.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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
  cpSync(join(native.wgpu, wgpuLibraries.native), join(folder, wgpuLibraries.native));
  cpSync(native.shim, join(folder, wgpuLibraries.shim));
  // Last, because the platform package can have a wgpu-native that replaces the one above.
  for (const file of Object.values(libraries))
    cpSync(join(native.libraries, file), join(folder, file));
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
    // A run from source loads the audio binding through audio/native-binding.ts.
    arguments: native.audio
      ? ["--preload", join(hostFolder, "webgpu/audio/native-binding.ts")]
      : [],
    env: {
      ...process.env,
      HYLO_NATIVE_LIB: libraries,
      ...(native.audio && { HYLO_AUDIO_BINDING: native.audio }),
    },
  };
}

/**
 * Whether this machine has a GPU that an app would use, and the adapter's name.
 * Mesa's software driver counts as none. `libraries` is as for hostCommand.
 */
export function hardwareAdapter(libraries: string): { hardware: boolean; name: string } {
  const runner = hostCommand("webgpu/adapter-probe.ts", libraries);
  const { stdout } = spawnSync(runner.command, [runner.script], {
    env: runner.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 60_000,
  });
  try {
    const found = JSON.parse((stdout ?? "").trim().split("\n").at(-1)!) as {
      type: string;
      name: string;
    } | null;
    return { hardware: !!found && found.type !== "cpu", name: found?.name ?? "" };
  } catch {
    return { hardware: false, name: "" };
  }
}

/**
 * Download the Chromium that draws canvas textures during a build, for a
 * system without Google Chrome. `dependencies` also installs its system
 * packages, which needs administrator rights on Linux.
 */
export function installBrowser(dependencies: boolean): boolean {
  const require = createRequire(join(hostFolder, "blitz-dom/bake.mjs"));
  const cli = join(dirname(require.resolve("playwright-core/package.json")), "cli.js");
  const args = ["install", ...(dependencies ? ["--with-deps"] : []), "chromium"];
  return spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" }).status === 0;
}
