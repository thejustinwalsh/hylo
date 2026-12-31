// Finds the native files of this system in the installed packages.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { platformOf, platformPackageName, type NativePlatform, type System } from "./platforms.ts";

export function currentSystem(): System {
  const { platform, arch } = process;
  const target = process.env.HYLO_NATIVE_TARGET === "steam" ? ("steam" as const) : undefined;
  if (platform !== "linux") return { platform, arch, ...(target && { target }) };
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } })
    ?.header;
  return { platform, arch, glibc: !!header?.glibcVersionRuntime, ...(target && { target }) };
}

export interface NativeFiles {
  readonly platform: NativePlatform;
  /** The folder with the window, SDL and DOM libraries. */
  readonly libraries: string;
  /** The folder with the wgpu libraries. */
  readonly wgpu: string;
  /** The wgpu-bun shim: the platform package's own build, or the one of the wgpu package. */
  readonly shim: string;
  /** The platform package's own build of the audio binding, where it has one. */
  readonly audio?: string;
  /** The pinned Bun. */
  readonly bun: string;
}

/**
 * The libraries in the `lib` folder of a platform package. A package built with
 * HYLO_ONE_WGPU has a wgpu-native of its own, with Blitz in it.
 */
export function librariesIn(folder: string, platform: NativePlatform): NativePlatform["libraries"] {
  const { native } = platform.wgpuLibraries;
  return existsSync(join(folder, native))
    ? { ...platform.libraries, dom: native }
    : platform.libraries;
}

/**
 * Find the native files of this system in the installed packages. `manifest`
 * is the package.json of the main package, which lists a package per platform
 * as an optional dependency.
 */
export function findNativeFiles(
  manifest: string,
  system: System = currentSystem(),
  kits = process.env.HYLO_KITS,
): NativeFiles {
  const platform = platformOf(system);
  const { name, optionalDependencies = {} } = JSON.parse(readFileSync(manifest, "utf8")) as {
    name: string;
    optionalDependencies?: Record<string, string>;
  };
  const wanted = platformPackageName(name, platform.key);
  if (!(wanted in optionalDependencies))
    throw new Error(`${name} does not list ${wanted}. Its package.json is damaged.`);
  const require = createRequire(manifest);
  const folder = (dependency: string, from = require) => {
    try {
      return dirname(from.resolve(dependency + "/package.json"));
    } catch {
      throw new Error(
        `${dependency} is not installed. It has the native files for ${platform.key} and comes with ${name} ` +
          `as an optional dependency. Install ${name} again without --omit=optional or --no-optional, ` +
          `on the system that runs the build.`,
      );
    }
  };
  const own = folder(wanted);
  const fromPlatform = createRequire(join(own, "package.json"));
  // Keep the pinned runtime, shim and audio binding from the platform package.
  // A mobile-only kit root need not supply a desktop renderer.
  const override = kits && isAbsolute(kits) ? join(kits, platform.key, "lib") : undefined;
  const lib = override && existsSync(override) ? override : join(own, "lib");
  const libraries = librariesIn(lib, platform);
  const wgpu = join(folder(platform.wgpu, fromPlatform), "lib");
  const files: NativeFiles = {
    platform: libraries === platform.libraries ? platform : { ...platform, libraries },
    libraries: lib,
    wgpu,
    shim: join(platform.rebuilt ? join(own, "lib") : wgpu, platform.wgpuLibraries.shim),
    ...(platform.rebuilt && { audio: join(own, "lib", platform.audio) }),
    bun: join(folder(platform.bun.package, fromPlatform), platform.bun.executable),
  };
  const expected = [
    ...Object.values(files.platform.libraries).map((file) => join(files.libraries, file)),
    join(files.wgpu, platform.wgpuLibraries.native),
    files.shim,
    ...(files.audio ? [files.audio] : []),
    files.bun,
  ];
  for (const file of expected)
    if (!existsSync(file))
      throw new Error(
        `${file} is missing. Install ${name} again, or build the native files first.`,
      );
  return files;
}
