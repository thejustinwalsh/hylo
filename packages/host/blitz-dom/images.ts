// ImageData, ImageBitmap and createImageBitmap, and the pixels of each image source.
import { decodeImage } from "./dom.ts";
import { CanvasElement, ImageElement } from "./media.ts";

/** Straight-alpha RGBA. */
export type Pixels = { width: number; height: number; data: Uint8Array };
export type DrawingLookup = (key: string) => Uint8Array | undefined;

export class ImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  readonly colorSpace = "srgb";
  constructor(first: number | Uint8ClampedArray, second: number, third?: number | object) {
    const pixels = typeof first === "object" ? first : undefined;
    const width = Math.trunc(Number(pixels ? second : first));
    if (pixels && (!pixels.length || pixels.length % 4))
      throw new DOMException("The input data length is not a multiple of 4.", "InvalidStateError");
    if (!width) throw new DOMException("The source width is zero or not a number.", "IndexSizeError");
    if (pixels && pixels.length % (width * 4))
      throw new DOMException("The input data length is not a multiple of (4 * width).", "IndexSizeError");
    const rows = pixels ? pixels.length / (width * 4) : Math.trunc(Number(second));
    if (!rows) throw new DOMException("The source height is zero or not a number.", "IndexSizeError");
    if (pixels && typeof third === "number" && third !== rows)
      throw new DOMException("The input data length is not equal to (4 * width * height).", "IndexSizeError");
    this.width = width;
    this.height = rows;
    this.data = pixels ?? new Uint8ClampedArray(width * rows * 4);
  }
}

let pixelsOf: (bitmap: ImageBitmap) => Pixels | undefined;
let makeBitmap: (pixels: Pixels) => ImageBitmap;
export class ImageBitmap {
  #pixels?: Pixels;
  static {
    pixelsOf = (bitmap) => bitmap.#pixels;
    makeBitmap = (pixels) => {
      const bitmap = new ImageBitmap();
      bitmap.#pixels = pixels;
      return bitmap;
    };
  }
  get width() {
    return this.#pixels?.width ?? 0;
  }
  get height() {
    return this.#pixels?.height ?? 0;
  }
  close() {
    this.#pixels = undefined;
  }
}

/** The pixels of an image source, or undefined for another value. */
export function sourcePixels(source: unknown, find: DrawingLookup): Pixels | undefined {
  if (source instanceof ImageBitmap) return pixelsOf(source);
  if (source instanceof ImageElement) {
    if (source.pixels || !source.naturalWidth) return source.pixels;
    throw new Error(`${source.src.slice(0, 200)} is an SVG file, which only the page can draw. Use a PNG file.`);
  }
  if (source instanceof ImageData) {
    const { width, height, data } = source;
    return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
  }
  const drawing = source instanceof CanvasElement ? source.drawing : undefined;
  if (!drawing) return undefined;
  const png = find(drawing + ".png");
  if (png) return decodeImage(png);
  throw new Error(
    `2D canvas ${drawing} was not baked. Run bake.mjs on this build. ` +
      "Drawings that change between runs need an image or a shader instead.",
  );
}

/** Cut out a part. What is outside the image is transparent. */
function crop(image: Pixels, x: number, y: number, width: number, height: number): Pixels {
  const data = new Uint8Array(width * height * 4);
  const left = Math.max(x, 0);
  const right = Math.min(x + width, image.width);
  for (let line = Math.max(y, 0); line < Math.min(y + height, image.height) && left < right; line++)
    data.set(
      image.data.subarray((line * image.width + left) * 4, (line * image.width + right) * 4),
      ((line - y) * width + left - x) * 4,
    );
  return { width, height, data };
}

