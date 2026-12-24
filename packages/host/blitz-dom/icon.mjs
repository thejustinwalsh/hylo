// Draws an app icon in every size that macOS wants, as an .iconset folder.
// Usage: node icon.mjs <image> <folder.iconset> <background color> [--finished]
// A favicon goes on the rounded tile that macOS icons have. --finished keeps an
// image that was made as an app icon as it is.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { openChrome } from "./chrome.mjs";

const [image, folder, background, finished] = process.argv.slice(2);
const types = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};
const type = types[extname(image).toLowerCase()];
if (!type) throw new Error(image + " is not an SVG, PNG, JPEG, WebP or ICO image");
const browser = await openChrome("draw the app's icon");
try {
  const tab = await browser.newPage();
  const icons = await tab.evaluate(
    async ({ url, background, finished }) => {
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
      for (const points of [16, 32, 128, 256, 512])
        for (const scale of [1, 2]) {
          const size = points * scale;
          const canvas = draw(size, (context) => {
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
          icons[`icon_${points}x${points}${scale === 2 ? "@2x" : ""}.png`] = bytes.toBase64();
        }
      return icons;
    },
    {
      url: `data:${type};base64,${readFileSync(image, "base64")}`,
      background,
      finished: !!finished,
    },
  );
  mkdirSync(folder, { recursive: true });
  for (const [name, data] of Object.entries(icons))
    writeFileSync(join(folder, name), Buffer.from(data, "base64"));
} finally {
  await browser.close();
}
