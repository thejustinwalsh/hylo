// Paints emoji from the system's font. The fonts keep them in different formats, bitmaps on
// macOS and Linux and outlines on Windows, and they look different, so nothing is compared with
// Chrome. An emoji must have color inside its box, and the text beside it must stay in place.
// Filters, transparency and shadows must show, whatever the font looks like.
// A picture that the renderer cannot paint ends the process, so each case has its own.
// Usage: bun suite.ts <libraries> emoji
import { mkdirSync } from "node:fs";
import { create, encodePng, globals, readTexture } from "../webgpu/binding.ts";
import { platform } from "../webgpu/host-paths.ts";
import type { NativeTexture } from "../webgpu/types/wgpu-bun";
import { DomDocument, getComputedStyle } from "./dom.ts";
import { sharedGpu } from "./shared-gpu.ts";

const width = 420;
const height = 260;
const emoji = (text: string) => `<span class=emoji>${text}</span>`;
const line = `<b>Hg</b>${emoji("😀")}<b>gH</b>`;
interface Case {
  html: string;
  css?: string;
  later?: string;
  joined?: boolean;
  turn?: number;
  look?: "gray" | "faint" | "blue shadow";
}
/** How far below the text its shadow is, so that it is outside of every box. */
const below = 80;
const cases: Record<string, Case> = {
  "text without emoji": { html: "<b>Hg</b><b>gH</b>" },
  // These are emoji only when U+FE0F follows them.
  "signs that are text": { html: "<b>1©</b><b>❤\u{fe0e}</b>" },
  "signs as emoji": { html: `<b>1©</b>${emoji("❤\u{fe0f}")}${emoji("1\u{fe0f}\u{20e3}")}` },
  "beside text": { html: line },
  rotated: { html: line, css: "main{transform:rotate(20deg)}", turn: 20 },
  "above 128 px": { html: emoji("😀"), css: "main{font-size:150px;left:20px;top:10px}" },
  // Windows shows the flags of countries as letters, and the pirates' flag has no color.
  flag: { html: `<b>Hg</b>${emoji("🏳️‍🌈")}<b>gH</b>`, joined: true },
  // Not a family: that of Noto Color Emoji is gray.
  "a woman and a rocket": { html: `<b>Hg</b>${emoji("👩‍🚀")}<b>gH</b>`, joined: true },
  "opacity on the parent": { html: line, css: "main{opacity:.5}" },
  "in a filter": { html: line, css: "main{filter:blur(1px)}" },
  gray: { html: line, css: "main{filter:grayscale(1)}", look: "gray" },
  "in a faint color": { html: line, css: "main{color:rgb(0 0 0/.4)}", look: "faint" },
  "with a shadow": { html: line, css: `main{text-shadow:0 ${below}px #00f}`, look: "blue shadow" },
  "with a blurred shadow": {
    html: line,
    css: `main{text-shadow:0 ${below}px 4px rgb(0 0 255/.8)}`,
    look: "blue shadow",
  },
  "added by a script": { html: "<b>Hg</b>", later: `${emoji("😀")}${emoji("🍎")}<b>gH</b>` },
};
const style = `body{margin:0;background:#fff;color:#000} b,.emoji{display:inline-block;font-weight:400}
main{position:absolute;left:100px;top:80px;font:40px/1.5 Arial,sans-serif;white-space:nowrap}`;

type Box = { left: number; top: number; right: number; bottom: number };

