// Prints the percentage of pixels that differ between Blitz and Chrome for each
// CSS feature, before and after the transform. Pass a directory to save the images.
// With --scale=2 both have two pixels for each CSS pixel, as on a Retina display.
// With --check it fails where the transformed page differs more than css-limits.json allows.
import { mkdirSync } from "node:fs";
import { cases, document, size } from "./css-cases.mjs";
import { create, encodePng, globals, readTexture } from "../webgpu/binding.ts";
import { platform } from "../webgpu/host-paths.ts";
import type { NativeTexture } from "../webgpu/types/wgpu-bun";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
import limits from "./css-limits.json";
import { decodeImage, DomDocument } from "./dom.ts";
import { sharedGpu } from "./shared-gpu.ts";

// The library that apps ship paints only on a device of its wgpu-native.
const adapter = sharedGpu()
  ? await create(["backend=" + platform.backend]).requestAdapter()
  : undefined;
if (adapter === null) throw new Error(`There is no ${platform.backend} adapter`);
const device = await adapter?.requestDevice();
const scale = Number(process.argv.find((option) => option.startsWith("--scale="))?.slice(8) ?? 1);
const [width, height] = [size.width * scale, size.height * scale];
/** The blur that the host gets for what is behind the page, which `blitz` does not show. */
function backdropBlur(css: string): number {
  const html = document(".t{width:90px;height:60px;" + css + "}", '<div class="t"></div>');
  const dom = new DomDocument(html, { pixelWidth: width, pixelHeight: height, scale });
  const last = dom.paint(0) - 1;
  const { backdrop } = dom.layer(last, new Uint8Array(width * height * 4));
  dom.close();
  return backdrop?.blur ?? 0;
}
function open(html: string): DomDocument {
  const dom = new DomDocument(html, { pixelWidth: width, pixelHeight: height, scale });
  dom.querySelector("[autofocus]")?.focus();
  const chosen = dom.querySelector("[data-select]");
  if (chosen) dom.getSelection().selectAllChildren(chosen);
  for (const dialog of dom.querySelectorAll("dialog[data-modal]"))
    (dialog as unknown as HTMLDialogElement).showModal();
  dom.querySelector("[data-popover]")?.showPopover();
  if (device) dom.share(device);
  return dom;
}
async function blitz(html: string): Promise<Uint8Array> {
  const dom = open(html);
  dom.paint(0);
  const pixels = await layer(dom, 0);
  dom.close();
  return pixels;
}
async function layer(dom: DomDocument, index: number): Promise<Uint8Array> {
  if (!device) {
    const pixels = new Uint8Array(width * height * 4);
    dom.layer(index, pixels);
    return pixels;
  }
  const { RENDER_ATTACHMENT, COPY_SRC, TEXTURE_BINDING } = globals.GPUTextureUsage;
  const texture = (device as unknown as GPUDevice).createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING,
  }) as unknown as NativeTexture;
  dom.layer(index, texture);
  const { pixels } = await readTexture(device, texture);
  texture.destroy();
  return pixels;
}
/**
 * The first painted pixel that no area of its layer covers, which the window would not
 * show. The page is clear here, as over a game: a colored one is one area.
 */
