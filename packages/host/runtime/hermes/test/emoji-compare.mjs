// emoji-compare.mjs <page folder> <phone's output> <phone's screenshot> <picture to write>
// [Safari's screenshot]: compares emoji.js on an iPhone, cell by cell, with the same page in its
// Safari. Without that it is for Android, whose emoji no browser on the Mac has: each cell must
// show something, and the picture has Chrome's beside it to look at.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { openChrome } from "../../../blitz-dom/chrome.mjs";

const [folder, output, shot, to, safari] = process.argv.slice(2);
const line = /EMOJI (\{.*\})/.exec(readFileSync(output, "utf8"));
if (!line) throw new Error("The page did not start");
const { width, height, dpr, top, names } = JSON.parse(line[1]);
const browser = await openChrome("compare emoji", ["--allow-file-access-from-files"]);
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
page.on("pageerror", (error) => console.log("Chrome:", error.message));
await page.goto("file://" + resolve(folder, "index.html"));
await page.waitForTimeout(500);
const browsers = safari ? readFileSync(safari) : await page.screenshot();
await page.setContent("<canvas></canvas>");
const pictures = [browsers, readFileSync(shot)].map((bytes) => "data:image/png;base64," + bytes.toString("base64"));
const { rows, picture } = await page.evaluate(
  async ({ pictures, dpr, top, names }) => {
    const [ours, theirs] = await Promise.all(
      pictures.reverse().map(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        const at = data.findIndex(
          (_, i) => i % 4 === 0 && data[i] > 200 && data[i + 1] < 80 && data[i + 2] > 200,
        );
        return { canvas, context, x: (at / 4) % image.width, y: Math.floor(at / 4 / image.width) };
      }),
    );
    const [w, h] = [160, 56].map((size) => Math.round(size * dpr));
    const all = document.querySelector("canvas");
    all.width = w * 2 + 20;
    all.height = names.length * (h + 8);
    const draw = all.getContext("2d");
    const rows = names.map((name, i) => {
      const parts = [ours, theirs].map(({ canvas, context, x, y }, side) => {
        const left = x + Math.round((16 + (i % 2) * 176) * dpr);
        const up = y + Math.round((top + (i >> 1) * 64) * dpr);
        draw.drawImage(canvas, left, up, w, h, side * (w + 20), i * (h + 8), w, h);
        const { data } = context.getImageData(left, up, w, h);
        // The box of what is not white, and the mean color.
        const box = [w, h, 0, 0];
        const sum = [0, 0, 0];
        for (let p = 0; p < w * h; p++) {
          for (let c = 0; c < 3; c++) sum[c] += 255 - data[p * 4 + c];
          if (Math.min(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) > 200) continue;
          const [px, py] = [p % w, Math.floor(p / w)];
          box[0] = Math.min(box[0], px);
          box[1] = Math.min(box[1], py);
          box[2] = Math.max(box[2], px + 1);
          box[3] = Math.max(box[3], py + 1);
        }
        return { data, box: box.map((v) => +(v / dpr).toFixed(1)), mean: sum.map((v) => v / w / h) };
      });
      const [a, b] = parts;
      const color = Math.max(...a.mean.map((v, c) => Math.abs(v - b.mean[c])));
      let far = 0;
      for (let p = 0; p < a.data.length; p++) if (Math.abs(a.data[p] - b.data[p]) > 64) far++;
      return { name, ours: a.box, theirs: b.box, color, far: (100 * far) / a.data.length };
    });
    return { rows, picture: all.toDataURL().split(",")[1] };
  },
  { pictures, dpr, top, names },
);
await browser.close();
writeFileSync(to, Buffer.from(picture, "base64"));
// Where Safari and Chrome do not agree with each other, or with our layout of small emoji.
const small = "below about 24px iOS enlarges emoji, and browsers give them more room";
const known = {
  "one size smaller": small,
  "three times": small,
  "color with alpha": "Safari draws emoji opaque, Chrome fades them as we do",
  input: "Safari has another padding",
};
let bad = 0;
for (const { name, ours, theirs, color, far } of rows) {
  const off = Math.max(...ours.map((v, i) => Math.abs(v - theirs[i])));
  const empty = ours[0] > ours[2];
  const good = safari ? off <= 1.5 && color <= 6 : !empty;
  const differs = !good && !empty && known[name];
  if (!good && !differs) bad++;
  console.log(
    `${good ? "ok     " : differs ? "differs" : "FAILED "} ${name}: ${off.toFixed(1)} px off, color ${color.toFixed(1)}, ` +
      `${far.toFixed(1)}% far, ${JSON.stringify(ours)} for ${JSON.stringify(theirs)}` +
      (differs ? ` (${differs})` : ""),
  );
}
console.log(bad ? `FAILED: ${bad} of ${rows.length}` : `none of ${rows.length} cells is wrong`);
process.exitCode = bad ? 1 : 0;
