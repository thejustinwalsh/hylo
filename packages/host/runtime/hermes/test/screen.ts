// screen.ts <launcher> <app> <picture.png>: turns the raw screen of the app into a
// PNG file. It fails when the screen is the launcher's, or has one colour. The
// raw files are from `screencap` without -p.
import { readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const [before, after, output] = process.argv.slice(2) as [string, string, string];
const screen = (path: string) => {
  const bytes = readFileSync(path);
  const [width, height, format] = [0, 4, 8].map((at) => bytes.readUInt32LE(at)) as [
    number,
    number,
    number,
  ];
  const pixels = bytes.subarray(bytes.length - width * height * 4);
  if (format !== 1 || !width || !height) throw new Error(`${path} is no RGBA screen`);
  return { width, height, pixels };
};
const [launcher, app] = [screen(before), screen(after)];
const { width, height, pixels } = app;
const chunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32BE(data.length, 0);
  sizes.writeUInt32BE(crc32(body), 4);
  return Buffer.concat([sizes.subarray(0, 4), body, sizes.subarray(4)]);
};
const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
header.writeUInt32BE(width, 0);
header.writeUInt32BE(height, 4);
const rows = Buffer.alloc(height * (width * 4 + 1));
for (let y = 0; y < height; y++)
  rows.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
writeFileSync(
  output,
  Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);

let different = 0;
const colors = new Set<number>();
const samples = width * height;
for (let i = 0; i < samples; i++) {
  const at = i * 4;
  colors.add((pixels[at]! << 16) | (pixels[at + 1]! << 8) | pixels[at + 2]!);
  if ([0, 1, 2].some((c) => Math.abs(pixels[at + c]! - (launcher.pixels[at + c] ?? 0)) > 16))
    different++;
}
const share = different / samples;
console.log(
  `screen ${width}x${height}: ${(share * 100).toFixed(0)}% differs from the launcher, ${colors.size} colours`,
);
if (launcher.width === width && share < 0.3) {
  console.log("FAILED: the picture shows the launcher");
  process.exit(1);
}
if (colors.size < 50) {
  console.log("FAILED: the picture is empty");
  process.exit(1);
}
