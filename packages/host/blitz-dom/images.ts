// createImageBitmap for a page, and the pixels of each image source.
import {
  bytesOf,
  changedBitmap,
  decodeBlob,
  ImageBitmap,
  ImageData,
  pixelsOf,
  type Pixels,
} from "./bitmaps.ts";
import { OffscreenCanvas, canvasPixels, offscreenGPU } from "./offscreen.ts";
import { decodeImage } from "./dom.ts";
import { CanvasElement, ImageElement } from "./media.ts";

export { ImageBitmap, ImageData, type Pixels } from "./bitmaps.ts";
export type DrawingLookup = (key: string) => Uint8Array | undefined;

/** The pixels of an image source, or undefined for another value. */
export function sourcePixels(source: unknown, find: DrawingLookup): Pixels | undefined {
  if (source instanceof OffscreenCanvas) return canvasPixels(source);
  if (source instanceof ImageBitmap) return pixelsOf(source);
  if (source instanceof ImageElement) {
    if (source.pixels || !source.naturalWidth) return source.pixels;
    throw new Error(
      `${source.src.slice(0, 200)} is an SVG file, which only the page can draw. Use a PNG file.`,
    );
  }
  if (source instanceof ImageData) return bytesOf(source);
  const drawing = source instanceof CanvasElement ? source.drawing : undefined;
  if (!drawing) return undefined;
  const png = find(drawing + ".png");
  if (png) return decodeImage(png);
  throw new Error(
    `2D canvas ${drawing} was not baked. Run bake.mjs on this build. ` +
      "Drawings that change between runs need an image or a shader instead.",
  );
}

/** `createImageBitmap`, with the sources that only a page has. */
export function bitmapFactory(find: DrawingLookup) {
  return async function createImageBitmap(
    source: unknown,
    ...rest: unknown[]
  ): Promise<ImageBitmap> {
    if (source instanceof OffscreenCanvas) {
      const gpu = offscreenGPU(source);
      if (gpu) return changedBitmap(await gpu.snapshot(), rest, "none");
    }
    if (source instanceof Blob)
      return changedBitmap(await decodeBlob(source, decodeImage), rest, "none");
    if (
      !(source instanceof ImageBitmap) &&
      !(source instanceof ImageElement) &&
      !(source instanceof ImageData) &&
      !(source instanceof OffscreenCanvas) &&
      !(source instanceof CanvasElement)
    )
      throw new TypeError("createImageBitmap needs a Blob, an image, ImageData or a canvas.");
    const image = sourcePixels(source, find);
    if (!image) throw new DOMException("The image source has no pixels.", "InvalidStateError");
    return changedBitmap(
      image,
      rest,
      source instanceof ImageData || source instanceof OffscreenCanvas ? "page" : "image",
    );
  };
}
