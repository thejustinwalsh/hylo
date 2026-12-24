import { dirname, join } from "node:path";

export const libraryDirectory = Bun.isStandaloneExecutable
  ? join(dirname(process.execPath), "lib")
  : join(import.meta.dir, ".reports");

export const reportDirectory = Bun.isStandaloneExecutable
  ? join(process.cwd(), ".reports")
  : join(import.meta.dir, ".reports");

export function configureNativeLibraries() {
  if (!Bun.isStandaloneExecutable) return;
  process.env.WGPU_BUN_IMPL = "wgpu-native";
  process.env.WGPU_NATIVE_LIB = join(libraryDirectory, "libwgpu_native.dylib");
  process.env.WGPU_BUN_SHIM_LIB = join(libraryDirectory, "libwgpu_bun_shim.dylib");
}
