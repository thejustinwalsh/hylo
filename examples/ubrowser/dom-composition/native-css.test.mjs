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

test(":focus-visible becomes :focus only in selectors", () => {
  const { css, changes } = transformNativeCss(
    '@media (width > 1px) { .a:focus-visible, .b:not(:focus-visible) { content: ":focus-visible" } }',
  );
  assert.match(css, /\.a:focus, \.b:not\(:focus\) \{ content: ":focus-visible" \}/);
  assert.equal(changes.length, 2);
});
