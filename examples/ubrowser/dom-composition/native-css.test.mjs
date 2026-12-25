import assert from "node:assert/strict";
import { test } from "node:test";
import { transformNativeCss } from "../../../packages/host/dom-composition/native-css.mjs";

test("form controls get border-box sizing that the page can override", () => {
  const { css } = transformNativeCss("button { box-sizing: content-box }");
  assert.match(css, /^:where\(button, select, input:is\(.*box-sizing: border-box/s);
  assert.ok(css.indexOf("border-box") < css.indexOf("content-box"));
});

test("the sizing rule follows imports", () => {
  const { css } = transformNativeCss('@charset "utf-8"; @import "a.css"; p { color: red }');
  assert.ok(css.indexOf("@import") < css.indexOf(":where"));
  assert.ok(css.indexOf(":where") < css.indexOf("p {"));
});

test("-webkit-line-clamp becomes the form that the style engine knows", () => {
  const { css, changes } = transformNativeCss(
    ".a:focus-visible { display: -webkit-box; -webkit-line-clamp: 2 } .b { display: -webkit-box; -webkit-line-clamp: none !important } .c { display: -webkit-box }",
  );
  assert.match(css, /\.a:focus-visible \{ display: flow-root; line-clamp: 2 -webkit-legacy \}/);
  assert.match(css, /\.b \{ display: flow-root; line-clamp: none !important \}/);
  assert.match(css, /\.c \{ display: -webkit-box \}/);
  assert.equal(changes.length, 2);
});

test("the parts of progress bars and sliders become boxes that Blitz draws", () => {
  const { css } = transformNativeCss(
    ".a::-webkit-progress-value { color: red } .b::-webkit-slider-runnable-track { height: 9px } ::-webkit-slider-thumb:hover { appearance: none } .c { accent-color: red }",
  );
  const own = css.slice(css.indexOf(".a")).replace(/\s+/g, "").replaceAll(";}", "}");
  const range = ":where(input[type=rangei])";
  assert.ok(own.startsWith(".a:where(progress)::after{color:red}"));
  assert.ok(own.includes(`:where(.b${range}){height:9px}`));
  assert.ok(own.includes(`.b${range}::before{height:9px}`));
  assert.ok(
    own.includes(`}:hover${range}::after{border-radius:0;background:none;appearance:none}`),
  );
  assert.ok(own.endsWith(".c{--hylo-accent:red;accent-color:red}"));
});

test("gives the colors of options to the open list", () => {
  const { css, changes } = transformNativeCss(
    ".a, select.b > option:checked { color: red; padding: 4px } .option { color: blue }",
  );
  const own = css.replace(/\s+/g, "").replaceAll(";}", "}");
  assert.ok(
    own.endsWith(
      "select.b>option[selected]{--hylo-color:red;padding:4px}.a{color:red;padding:4px}.option{color:blue}",
    ),
  );
  assert.ok(changes.includes("gave the colors of options in 1 rules to the open list"));
});

test("gives checkboxes their accent and their third state", () => {
  const { css } = transformNativeCss("input:indeterminate { accent-color: red }");
  assert.match(css, /\[type=radio i\]\) \{ caret-color: var\(--hylo-accent, auto\) !important \}/);
  assert.match(css, /input:is\(\[hylo-indeterminate\], progress:not\(\[value\]\)\) \{/);
});

test("finds modal dialogs and their backdrops by what the host sets", () => {
  const { css } = transformNativeCss(
    "dialog:modal { color: red } .a::backdrop, ::backdrop { color: blue }",
  );
  assert.match(css, /dialog\[hylo-modal\] \{ color: red \}/);
  assert.match(css, /\.a \+ hylo-backdrop, \* \+ hylo-backdrop \{ color: blue \}/);
});
