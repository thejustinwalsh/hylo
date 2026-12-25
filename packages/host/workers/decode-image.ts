// Decodes an image file in a worker, with the library that the page's document is in. The
// library loads with the first image, since few workers have one.
import { openLibrary, toArrayBuffer } from "../runtime/bun.ts";
import { domSymbols } from "../blitz-dom/dom-symbols.ts";
import type { Pixels } from "../blitz-dom/bitmaps.ts";
import { asPointer } from "../webgpu/ffi-pointer.ts";
import { domLibrary } from "../webgpu/host-paths.ts";

const { image_decode, image_free } = domSymbols;
const open = () => openLibrary(domLibrary, { image_decode, image_free });
let library: ReturnType<typeof open> | undefined;

/** Decode PNG, JPEG or WebP to straight-alpha RGBA. */
export function decodeImage(bytes: Uint8Array): Pixels {
  const native = (library ??= open());
  const size = new Uint32Array(2);
  const pixels = bytes.length ? asPointer(native.image_decode(bytes, bytes.length, size)) : null;
  if (!pixels) throw new Error("The image could not be decoded");
  const [width, height] = size as unknown as [number, number];
  const length = width * height * 4;
  const data = new Uint8Array(toArrayBuffer(pixels, 0, length).slice(0));
  native.image_free(pixels, length);
  return { width, height, data };
}
