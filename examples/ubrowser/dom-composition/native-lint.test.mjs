import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const eslint = new ESLint({ cwd: path("."), overrideConfigFile: path("eslint.config.mjs") });
const javascript = `import * as THREE from "three";
import { WebGLRenderer as Renderer } from "three";
import { createPortal } from "react-dom";
new THREE.WebGLRenderer();
new Renderer();
const scratch = document.createElement("canvas");
scratch.getContext("2d");
const button = window.document.querySelector("button");
button.innerHTML = "Start";
window.matchMedia("(pointer: coarse)");
localStorage.getItem("best");
new window.ResizeObserver(() => {});
function scoped(document, localStorage, THREE, Renderer) {
  document.createElement("canvas");
  localStorage.getItem("best");
  new THREE.WebGLRenderer();
  new Renderer();
}
const mock = { getContext() {}, innerHTML: "" };
mock.getContext("2d");
mock.innerHTML = "OK";
`;

const asWarnings = (result) => {
  assert.equal(result.errorCount, 0);
  assert.ok(result.messages.every(({ severity }) => severity === 1));
  return result.messages.map(({ line, column, message }) => ({ line, column, message }));
};

test("ESLint warns by capability and ignores shadowed globals and unrelated objects", async () => {
  const [result] = await eslint.lintText(javascript, { filePath: "compat.mjs" });
  const warnings = asWarnings(result);
  assert.deepEqual(
    warnings.map(({ line }) => line),
    [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  );
  assert.match(warnings[1].message, /graphics:.*WebGLRenderer/);
  assert.match(warnings[4].message, /graphics:.*'2d'/);
  assert.match(warnings[7].message, /browser-service: matchMedia/);
});

test("Oxlint emits the same JavaScript warnings at the same source positions", async () => {
  const work = await mkdtemp(join(tmpdir(), "hylo-native-lint-"));
  try {
    const file = join(work, "compat.mjs");
    await writeFile(file, javascript);
    const output = execFileSync(
      process.execPath,
      [
        path("node_modules/oxlint/bin/oxlint"),
        "--config",
        path(".oxlintrc.json"),
        "--format",
        "json",
        file,
      ],
      { cwd: work, encoding: "utf8" },
    );
    const diagnostics = JSON.parse(output).diagnostics;
    assert.ok(diagnostics.every(({ severity }) => severity === "warning"));
    const actual = diagnostics
      .map(({ message, labels }) => ({
        message,
        line: labels[0].span.line,
        column: labels[0].span.column,
      }))
      .sort((a, b) => a.line - b.line || a.column - b.column);
    const [result] = await eslint.lintText(javascript, { filePath: "compat.mjs" });
    assert.deepEqual(actual, asWarnings(result));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("ESLint runs the shared HTML and CSS profile as source-located warnings", async () => {
  const [html] = await eslint.lintText("<!doctype html>\n<canvas></canvas>\n<dialog></dialog>", {
    filePath: "index.html",
  });
  const [css] = await eslint.lintText("canvas {\n  backdrop-filter: blur(2px);\n}", {
    filePath: "style.css",
  });
  assert.deepEqual(
    asWarnings(html).map(({ line, column }) => [line, column]),
    [[3, 1]],
  );
  assert.match(html.messages[0].message, /^HTML_ELEMENT/);
  assert.deepEqual(
    asWarnings(css).map(({ line, column }) => [line, column]),
    [[2, 3]],
  );
  assert.match(css.messages[0].message, /^CSS_DECLARATION/);
});