/** Each new pixel is the mean of what it covers, or a blend of its neighbours when it grows. */
function resize(image: Pixels, width: number, height: number): Pixels {
  const weights = (from: number, to: number) =>
    Array.from({ length: to }, (_, at) => {
      const reach = Math.max(from / to, 1);
      const middle = ((at + 0.5) * from) / to;
      const list: [number, number][] = [];
      for (let i = Math.floor(middle - reach); i <= Math.ceil(middle + reach); i++) {
        const weight = 1 - Math.abs(i + 0.5 - middle) / reach;
        if (weight > 0) list.push([Math.min(Math.max(i, 0), from - 1), weight]);
      }
      const sum = list.reduce((total, [, weight]) => total + weight, 0);
      return list.map(([i, weight]) => [i, weight / sum] as const);
    });
  const across = weights(image.width, width);
  const down = weights(image.height, height);
  // Colours are weighted by alpha, so that clear pixels do not tint their neighbours.
  const lines = new Float32Array(width * image.height * 4);
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < width; x++)
      for (const [i, weight] of across[x]!) {
        const from = (y * image.width + i) * 4;
        const to = (y * width + x) * 4;
        const alpha = image.data[from + 3]! * weight;
        for (let c = 0; c < 3; c++) lines[to + c]! += image.data[from + c]! * alpha;
        lines[to + 3]! += alpha;
      }
  const data = new Uint8Array(width * height * 4);
  const sum = new Float32Array(4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      sum.fill(0);
      for (const [i, weight] of down[y]!)
        for (let c = 0; c < 4; c++) sum[c]! += lines[(i * width + x) * 4 + c]! * weight;
      const to = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) data[to + c] = sum[3] ? Math.round(sum[c]! / sum[3]!) : 0;
      data[to + 3] = Math.round(sum[3]!);
    }
  return { width, height, data };
}

function flip({ width, height, data }: Pixels): Pixels {
  const flipped = new Uint8Array(data.length);
  for (let y = 0; y < height; y++)
    flipped.set(data.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
  return { width, height, data: flipped };
}

type BitmapOptions = { imageOrientation?: string; resizeWidth?: number; resizeHeight?: number };

/**
 * The pixels keep their straight alpha. A texture upload multiplies them if the page asks,
 * so `premultiplyAlpha` changes nothing. `resizeQuality` and colour profiles are ignored.
 */
export function bitmapFactory(find: DrawingLookup) {
  return async function createImageBitmap(source: unknown, ...rest: unknown[]): Promise<ImageBitmap> {
    const area = typeof rest[0] === "number" ? (rest.splice(0, 4) as number[]).map(Math.trunc) : [];
    const options = (rest[0] ?? {}) as BitmapOptions;
    let image: Pixels | undefined;
    if (source instanceof Blob) {
      const bytes = new Uint8Array(await source.arrayBuffer());
      try {
        image = decodeImage(bytes);
      } catch {
        throw new DOMException("The source image could not be decoded.", "InvalidStateError");
      }
    } else if (
      source instanceof ImageBitmap ||
      source instanceof ImageElement ||
      source instanceof ImageData ||
      source instanceof CanvasElement
    ) {
      image = sourcePixels(source, find);
      if (!image) throw new DOMException("The image source has no pixels.", "InvalidStateError");
    } else throw new TypeError("createImageBitmap needs a Blob, an image, ImageData or a canvas.");
    const { resizeWidth, resizeHeight, imageOrientation } = options;
    if (area.length) {
      let [x = 0, y = 0, width = 0, height = 0] = area;
      if (!width || !height)
        throw new RangeError(`The crop rect ${width ? "height" : "width"} is 0.`);
      if (width < 0) (x += width), (width = -width);
      if (height < 0) (y += height), (height = -height);
      image = crop(image, x, y, width, height);
    }
    if (resizeWidth === 0 || resizeHeight === 0)
      throw new DOMException("The resize size is 0.", "InvalidStateError");
    const width = resizeWidth ?? Math.ceil((image.width * (resizeHeight ?? image.height)) / image.height);
    const height =
      resizeHeight ?? Math.ceil((image.height * (resizeWidth ?? image.width)) / image.width);
    if (width !== image.width || height !== image.height) image = resize(image, width, height);
    if (imageOrientation === "flipY") image = flip(image);
    // The page can change an ImageData after this.
    else if (source instanceof ImageData && !area.length) image = { ...image, data: image.data.slice() };
    return makeBitmap(image);
  };
}
