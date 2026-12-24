// The systems that a native build runs on, and what each one's files are called.
// Nothing here reads a file or loads a library, so the build tool and the app both import it.
export interface NativePlatform {
  /** `process.platform` and `process.arch`, as in "linux-x64". */
  readonly key: string;
  readonly os: string;
  readonly cpu: string;
  /** The npm field that keeps a glibc build off Alpine. */
  readonly libc?: "glibc";
  /** The pinned Bun that compiles the app, and its executable inside that package. */
  readonly bun: { readonly package: string; readonly executable: string };
  /** The package with wgpu-native and the wgpu-bun shim. */
  readonly wgpu: string;
  /** The binary of this system inside node-web-audio-api. */
  readonly audio: string;
  /** Built by this repository and shipped in the platform package. */
  readonly libraries: { readonly window: string; readonly sdl: string; readonly dom: string };
  /** Copied from the wgpu package into the app. */
  readonly wgpuLibraries: { readonly native: string; readonly shim: string };
  /** Added to the app's name. */
  readonly executableSuffix: string;
  /** The graphics API that the window uses. */
  readonly backend: "metal" | "vulkan" | "d3d12";
  /** Why apps for this system do not work yet. The packages are still built and tested. */
  readonly notWorking?: string;
}

const LINUX_NOT_WORKING =
  "Linux apps do not work yet: the libraries build and load, but a built app stops with a " +
  "segmentation fault in the test's software Vulkan driver. No Linux app has run on a real GPU.";

const unix = (extension: string, sdl: string) => ({
  libraries: {
    window: "libhylo_webgpu_window." + extension,
    sdl,
    dom: "libhylo_blitz_dom." + extension,
  },
  wgpuLibraries: {
    native: "libwgpu_native." + extension,
    shim: "libwgpu_bun_shim." + extension,
  },
  executableSuffix: "",
});

/** Only systems that the workflows build and run. */
export const platforms: readonly NativePlatform[] = [
  {
    key: "darwin-arm64",
    os: "darwin",
    cpu: "arm64",
    bun: { package: "@oven/bun-darwin-aarch64", executable: "bin/bun" },
    wgpu: "@wgpu-bun/darwin-arm64",
    audio: "node-web-audio-api.darwin-arm64.node",
    backend: "metal",
    ...unix("dylib", "libSDL3.0.dylib"),
  },
  {
    key: "linux-x64",
    os: "linux",
    cpu: "x64",
    libc: "glibc",
    bun: { package: "@oven/bun-linux-x64", executable: "bin/bun" },
    wgpu: "@wgpu-bun/linux-x64",
    audio: "node-web-audio-api.linux-x64-gnu.node",
    backend: "vulkan",
    notWorking: LINUX_NOT_WORKING,
    ...unix("so", "libSDL3.so.0"),
  },
  {
    key: "linux-arm64",
    os: "linux",
    cpu: "arm64",
    libc: "glibc",
    bun: { package: "@oven/bun-linux-aarch64", executable: "bin/bun" },
    wgpu: "@wgpu-bun/linux-arm64",
    audio: "node-web-audio-api.linux-arm64-gnu.node",
    backend: "vulkan",
    notWorking: LINUX_NOT_WORKING,
    ...unix("so", "libSDL3.so.0"),
  },
  {
    key: "win32-x64",
    os: "win32",
    cpu: "x64",
    bun: { package: "@oven/bun-windows-x64", executable: "bin/bun.exe" },
    wgpu: "@wgpu-bun/win32-x64",
    audio: "node-web-audio-api.win32-x64-msvc.node",
    backend: "d3d12",
    libraries: {
      window: "libhylo_webgpu_window.dll",
      sdl: "SDL3.dll",
      dom: "libhylo_blitz_dom.dll",
    },
    wgpuLibraries: { native: "wgpu_native.dll", shim: "wgpu_bun_shim.dll" },
    executableSuffix: ".exe",
  },
];

export interface System {
  readonly platform: string;
  readonly arch: string;
  /** False on Linux with another C library, such as musl on Alpine. */
  readonly glibc?: boolean;
}

/** The platform of a system, or an error that names the supported ones. */
export function platformOf(
  system: System = { platform: process.platform, arch: process.arch },
): NativePlatform {
  const key = `${system.platform}-${system.arch}`;
  const found = platforms.find((platform) => platform.key === key);
  const supported = platforms.map((platform) => platform.key).join(", ");
  if (!found)
    throw new Error(
      `Native builds do not support ${key}: wgpu-bun has no native package for it. They support ${supported}.`,
    );
  if (found.libc && system.glibc === false)
    throw new Error(
      `Native builds on Linux need glibc, and this system uses another C library. They support ${supported}.`,
    );
  return found;
}

/** The name of a platform's package, from the name of the main package. */
export const platformPackageName = (main: string, key: string) => `${main}-${key}`;

/** The versions of the packages that a platform package depends on. */
export const versions = { bun: "1.5.0", wgpu: "29.1.0" } as const;