async function paint(name: string, save?: string): Promise<string[]> {
  const { html, css = "", later, joined, turn = 0, look } = cases[name]!;
  // The library that apps ship paints only on a device of its wgpu-native.
  const adapter = sharedGpu()
    ? await create(["backend=" + platform.backend]).requestAdapter()
    : undefined;
  if (adapter === null) throw new Error(`There is no ${platform.backend} adapter`);
  const device = await adapter?.requestDevice();
  const dom = new DomDocument(
    `<!doctype html><style>${style}${css}</style><body><main>${html}</main>`,
    { pixelWidth: width, pixelHeight: height, scale: 1 },
  );
  const { RENDER_ATTACHMENT, COPY_SRC, TEXTURE_BINDING } = globals.GPUTextureUsage;
  const texture = (device as unknown as GPUDevice | undefined)?.createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING,
  }) as unknown as NativeTexture | undefined;
  let pixels: Uint8Array = new Uint8Array(width * height * 4);
  if (device) dom.share(device);
  dom.paint(0);
  dom.layer(0, texture ?? pixels);
  if (later) {
    dom.querySelector("main")!.insertAdjacentHTML("beforeend", later);
    dom.flush();
    dom.paint(16);
    dom.layer(0, texture ?? pixels);
  }
  if (device && texture) ({ pixels } = await readTexture(device, texture));
  if (save) {
    mkdirSync(save, { recursive: true });
    await Bun.write(`${save}/emoji-${name.replaceAll(" ", "-")}.png`, encodePng(pixels, width, height));
  }

  /** How many pixels in the box, or outside all of the boxes, are of the kind. */
  const count = (kind: (r: number, g: number, b: number) => boolean, boxes: Box[], inside = true) => {
    let found = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const within = boxes.some((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom);
        const at = (y * width + x) * 4;
        if (within === inside && kind(pixels[at]!, pixels[at + 1]!, pixels[at + 2]!)) found++;
      }
    return found;
  };
  const colored = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b) > 40;
  const drawn = (r: number, g: number, b: number) => Math.min(r, g, b) < 215;
  // Glyphs may reach a little over their boxes.
  const grow = ({ left, top, right, bottom }: Box, by: number) => ({
    left: left - by,
    top: top - by,
    right: right + by,
    bottom: bottom + by,
  });
  // getBoundingClientRect leaves out transforms, unlike in a browser, so the turn is made here.
  const main = dom.querySelector("main")!.getBoundingClientRect();
  const [x, y] = [(main.left + main.right) / 2, (main.top + main.bottom) / 2];
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const turned = ({ left, top, right, bottom }: Box): Box => {
    const [w, h] = [(right - left) / 2, (bottom - top) / 2];
    const [dx, dy] = [left + w - x, top + h - y];
    const [cx, cy] = [x + dx * cos - dy * sin, y + dx * sin + dy * cos];
    const [halfWidth, halfHeight] = [w * cos + h * sin, w * sin + h * cos];
    return { left: cx - halfWidth, top: cy - halfHeight, right: cx + halfWidth, bottom: cy + halfHeight };
  };
  const boxes = (selector: string) =>
    [...dom.querySelectorAll(selector)].map((element) => turned(element.getBoundingClientRect()));
  const wrong: string[] = [];
  const pictures = boxes(".emoji");
  for (const [index, box] of pictures.entries()) {
    const area = (box.right - box.left) * (box.bottom - box.top);
    const found = count(look === "gray" ? drawn : colored, [box]);
    // On Windows, the woman and her rocket are mostly gray: 7 % of the box has color.
    if (found < area * 0.05)
      wrong.push(`emoji ${index + 1} has ${found} pixels with color in a box of ${Math.round(area)}`);
    // One glyph, not one for each of its parts. No font has an emoji of two em.
    const size = Number.parseFloat(String(getComputedStyle(dom.querySelector(".emoji")!).fontSize));
    if (joined && box.right - box.left > size * 2)
      wrong.push(`its parts are not joined: it is ${Math.round(box.right - box.left)} px wide`);
  }
  if (look === "gray") {
    const left = count(colored, pictures);
    if (left) wrong.push(`${left} pixels still have color`);
  }
  if (look === "faint") {
    const strong = count((...color) => Math.min(...color) < 150, pictures);
    if (strong) wrong.push(`${strong} pixels are not faint`);
  }
  if (look === "blue shadow") {
    const shadows = [...boxes("b"), ...pictures].map((box) => ({
      ...box,
      top: box.top + below,
      bottom: box.bottom + below,
    }));
    const blue = (r: number, g: number, b: number) => Math.abs(r - g) < 4 && b > 250;
    for (const [index, box] of shadows.entries())
      if (count((...color) => drawn(...color) && blue(...color), [box]) < 60)
        wrong.push(`shadow ${index + 1} is missing`);
    const others = count((...color) => !blue(...color), shadows);
    if (others) wrong.push(`${others} pixels of the shadows have another color`);
    // It is outside of every box, which the checks below do not expect.
    for (const box of shadows.map((box) => grow(box, 12)))
      for (let y = Math.floor(box.top); y < box.bottom; y++)
        pixels.fill(255, (y * width + Math.floor(box.left)) * 4, (y * width + Math.ceil(box.right)) * 4);
  }
  const strays = count(colored, pictures.map((box) => grow(box, 6)), false);
  if (strays) wrong.push(`${strays} pixels with color are outside of the emoji's box`);
  const texts = boxes("b");
  for (const [index, box] of texts.entries())
    if (count(drawn, [box]) < 60) wrong.push(`text ${index + 1} is not in its box`);
  const all = [...texts, ...pictures].map((box) => grow(box, 6));
  const lost = count(drawn, all, false);
  if (lost) wrong.push(`${lost} pixels are drawn outside of every box`);
  dom.close();
  return wrong;
}

const [option, name, folder] = Bun.argv.slice(2);
if (option === "--case") {
  const wrong = await paint(name!, folder);
  for (const problem of wrong) console.error(problem);
  process.exit(wrong.length ? 1 : 0);
}
const names = Object.keys(cases);
const failures: string[] = [];
const queue = [...names];
const work = async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const child = Bun.spawn(
      [process.execPath, import.meta.path, "--case", next, ...(option ? [option] : [])],
      { stdout: "ignore", stderr: "pipe", timeout: 60_000 },
    );
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (!code) continue;
    const ended = child.signalCode ? `ended by ${child.signalCode}` : `ended with ${code}`;
    // The reason for a crash is above the report of Bun, which has only its address.
    const lines = errors.split("\n");
    const at = lines.findIndex((line) => /panicked at/.test(line));
    const reason = at < 0 ? lines.filter(Boolean).slice(-8) : lines.slice(at, at + 2);
    failures.push(`${next}: ${ended}\n  ${reason.join("\n  ")}`);
  }
};
await Promise.all([work(), work(), work()]);
for (const failure of failures) console.error(failure);
console.log(`${names.length - failures.length} of ${names.length} emoji cases are painted in place`);
process.exit(failures.length ? 1 : 0);
