import { expect, it } from "vitest";
import { cssGaps, describeGaps, htmlGaps, scriptGaps, sourceGaps } from "../src/gaps.ts";

const found = (gaps: ReturnType<typeof cssGaps>) =>
  gaps.map(({ line, column, feature }) => `${line}:${column} ${feature}`);

it("finds CSS that the app draws differently", () => {
  const css = `.a { color: red; transform: rotate(3deg) }
.b {
  transform: rotateY(40deg);
  border-image: none;
  background: url(a.png) fixed;
}
@container (width > 9px) { li::marker { width: 5cqw } }`;
  expect(found(cssGaps(css, "a.css"))).toEqual([
    "3:3 3D transforms",
    "5:3 fixed backgrounds",
    "7:1 container queries",
    "7:28 ::marker",
    "7:41 container query units",
  ]);
  expect(cssGaps("a { color: $red; // {\n", "a.scss")).toEqual([]);
});

it("leaves CSS that the app draws like a browser", () => {
  const css = `.a:has(b):focus-visible { filter: brightness(2) blur(1px); mask: linear-gradient(#000, #0000);
  text-overflow: clip; backdrop-filter: blur(4px); float: left; aspect-ratio: 1; rotate: 20deg }`;
  expect(cssGaps(css, "a.css")).toEqual([]);
});

it("finds elements, and the styles and scripts of a page", () => {
  const html = `<!-- <select> -->
<select></select><input type="range"><input placeholder="Name"><input type="text">
<p style="text-overflow: ellipsis">
<style>
  p::first-line { color: red }
</style><script type="module">new FileReader()</script>`;
  expect(found(htmlGaps(html, "index.html")).sort()).toEqual(
    [
      '2:18 <input type="range">',
      "2:1 <select>",
      "2:38 text fields",
      "2:64 text fields",
      "3:1 text-overflow: ellipsis",
      "5:3 ::first-line",
      "6:35 FileReader",
    ].sort(),
  );
});

it("finds browser APIs in a script", () => {
  const code = `import { WebGLRenderer } from "three";
const key: IDBFactory = window.indexedDB;
element.requestFullscreen();
canvas.getContext("webgl2");
row.innerHTML = \`<div>
  <progress value="\${n}"></progress></div>\`;
navigator.clipboard.writeText("a");`;
  expect(found(scriptGaps(code, "a.ts")).sort()).toEqual([
    "1:10 WebGLRenderer",
    "2:25 indexedDB",
    "3:9 requestFullscreen()",
    "4:19 a webgl2 context",
    "6:3 <progress>",
    "7:1 navigator.clipboard",
  ]);
  expect(found(scriptGaps("export const a = <select><option /></select>", "a.jsx"))).toEqual([
    "1:18 <select>",
  ]);
});

it("leaves names that the script declares or tests for", () => {
  const code = `import { Notification } from "./toasts.ts";
new Notification(1);
if (navigator.vibrate) navigator.vibrate(10);
navigator.share?.({});
const seen = typeof FileReader === "undefined" ? 0 : new FileReader();
if ("caches" in window) caches.open("a");
const state = { indexedDB: 1 };
state.indexedDB;
let type: OffscreenCanvas;`;
  expect(scriptGaps(code, "a.ts")).toEqual([]);
});

it("gives one warning for each feature", () => {
  const css = ".a { text-overflow: ellipsis }\n".repeat(5);
  expect(describeGaps(sourceGaps("ui.css", css))).toEqual([
    "warning: text-overflow: ellipsis: The text is cut without the dots. Shorten it in the game. " +
      "(ui.css:1:6, ui.css:2:6, ui.css:3:6 and 2 more)",
  ]);
});
