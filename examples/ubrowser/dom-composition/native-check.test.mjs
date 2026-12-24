import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, createLogger } from "vite";
import { checkNativeDocument, inspectNativeHtml } from "./native-check.mjs";
import { nativeDocumentCheck } from "./vite-native-check.mjs";

const fixture = fileURLToPath(new URL("index.html", import.meta.url));
const page = (markup) => `<!doctype html>\n${markup}`;

test("ordinary unnamed canvas and its surrounding controls pass the profile", () => {
  assert.deepEqual(checkNativeDocument(fixture), []);
});

test("CSS diagnostics point to the stylesheet or original inline HTML line", () => {
  const result = inspectNativeHtml(
    page(
      `<canvas></canvas>\n<style>\ncanvas:hover { backdrop-filter: blur(2px) }\ncanvas { display: grid }\n</style>`,
    ),
    "demo.html",
  );
  assert.deepEqual(
    result.diagnostics.map(({ code, line }) => [code, line]),
    [
      ["CSS_SELECTOR", 4],
      ["CSS_DECLARATION", 4],
      ["CSS_DECLARATION", 5],
    ],
  );
});

test("missing and ambiguous canvases report an explicit boundary", () => {
  for (const markup of ["<main></main>", "<canvas></canvas><canvas></canvas>"]) {
    assert.deepEqual(
      inspectNativeHtml(page(markup), "demo.html").diagnostics.map(({ code }) => code),
      ["HTML_CANVAS_COUNT"],
    );
  }
});

test("Vite checks the actual emitted HTML and extracted CSS", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "hylo-vite-native-check-")));
  try {
    await writeFile(
      join(root, "index.html"),
      page('<canvas></canvas><script type="module" src="/main.mjs"></script>'),
    );
    await writeFile(
      join(root, "main.mjs"),
      'import "./game.css"; console.log(document.querySelector("canvas"));',
    );
    const css = join(root, "game.css");
    const options = {
      configFile: false,
      root,
      base: "/game/",
      plugins: [nativeDocumentCheck()],
      logLevel: "silent",
    };
    await writeFile(css, "canvas { display:block; width:100% }");
    await build(options);
    await writeFile(css, "canvas { backdrop-filter:blur(2px) }");
    await assert.rejects(build(options), /CSS_DECLARATION backdrop-filter:/);
    const warnings = [];
    const logger = createLogger("silent");
    logger.warn = (warning) => warnings.push(warning);
    await build({
      ...options,
      customLogger: logger,
      plugins: [nativeDocumentCheck({ severity: "warn" })],
    });
    assert.ok(warnings.some((warning) => warning.includes("CSS_DECLARATION backdrop-filter:")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