async function uncovered(html: string): Promise<string | undefined> {
  const dom = open(html.replace("</head>", "<style>html,body{background:none!important}</style></head>"));
  const layers = dom.paint(0);
  let missed: string | undefined;
  for (let index = 0; index < layers && !missed; index++) {
    const areas = dom.layerAreas(index);
    const pixels = await layer(dom, index);
    for (let i = 0; i < areas.length; i += 4)
      for (let y = areas[i + 1]!; y < Math.min(areas[i + 3]!, height); y++)
        pixels.fill(0, (y * width + areas[i]!) * 4, (y * width + Math.min(areas[i + 2]!, width)) * 4);
    const at = pixels.findIndex((value) => value > 0) >> 2;
    if (at >= 0) missed = `${at % width} ${Math.floor(at / width)} of layer ${index}`;
    const [left, top, right, bottom] = areas;
    if (areas.length > 4 || right! - left! < width || bottom! - top! < height) covered++;
  }
  dom.close();
  return missed;
}
let covered = 0;
/** Percentage of pixels that differ visibly. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4)
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c]! - b[i + c]!))) > 40) changed++;
  return (changed * 400) / a.length;
}
/** The box of what differs, and how far to move `a` so that the least of it differs. */
function where(a: Uint8Array, b: Uint8Array): string {
  const differs = (x: number, y: number, dx: number, dy: number) => {
    const [i, j] = [((y - dy) * width + x - dx) * 4, (y * width + x) * 4];
    return [0, 1, 2].some((c) => Math.abs(a[i + c]! - b[j + c]!) > 40);
  };
  const box = [width, height, 0, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (differs(x, y, 0, 0)) {
        box[0] = Math.min(box[0]!, x);
        box[1] = Math.min(box[1]!, y);
        box[2] = Math.max(box[2]!, x);
        box[3] = Math.max(box[3]!, y);
      }
  const most = 6;
  let best = { count: Infinity, dx: 0, dy: 0 };
  for (let dy = -most; dy <= most; dy++)
    for (let dx = -most; dx <= most; dx++) {
      let count = 0;
      for (let y = most; y < height - most; y++)
        for (let x = most; x < width - most; x++) if (differs(x, y, dx, dy)) count++;
      if (count < best.count) best = { count, dx, dy };
    }
  const rest = ((best.count * 100) / (width * height)).toFixed(1);
  return `in ${box.join(" ")}, and ${rest}% when moved by ${best.dx} ${best.dy}`;
}
const documents = cases.map(([, css, body]) => document(css, body));
const chrome = Bun.spawn(["node", import.meta.dir + "/css-browser.mjs", String(scale)], {
  stdin: new Blob([JSON.stringify(documents)]),
  stderr: "inherit",
});
const images = (await new Response(chrome.stdout).json()) as string[];
const checks = process.argv.includes("--check");
const save = process.argv.slice(2).find((option) => !option.startsWith("--"));
if (save) mkdirSync(save, { recursive: true });
const rows = [];
const outside: string[] = [];
for (const [index, [name, css, body]] of cases.entries()) {
  const reference = decodeImage(Buffer.from(images[index]!, "base64")).data;
  const own = await blitz(document(transformNativeCss(css).css, body));
  if (save) {
    const path = `${save}/${String(index).padStart(2, "0")}`;
    await Bun.write(path + "-chrome.png", Buffer.from(images[index]!, "base64"));
    await Bun.write(path + "-blitz.png", encodePng(own, width, height));
  }
  const transformed = +difference(own, reference).toFixed(1);
  const missed = checks && (await uncovered(document(transformNativeCss(css).css, body)));
  if (missed) outside.push(`${name}: the areas of the page leave out the pixel ${missed}`);
  if (checks) rows.push({ name, transformed, where: () => where(own, reference) });
  else
    rows.push({
      name,
      differs: +difference(await blitz(documents[index]!), reference).toFixed(1),
      transformed,
    });
}
if (checks) {
  // The fonts differ between the systems, and so does the smoothing of edges.
  const { darwin, linux, win32 } = limits as Record<string, Record<string, number>>;
  // Chrome on Linux puts text up to a CSS pixel higher when a CSS pixel has more than one pixel.
  const retina = platform.os === "linux" && scale > 1 ? limits["linux, retina"] : {};
  const own = { ...{ darwin, linux, win32 }[platform.os as string], ...retina } as Record<string, number>;
  // The limits are those of one pixel for each CSS pixel. Chrome also puts some edges between two.
  const extra = (platform.os === "darwin" ? 0.5 : 1.5) + (scale === 1 ? 0 : 0.7);
  const allowed = (name: string) => (own[name] ?? darwin?.[name] ?? 0) + extra;
  const worse = rows.filter(({ name, transformed }) => transformed > allowed(name));
  for (const { name, transformed, where } of worse)
    console.error(
      `${name}: ${transformed}% differs, and ${allowed(name).toFixed(1)}% may (${where?.()})`,
    );
  if (covered < rows.length / 2)
    outside.push(`Only ${covered} layers had areas smaller than the page, so this tested little`);
  for (const line of outside) console.error(line);
  const behind = backdropBlur("backdrop-filter:blur(8px)");
  if (Math.abs(behind - 8 * scale) > 0.01) {
    console.error(`backdrop-filter: blur(8px) is ${behind} pixels of the screen, not ${8 * scale}`);
    process.exit(1);
  }
  console.log(`${rows.length - worse.length} of ${rows.length} CSS cases look as in Chrome`);
  process.exit(worse.length || outside.length ? 1 : 0);
}
console.table(rows);
process.exit(0);
