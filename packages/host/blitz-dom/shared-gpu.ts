// The functions of a library that has wgpu-native and Blitz in one file, see
// ../one-wgpu. With them Blitz paints on the page's GPU device. The library in
// this folder does not have them, and its pictures are copied through memory.
import { openLibrary } from "../runtime/bun.ts";
import { sharedSymbols } from "./dom-symbols.ts";
import { domLibrary } from "../webgpu/host-paths.ts";

function open() {
  // For a comparison of both paths with the same library.
  if (process.env.HYLO_BLITZ_COPY) return undefined;
  // A device handle is only valid in the wgpu-native that made it.
  if (process.env.WGPU_NATIVE_LIB !== domLibrary) return undefined;
  try {
    return openLibrary(domLibrary, sharedSymbols);
  } catch {
    return undefined;
  }
}

let library: ReturnType<typeof open> | null = null;
/** The functions, or undefined. Call it after `configureNativeLibraries`. */
export function sharedGpu() {
  if (library === null) library = open();
  return library;
}
