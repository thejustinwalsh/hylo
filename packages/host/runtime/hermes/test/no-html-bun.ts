// The image decoder of the Rust library is not used here, so Bun decodes with
// the preset's own stb_image, built as a library by game.sh.
import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";

export function decodeImage(bytes: Uint8Array) {
  const { symbols } = dlopen(process.env.HYLO_IMAGE_LIB!, {
    hylo_image_decode: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
  });
  const [width, height] = [new Int32Array(1), new Int32Array(1)];
  const pixels = symbols.hylo_image_decode(ptr(bytes), bytes.length, ptr(width), ptr(height));
  if (!pixels) throw new Error("The image could not be decoded");
  const data = new Uint8Array(toArrayBuffer(pixels, 0, width[0]! * height[0]! * 4).slice(0));
  return { width: width[0]!, height: height[0]!, data };
}
