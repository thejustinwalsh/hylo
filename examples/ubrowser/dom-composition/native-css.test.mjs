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
