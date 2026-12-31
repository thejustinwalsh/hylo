// ImageBitmap and ImageData in a message. Bun's structured clone would make them empty
// objects, so a plain object goes in the place of each, and its pixels go beside the message.
import {
  ImageBitmap,
  ImageData,
  imagesExist,
  makeBitmap,
  movablePixels,
  pixelsOf,
} from "../blitz-dom/bitmaps.ts";
import { checkCanvas, detachCanvas, OffscreenCanvas } from "../blitz-dom/offscreen.ts";
import { contains, replaceEach, restoreEach } from "./stand-ins.ts";

const MARK = "hylo:images";
type Packed =
  | { readonly canvas: true; readonly width: number; readonly height: number }
  | {
      readonly canvas?: false;
      readonly bitmap: boolean;
      readonly width: number;
      readonly height: number;
      readonly data: Uint8Array | Uint8ClampedArray;
    };
interface Message {
  readonly [MARK]: { readonly stands: object[]; readonly images: Packed[] };
  readonly value: unknown;
}

const fail = (what: string): never => {
  throw new DOMException(what, "DataCloneError");
};
const isImage = (value: object): boolean =>
  value instanceof ImageBitmap || value instanceof ImageData || value instanceof OffscreenCanvas;

/** What to send for a message with images, or undefined for any other. */
export function packImages(value: unknown, transfer: readonly unknown[]) {
  if (!imagesExist) return undefined;
  const bitmaps = transfer.filter((entry) => entry instanceof ImageBitmap);
  const canvases = transfer.filter((entry) => entry instanceof OffscreenCanvas);
  if (!bitmaps.length && !canvases.length && !contains(value, isImage)) return undefined;
  if (new Set(canvases).size !== canvases.length)
    fail("The transfer list has an OffscreenCanvas twice");
  canvases.forEach(checkCanvas);
  if (new Set(bitmaps).size !== bitmaps.length) fail("The transfer list has an ImageBitmap twice");
  const list = transfer.filter(
    (entry) => !(entry instanceof ImageBitmap || entry instanceof OffscreenCanvas),
  );
  const pixels = (bitmap: ImageBitmap) =>
    pixelsOf(bitmap) ?? fail("An ImageBitmap that is closed cannot be cloned");
  const moving = new Map(bitmaps.map((bitmap) => [bitmap, movablePixels(pixels(bitmap))]));
  const stands: object[] = [];
  const images: Packed[] = [];
  const message = replaceEach(value, isImage, (image) => {
    const stand = {};
    stands.push(stand);
    if (image instanceof OffscreenCanvas) {
      if (!canvases.includes(image)) fail("An OffscreenCanvas must be transferred");
      images.push({ canvas: true, width: image.width, height: image.height });
    } else if (image instanceof ImageBitmap) {
      const moved = moving.get(image);
      images.push({ bitmap: true, ...(moved ?? pixels(image)) });
      if (moved) list.push(moved.data.buffer);
    } else {
      const { width, height, data } = image as ImageData;
      images.push({ bitmap: false, width, height, data });
    }
    return stand;
  });
  return {
    message: { [MARK]: { stands, images }, value: message } satisfies Message,
    transfer: list,
    /** After the message is on its way. */
    moved() {
      canvases.forEach(detachCanvas);
      bitmaps.forEach((bitmap) => bitmap.close());
    },
  };
}

/** A listener can read the data of an event more than once. */
const opened = new WeakMap<object, unknown>();
/** The message with its images, which this thread makes from their pixels. */
export function openImages(message: unknown): unknown {
  if (typeof message !== "object" || message === null || !Object.hasOwn(message, MARK))
    return message;
  if (opened.has(message)) return opened.get(message);
  const { value, [MARK]: packed } = message as Message;
  const real = new Map<object, object>();
  for (const [index, entry] of packed.images.entries()) {
    if (entry.canvas) {
      real.set(packed.stands[index]!, new OffscreenCanvas(entry.width, entry.height));
      continue;
    }
    const { bitmap, width, height, data } = entry;
    real.set(
      packed.stands[index]!,
      bitmap
        ? makeBitmap({ width, height, data: data as Uint8Array })
        : new ImageData(data as Uint8ClampedArray, width, height),
    );
  }
  const result = restoreEach(value, real);
  opened.set(message, result);
  return result;
}

/** Pages without any worker entry still have structuredClone. */
export function cloneImagesWith(clone: typeof globalThis.structuredClone) {
  return function structuredClone<T>(value: T, options?: StructuredSerializeOptions): T {
    if (!arguments.length) throw new TypeError("structuredClone needs a value");
    if (!imagesExist) return clone(value, options);
    const transfer = [...(options?.transfer ?? [])];
    const images = packImages(value, transfer);
    if (!images) return clone(value, { transfer });
    const result = clone(images.message, { transfer: images.transfer as Transferable[] });
    images.moved();
    return openImages(result) as T;
  };
}
