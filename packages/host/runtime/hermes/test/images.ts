// images.ts <folder>: makes images, and the pixels that Bun reads from them.
import { deflateSync, inflateSync } from "node:zlib";
import { join } from "node:path";

const folder = process.argv[2]!;
const width = 37;
const height = 21;
const chunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(Bun.hash.crc32(body));
  return Buffer.concat([length, body, sum]);
};
/** A PNG whose rows use every filter in turn. */
function encode(pixels: Uint8Array): Buffer {
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (stride + 1)] = y % 5;
    for (let x = 0; x < stride; x++)
      rows[y * (stride + 1) + 1 + x] =
        pixels[y * stride + x]! - guess(pixels, y % 5, x, y, 4, stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}
function guess(
  pixels: Uint8Array,
  filter: number,
  x: number,
  y: number,
  size: number,
  stride: number,
): number {
  const a = x < size ? 0 : pixels[y * stride + x - size]!;
  const b = y === 0 ? 0 : pixels[(y - 1) * stride + x]!;
  const c = x < size || y === 0 ? 0 : pixels[(y - 1) * stride + x - size]!;
  if (filter < 3) return [0, a, b][filter]!;
  if (filter === 3) return (a + b) >> 1;
  const p = a + b - c;
  const [da, db, dc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}
/** The pixels of an 8-bit RGB or RGBA PNG that Bun wrote. */
function decode(png: Buffer): Uint8Array {
  const parts: Buffer[] = [];
  let size = 0;
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      size = { 2: 3, 6: 4 }[data[9]!]!;
      if (data[8] !== 8 || !size || data[12]) throw new Error("Bun wrote a PNG of another kind");
    }
    if (type === "IDAT") parts.push(data);
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(parts));
  const stride = width * size;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < stride; x++)
      pixels[y * stride + x] =
        rows[y * (stride + 1) + 1 + x]! +
        guess(pixels, rows[y * (stride + 1)]!, x, y, size, stride);
  if (size === 4) return pixels;
  return Uint8Array.from({ length: width * height * 4 }, (_, i) =>
    i % 4 === 3 ? 255 : pixels[(i >> 2) * 3 + (i % 4)]!,
  );
}

const pixels = Uint8Array.from({ length: width * height * 4 }, (_, index) => {
  const [x, y] = [(index >> 2) % width, Math.floor((index >> 2) / width)];
  return [x * 6, y * 12, (x * y) & 255, 255 - ((x * 7) & 127)][index % 4]!;
});
await Bun.write(join(folder, "alpha.png"), encode(pixels));
await Bun.write(join(folder, "alpha.png.rgba"), pixels);
const opaque = pixels.map((value, index) => (index % 4 === 3 ? 255 : value));
const image = () => new Bun.Image(encode(opaque));
const jpeg = Buffer.from(await image().jpeg({ quality: 90 }).bytes());
await Bun.write(join(folder, "photo.jpg"), jpeg);
await Bun.write(
  join(folder, "photo.jpg.rgba"),
  decode(Buffer.from(await new Bun.Image(jpeg).png().bytes())),
);
await Bun.write(join(folder, "photo.webp"), await image().webp().bytes());
