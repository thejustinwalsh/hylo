// The systems that a native build runs on, and what each one's files are called.
// Nothing here reads a file or loads a library, so the build tool and the app both import it.
export interface NativePlatform {
  /** `process.platform` and `process.arch`, as in "linux-x64". */
  readonly key: string;
  /** An explicit build profile, separate from the detected host system. */
  readonly target?: "steam";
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
  /**
   * Whether the platform package has its own builds of the wgpu-bun shim and
   * of the audio binding. The published Linux ones need glibc 2.34 and 2.35,
   * and the generic Linux baseline has 2.31.
   */
  readonly rebuilt: boolean;
  /** Added to the app's name. */
  readonly executableSuffix: string;
  /** The graphics API that the window uses. */
  readonly backend: "metal" | "vulkan" | "d3d12";
}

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

const linuxX64: NativePlatform = {
  key: "linux-x64",
  os: "linux",
  cpu: "x64",
  libc: "glibc",
  bun: { package: "@oven/bun-linux-x64", executable: "bin/bun" },
  wgpu: "@wgpu-bun/linux-x64",
  audio: "node-web-audio-api.linux-x64-gnu.node",
  backend: "vulkan",
  rebuilt: true,
  ...unix("so", "libSDL3.so.0"),
};

/** Host systems and explicit profiles that the workflows build. */
export const platforms: readonly NativePlatform[] = [
  {
    key: "darwin-arm64",
    os: "darwin",
    cpu: "arm64",
    bun: { package: "@oven/bun-darwin-aarch64", executable: "bin/bun" },
    wgpu: "@wgpu-bun/darwin-arm64",
    audio: "node-web-audio-api.darwin-arm64.node",
    backend: "metal",
    rebuilt: false,
    ...unix("dylib", "libSDL3.0.dylib"),
  },
  linuxX64,
  { ...linuxX64, key: "steam-x64", target: "steam" },
  {
    key: "linux-arm64",
    os: "linux",
    cpu: "arm64",
    libc: "glibc",
    bun: { package: "@oven/bun-linux-aarch64", executable: "bin/bun" },
    wgpu: "@wgpu-bun/linux-arm64",
    audio: "node-web-audio-api.linux-arm64-gnu.node",
    backend: "vulkan",
    rebuilt: true,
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
    rebuilt: false,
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
  readonly target?: "steam";
  /** False on Linux with another C library, such as musl on Alpine. */
  readonly glibc?: boolean;
}

/** The platform of a system, or an error that names the supported ones. */
export function platformOf(
  system: System = { platform: process.platform, arch: process.arch },
): NativePlatform {
  const key = `${system.platform}-${system.arch}`;
  if (system.target === "steam" && key !== "linux-x64")
    throw new Error("The Steam native kit needs Linux x64. Use hylo build --target steam.");
  const nativeKey = system.target === "steam" ? "steam-x64" : key;
  const found = platforms.find((platform) => platform.key === nativeKey);
  const supported = platforms
    .filter(({ target }) => !target)
    .map(({ key }) => key)
    .join(", ");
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
