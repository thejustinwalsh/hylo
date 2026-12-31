// ImageData, ImageBitmap and what createImageBitmap does with the pixels. A worker uses this
// too, so nothing here needs the document.

/** Straight-alpha RGBA. */
export type Pixels = { width: number; height: number; data: Uint8Array };

/** Whether this thread has made an image, which a message could then contain. */
export let imagesExist = false;
const canvases = new WeakMap<object, () => Pixels>();
/** A live canvas must be snapshotted. Keep the pixel reader private. */
export function registerCanvas(canvas: object, read: () => Pixels) {
  imagesExist = true;
  canvases.set(canvas, read);
}
/** Pixels that also belong to another image, so a transfer must copy them. */
const shared = new WeakSet<Uint8Array>();

export class ImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  readonly colorSpace = "srgb";
  get [Symbol.toStringTag]() {
    return "ImageData";
  }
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
    imagesExist = true;
    this.width = width;
    this.height = rows;
    this.data = pixels ?? new Uint8ClampedArray(width * rows * 4);
  }
}

/** The pixels of a bitmap, or undefined when it is closed. */
export let pixelsOf: (bitmap: ImageBitmap) => Pixels | undefined;
export let makeBitmap: (pixels: Pixels) => ImageBitmap;
export class ImageBitmap {
  #pixels?: Pixels;
  static {
    pixelsOf = (bitmap) => bitmap.#pixels;
    makeBitmap = (pixels) => {
      imagesExist = true;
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
  get [Symbol.toStringTag]() {
    return "ImageBitmap";
  }
}

/** The pixels of a bitmap in a buffer of their own, to move to another thread. */
export function movablePixels(pixels: Pixels): Pixels {
  const { data } = pixels;
  const own = !shared.has(data) && data.byteLength === data.buffer.byteLength;
  return own ? pixels : { ...pixels, data: data.slice() };
}

/** The pixels of an ImageData, which the page can still change. */
export function bytesOf({ width, height, data }: ImageData): Pixels {
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.length) };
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

/** On each axis a new pixel is the mean of what it covers, or a blend of its neighbours when it grows. */
function resize(image: Pixels, width: number, height: number): Pixels {
  const weights = (from: number, to: number) =>
    Array.from({ length: to }, (_, at) => {
      const list: [number, number][] = [];
      if (to < from) {
        const [start, end] = [(at * from) / to, ((at + 1) * from) / to];
        for (let i = Math.floor(start); i < Math.min(end, from); i++) {
          const weight = Math.min(i + 1, end) - Math.max(i, start);
          if (weight > 0) list.push([i, weight]);
        }
      } else {
        const middle = ((at + 0.5) * from) / to;
        for (let i = Math.floor(middle - 1); i <= Math.ceil(middle + 1); i++) {
          const weight = 1 - Math.abs(i + 0.5 - middle);
          if (weight > 0) list.push([Math.min(Math.max(i, 0), from - 1), weight]);
        }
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

/** Who else has the pixels: nobody, another image, or the page, which can change them. */
type Owner = "none" | "image" | "page";
type BitmapOptions = { imageOrientation?: string; resizeWidth?: number; resizeHeight?: number };

/** The pixels of an image file. */
export async function decodeBlob(
  blob: Blob,
  decode: (bytes: Uint8Array) => Pixels,
): Promise<Pixels> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try {
    return decode(bytes);
  } catch {
    throw new DOMException("The source image could not be decoded.", "InvalidStateError");
  }
}

/**
 * The end of createImageBitmap: a bitmap of the pixels, with the arguments after the source.
 * The pixels keep their straight alpha. A texture upload multiplies them if the page asks,
 * so `premultiplyAlpha` changes nothing. `resizeQuality` and colour profiles are ignored.
 */
export function changedBitmap(source: Pixels, rest: unknown[], owner: Owner): ImageBitmap {
  let image = source;
  const area = typeof rest[0] === "number" ? (rest.splice(0, 4) as number[]).map(Math.trunc) : [];
  const { resizeWidth, resizeHeight, imageOrientation } = (rest[0] ?? {}) as BitmapOptions;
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
  if (image.data === source.data) {
    if (owner === "page") image = { ...image, data: image.data.slice() };
    else if (owner === "image") shared.add(image.data);
  }
  return makeBitmap(image);
}

/** createImageBitmap where there is no document, as in a worker. */
export function bitmapsOf(decode: (bytes: Uint8Array) => Pixels) {
  return async function createImageBitmap(
    source: unknown,
    ...rest: unknown[]
  ): Promise<ImageBitmap> {
    if (source instanceof Blob) return changedBitmap(await decodeBlob(source, decode), rest, "none");
    if (source instanceof ImageData) return changedBitmap(bytesOf(source), rest, "page");
    const read = canvases.get(source as object);
    if (read) return changedBitmap(read(), rest, "page");
    if (!(source instanceof ImageBitmap))
      throw new TypeError("createImageBitmap needs a Blob, ImageData or an ImageBitmap.");
    const image = pixelsOf(source);
    if (!image) throw new DOMException("The image source has no pixels.", "InvalidStateError");
    return changedBitmap(image, rest, "image");
  };
}
