// Draws an app icon in every size that a system wants: an .iconset folder for
// macOS, an .ico file for Windows, or a .png file for Linux.
// Usage: node icon.mjs <image> <folder.iconset | file.ico | file.png> <background color> [--finished]
// A favicon goes on the rounded tile that macOS icons have. --finished keeps an
// image that was made as an app icon as it is. --phone makes a PNG file of 1024 pixels without
// transparent parts, because a phone cuts the shape itself.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { openChrome } from "./chrome.mjs";

const [image, target, background, ...flags] = process.argv.slice(2);
const finished = flags.includes("--finished");
const phone = flags.includes("--phone");
const types = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};
const type = types[extname(image).toLowerCase()];
if (!type) throw new Error(image + " is not an SVG, PNG, JPEG, WebP or ICO image");
const windows = extname(target) === ".ico";
// The name and size of each image.
const png = extname(target) === ".png";
const sizes = windows
  ? [16, 20, 24, 32, 40, 48, 64, 128, 256].map((size) => [String(size), size])
  : png
    ? [phone ? ["1024", 1024] : ["256", 256]]
    : [16, 32, 128, 256, 512].flatMap((points) => [
      [`icon_${points}x${points}.png`, points],
      [`icon_${points}x${points}@2x.png`, points * 2],
    ]);
const browser = await openChrome("draw the app's icon");
try {
  const tab = await browser.newPage();
  const icons = await tab.evaluate(
    async ({ url, background, finished, phone, sizes }) => {
      const art = new Image();
      art.src = url;
      await art.decode();
      const draw = (size, paint) => {
        const canvas = new OffscreenCanvas(size, size);
        const context = canvas.getContext("2d");
        context.imageSmoothingQuality = "high";
        paint(context);
        return canvas;
      };
      const place = (context, x, y, size) => {
        // An SVG without a size of its own reports 0.
        const [width, height] = [art.naturalWidth || 1, art.naturalHeight || 1];
        const scale = size / Math.max(width, height);
        const [w, h] = [width * scale, height * scale];
        context.drawImage(art, x + (size - w) / 2, y + (size - h) / 2, w, h);
      };
      // Art that reaches the middle of all four sides is a tile already.
      const sample = draw(64, (context) => place(context, 0, 0, 64)).getContext("2d");
      const tile = [
        [32, 1],
        [32, 62],
        [1, 32],
        [62, 32],
      ].every(([x, y]) => sample.getImageData(x, y, 1, 1).data[3] > 250);
      const icons = {};
      for (const [name, size] of sizes) {
          const canvas = draw(size, (context) => {
            if (phone) {
              context.fillStyle = background;
              context.fillRect(0, 0, size, size);
              const space = finished || tile ? 0 : size * 0.15;
              return place(context, space, space, size - 2 * space);
            }
            if (finished) return place(context, 0, 0, size);
            // Apple's grid: a tile of 824 in a square of 1024, with corners of 185.
            const unit = size / 1024;
            context.beginPath();
            context.roundRect(100 * unit, 100 * unit, 824 * unit, 824 * unit, 185 * unit);
            context.clip();
            context.fillStyle = background;
            context.fillRect(0, 0, size, size);
            if (tile) place(context, 100 * unit, 100 * unit, 824 * unit);
            else place(context, 224 * unit, 224 * unit, 576 * unit);
          });
          const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
          icons[name] = bytes.toBase64();
        }
      return icons;
    },
    {
      url: `data:${type};base64,${readFileSync(image, "base64")}`,
      background,
      finished,
      phone,
      sizes,
    },
  );
  const images = Object.entries(icons).map(([name, data]) => [name, Buffer.from(data, "base64")]);
  if (windows) writeFileSync(target, ico(images.map(([size, png]) => [Number(size), png])));
  else if (png) writeFileSync(target, images[0][1]);
  else {
    mkdirSync(target, { recursive: true });
    for (const [name, png] of images) writeFileSync(join(target, name), png);
  }
} finally {
  await browser.close();
}

/** An .ico file with a PNG for each size. */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(([size, png], index) => {
    const entry = 6 + 16 * index;
    // 0 stands for 256.
    header.writeUInt8(size % 256, entry);
    header.writeUInt8(size % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(([, png]) => png)]);
}
