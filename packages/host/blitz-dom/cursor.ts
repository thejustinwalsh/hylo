// Shows the pointer that CSS asks for, which can be an image.
import type { NativeWindow } from "../webgpu/native-window.ts";
import { decodeImage } from "./dom.ts";

type CursorImage = Parameters<NativeWindow["setImageCursor"]>[0];
/** As in browsers. A larger one is ignored. */
const largest = 128;

export class Cursors {
  /** By hotspot and address. False while an image loads, and for one that cannot be shown. */
  #images = new Map<string, CursorImage | false>();
  constructor(private readonly window: Pick<NativeWindow, "setCursor" | "setImageCursor">) {}

  /** `cursor` has the name of the shape, and a line for each image that comes before it. */
  show(cursor: string): void {
    const [name, ...images] = cursor.split("\n");
    for (const image of images) {
      const loaded = this.#images.get(image);
      if (loaded) return this.window.setImageCursor(loaded);
      if (loaded === undefined) void this.#load(image);
    }
    this.window.setCursor(name!);
  }

  async #load(line: string): Promise<void> {
    this.#images.set(line, false);
    const [x, y, ...rest] = line.split(" ");
    const url = rest.join(" ");
    try {
      const image = decodeImage(new Uint8Array(await (await fetch(url)).arrayBuffer()));
      const { width, height } = image;
      if (width > largest || height > largest)
        throw new Error(`it is ${width} by ${height}, and ${largest} is the largest size`);
      const inside = (value: string, size: number) =>
        Math.min(Math.max(Math.trunc(Number(value)), 0), size - 1);
      this.#images.set(line, { ...image, x: inside(x!, width), y: inside(y!, height) });
    } catch (error) {
      console.warn(`The cursor ${url.slice(0, 200)} cannot be shown:`, error);
    }
  }
}
