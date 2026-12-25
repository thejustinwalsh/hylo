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
import { contains, replaceEach, restoreEach } from "./stand-ins.ts";

const MARK = "hylo:images";
interface Packed {
  readonly bitmap: boolean;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}
interface Message {
  readonly [MARK]: { readonly stands: object[]; readonly images: Packed[] };
  readonly value: unknown;
}

const fail = (what: string): never => {
  throw new DOMException(what, "DataCloneError");
};
const isImage = (value: object): boolean =>
  value instanceof ImageBitmap || value instanceof ImageData;

/** What to send for a message with images, or undefined for any other. */
export function packImages(value: unknown, transfer: readonly unknown[]) {
  if (!imagesExist) return undefined;
  const bitmaps = transfer.filter((entry) => entry instanceof ImageBitmap);
  if (!bitmaps.length && !contains(value, isImage)) return undefined;
  if (new Set(bitmaps).size !== bitmaps.length) fail("The transfer list has an ImageBitmap twice");
  const list = transfer.filter((entry) => !(entry instanceof ImageBitmap));
  const pixels = (bitmap: ImageBitmap) =>
    pixelsOf(bitmap) ?? fail("An ImageBitmap that is closed cannot be cloned");
  const moving = new Map(bitmaps.map((bitmap) => [bitmap, movablePixels(pixels(bitmap))]));
  const stands: object[] = [];
  const images: Packed[] = [];
  const message = replaceEach(value, isImage, (image) => {
    const stand = {};
    stands.push(stand);
    if (image instanceof ImageBitmap) {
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
    moved: () => bitmaps.forEach((bitmap) => bitmap.close()),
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
  for (const [index, { bitmap, width, height, data }] of packed.images.entries())
    real.set(
      packed.stands[index]!,
      bitmap
        ? makeBitmap({ width, height, data: data as Uint8Array })
        : new ImageData(data as Uint8ClampedArray, width, height),
    );
  const result = restoreEach(value, real);
  opened.set(message, result);
  return result;
}
