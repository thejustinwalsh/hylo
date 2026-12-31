import { expect, it } from "vitest";
import { cssGaps, describeGaps, htmlGaps, scriptGaps, sourceGaps } from "../src/gaps.ts";

const found = (gaps: ReturnType<typeof cssGaps>) =>
  gaps.map(({ line, column, feature }) => `${line}:${column} ${feature}`);

it("finds CSS that the app draws differently", () => {
  const css = `.a { color: red; transform: rotate(3deg) }
.b {
  transform: rotateY(40deg);
  -webkit-mask-box-image: none;
  background: url(a.png) fixed;
}
@container (width > 9px) { li::marker { width: 5cqw } }
.c { scroll-snap-type: x mandatory; margin-trim: none; width: --big(2) }
@counter-style a { symbols: x }`;
  expect(found(cssGaps(css, "a.css"))).toEqual([
    "3:3 3D transforms",
    "5:3 fixed backgrounds",
    "7:28 ::marker",
    "8:6 scroll snapping",
    "8:56 new CSS functions",
    "9:1 @counter-style",
  ]);
  expect(cssGaps("a { color: $red; // {\n", "a.scss")).toEqual([]);
});

it("leaves CSS that the app draws like a browser", () => {
  const css = `.a:has(b):focus-visible { filter: brightness(2) blur(1px); mask: linear-gradient(#000, #0000);
  border-image: url(a.png) 9 round; background-blend-mode: multiply;
  background-image: image-set("a.png" 1x, "b.png" 2x); mask-image: image-set("mask.png" 2x);
  text-overflow: ellipsis; -webkit-line-clamp: 2; backdrop-filter: blur(4px); float: left; aspect-ratio: 1; rotate: 20deg }`;
  expect(cssGaps(css, "a.css")).toEqual([]);
});

it("warns that a generated ellipsis does not get a text stroke", () => {
  const css = `.a { text-overflow: ellipsis; -webkit-text-stroke: 2px red }
.b { -webkit-text-stroke-width: 0; -webkit-text-stroke-color: red }`;
  expect(found(cssGaps(css, "a.css"))).toEqual(["1:31 -webkit-text-stroke on generated ellipses"]);
});

it("finds elements, and the styles and scripts of a page", () => {
  const html = `<!-- <select> -->
<select></select><select id="a" multiple></select><select size="1"></select><details><summary></summary></details><audio src="a.mp3"></audio><input type="range"><input placeholder="Name"><input type="checkbox"><textarea></textarea>
<p style="-webkit-mask-box-image: url(a.png) 9"><details>a</details><meter></meter>
<style>
  p::first-line { color: red }
</style><script type="module">new WebTransport("a")</script>
<input type="file"><form method="post"></form>
<a href="b" contenteditable="false"></a><a href="b" download></a><p contenteditable></p>`;
  expect(found(htmlGaps(html, "index.html")).sort()).toEqual(
    [
      "2:18 <select> as a list",
      "3:1 -webkit-mask-box-image",
      "3:49 <details> without a <summary>",
      "5:3 ::first-line",
      "6:35 WebTransport",
      "7:20 a form with POST",
      "8:41 a link that saves a file",
      "8:66 contenteditable",
    ].sort(),
  );
});

it("finds browser APIs in a script", () => {
  const code = `import { WebGLRenderer } from "three";
const key: IDBFactory = window.indexedDB;
element.attachShadow();
canvas.getContext("webgl2");
row.innerHTML = \`<div>
  <video src="\${n}"></video></div>\`;
navigator.share({ text: "a" });`;
  expect(found(scriptGaps(code, "a.ts")).sort()).toEqual([
    "1:10 WebGLRenderer",
    "2:25 indexedDB",
    "3:9 attachShadow()",
    "4:19 a webgl2 context",
    "6:3 <video>",
    "7:1 navigator.share",
  ]);
  expect(
    found(scriptGaps("export const a = <select multiple><option /></select>", "a.jsx")),
  ).toEqual(["1:18 <select> as a list"]);
});

it("locates literal 2D contexts and groups their native display warning", () => {
  const code = [
    'c.getContext("2d", { alpha: true });',
    "c?.getContext('2d');",
    'c["getContext"]?.(`2d`);',
    'c?.[`getContext`]?.(("2d" as const));',
    'c.getContext("webgpu"); c.getContext(kind); c[key]("2d");',
    `const sample = "c.getContext('2d')"; // c.getContext("2d")`,
    "type Probe = { getContext(type: '2d'): unknown };",
  ].join("\n");
  const gaps = scriptGaps(code, "card.ts");
  expect(found(gaps)).toEqual([
    "1:14 Canvas 2D",
    "2:15 Canvas 2D",
    "3:19 Canvas 2D",
    "4:22 Canvas 2D",
  ]);
  expect(describeGaps(gaps)).toEqual([
    "warning: Canvas 2D: Hylo bakes DOM canvas textures. Visible 2D canvases stay blank. " +
      "Use SVG, an image or WebGPU for UI. OffscreenCanvas supports pixel operations only. (card.ts:1:14, card.ts:2:15, card.ts:3:19 and 1 more)",
  ]);
});

it("leaves names that the script declares or tests for", () => {
  const code = `import { Notification } from "./toasts.ts";
new Notification(1);
if (navigator.vibrate) navigator.vibrate(10);
navigator.share?.({});
const seen = typeof WebTransport === "undefined" ? 0 : new WebTransport("a");
if ("caches" in window) caches.open("a");
const state = { indexedDB: 1 };
state.indexedDB;
let type: OffscreenCanvas;`;
  expect(scriptGaps(code, "a.ts")).toEqual([]);
});

it("gives one warning for each feature", () => {
  const css = ".a { scroll-snap-type: x mandatory }\n".repeat(5);
  expect(describeGaps(sourceGaps("ui.css", css))).toEqual([
    "warning: scroll snapping: The list stops anywhere. " +
      "Call scrollTo when the scrolling ends. " +
      "(ui.css:1:6, ui.css:2:6, ui.css:3:6 and 2 more)",
  ]);
});

it("popovers and dialogs are not reported", () => {
  const page = '<p popover id="a">Hi</p><dialog id="b">Hi</dialog>';
  expect(found(htmlGaps(page, "index.html"))).toEqual([]);
  const script = "a.showPopover(); b.showModal();";
  expect(found(scriptGaps(script, "main.ts"))).toEqual([]);
});

it("only an image in content that is not a url() is reported", () => {
  const css =
    ".a { content: url(a.png) }\n.b::before { content: url(a.png) 'x' }\n" +
    ".c::before { content: linear-gradient(red, blue) }\n.d { content: 'image-set' }";
  expect(found(sourceGaps("ui.css", css))).toEqual(["3:14 a gradient or image-set() in content"]);
});

it("classifies content functions outside text and URLs once", () => {
  const css = [
    '.a { content: url("gradient(red).png") / "cross-fade(a,b)" }',
    '.b { content: "image-set(url(a.png) 1x)" }',
    ".c { content: image-set(url(a.png) 1x) }",
    ".d { content: -webkit-image-set(url(a.png) 1x) }",
    ".e { content: cross-fade(url(a.png), url(b.png)) }",
    ".f { content: url(assets/image-set\\(old\\).png) }",
  ].join("\n");
  expect(found(sourceGaps("ui.css", css))).toEqual([
    "3:6 a gradient or image-set() in content",
    "4:6 a gradient or image-set() in content",
    "5:6 a gradient or image-set() in content",
  ]);
});
