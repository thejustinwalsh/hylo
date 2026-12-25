// Prints the percentage of pixels that differ between Blitz and Chrome for each
// CSS feature, before and after the transform. Pass a directory to save the images.
import { mkdirSync } from "node:fs";
import { cases, document, size } from "./css-cases.mjs";
import { encodePng } from "../webgpu/binding.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
import { decodeImage, DomDocument } from "./dom.ts";

function blitz(html: string): Uint8Array {
  const { width, height } = size;
  const dom = new DomDocument(html, { pixelWidth: width, pixelHeight: height, scale: 1 });
  dom.querySelector("[autofocus]")?.focus();
  const chosen = dom.querySelector("[data-select]");
  if (chosen) dom.getSelection().selectAllChildren(chosen);
  for (const dialog of dom.querySelectorAll("dialog[data-modal]"))
    (dialog as unknown as HTMLDialogElement).showModal();
  dom.querySelector("[data-popover]")?.showPopover();
  const pixels = new Uint8Array(width * height * 4);
  dom.paint(0);
  dom.layer(0, pixels);
  dom.close();
  return pixels;
}
/** Percentage of pixels that differ visibly. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4)
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c]! - b[i + c]!))) > 40) changed++;
  return (changed * 400) / a.length;
}
const documents = cases.map(([, css, body]) => document(css, body));
const chrome = Bun.spawn(["node", new URL("css-browser.mjs", import.meta.url).pathname], {
  stdin: new Blob([JSON.stringify(documents)]),
  stderr: "inherit",
});
const images = (await new Response(chrome.stdout).json()) as string[];
const save = process.argv[2];
if (save) mkdirSync(save, { recursive: true });
const rows = cases.map(([name, css, body], index) => {
  const reference = decodeImage(Buffer.from(images[index]!, "base64")).data;
  if (save) {
    const name = `${save}/${String(index).padStart(2, "0")}`;
    void Bun.write(name + "-chrome.png", Buffer.from(images[index]!, "base64"));
    const encoded = encodePng(blitz(document(transformNativeCss(css).css, body)), size.width, size.height);
    void Bun.write(name + "-blitz.png", encoded);
  }
  return {
    name,
    differs: +difference(blitz(documents[index]!), reference).toFixed(1),
    transformed: +difference(blitz(document(transformNativeCss(css).css, body)), reference).toFixed(
      1,
    ),
  };
});
console.table(rows);
process.exit(0);
