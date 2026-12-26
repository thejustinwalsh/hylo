// Runs dom-cases.mjs in Chrome and in the native document, and compares the results.
import { KeyframeEffect, ScriptAnimation } from "./animate.ts";
import { cssFunctions, DOMPoint, DOMRect, nodeClasses } from "./browser-basics.ts";
import { eventClasses, openCookies } from "./browser-state.ts";
// @ts-expect-error the cases are plain JavaScript, which Node also runs
import { cases, page } from "./dom-cases.mjs";
import { DomDocument, DomElement, getComputedStyle } from "./dom.ts";
import { DataTransfer } from "./data-transfer.ts";
import { matrixClass } from "./dom-matrix.ts";
import { PageFormData } from "./forms.ts";
import { FileReader } from "./file-reader.ts";
import { IntersectionObserver } from "./intersection-observer.ts";
import { ImageElement, newImage } from "./media.ts";
import { checkSizes, MutationObserver } from "./observers.ts";
import { bitmapFactory, ImageBitmap, ImageData, sourcePixels } from "./images.ts";

const chrome = Bun.spawnSync(["node", import.meta.dir + "/dom-browser.mjs"], {
  stderr: "inherit",
});
const expected = JSON.parse(chrome.stdout.toString()) as string[];
Object.assign(globalThis, eventClasses, { location: new URL("http://page.test/") }, nodeClasses(), {
  Animation: ScriptAnimation,
  DOMPoint,
  DOMRect,
  getComputedStyle,
  ImageBitmap,
  ImageData,
  createImageBitmap: bitmapFactory(() => undefined),
  pixels: (source: unknown) => [...sourcePixels(source, () => undefined)!.data],
  KeyframeEffect,
  DataTransfer,
  FormData: PageFormData,
  FileReader,
  IntersectionObserver,
  MutationObserver,
});
let failed = 0;
for (const [index, [name, code]] of (cases as [string, string][]).entries()) {
  const document = new DomDocument(
    page,
    { pixelWidth: 400, pixelHeight: 300, scale: 1 },
    (owner, handle, tag) =>
      tag === "img" ? new ImageElement(owner, handle) : new DomElement(owner, handle),
  );
  Object.assign(globalThis, {
    document,
    CSS: cssFunctions(document),
    getSelection: document.getSelection,
    matchMedia: document.mediaQueries.match,
    DOMMatrix: matrixClass((value) => document.parseMatrix(value), DOMPoint),
    scrollTo: (...to: [number, number]) => document.documentElement.scrollTo(...to),
    resizeTo: (width: number, height: number) => document.resize(width, height, 1),
    HTMLImageElement: ImageElement,
    Image: function (width?: number, height?: number) {
      return newImage(document, width, height);
    },
  });
  const cookies = openCookies();
  Object.defineProperty(document, "cookie", { get: cookies.read, set: cookies.write });
  const frames = setInterval(() => {
    document.flush();
    checkSizes(document, 1);
    document.paint(performance.now());
  }, 16);
  const run = new Function("document", `return (async () => { ${code} })()`)(document);
  const late = Bun.sleep(10_000).then(() => "It did not end within 10 s");
  const result = await Promise.race([run, late]).then(
    (value: unknown) => JSON.stringify(value) ?? "undefined",
    String,
  );
  clearInterval(frames);
  document.close();
  if (result === expected[index]) continue;
  failed++;
  console.error(`${name}\n  Chrome: ${expected[index]}\n  native: ${result}`);
}
console.log(`${cases.length - failed} of ${cases.length} DOM cases are the same as in Chrome`);
process.exit(failed ? 1 : 0);
