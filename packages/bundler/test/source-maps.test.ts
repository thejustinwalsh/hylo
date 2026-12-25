import { SourceMap, type SourceMapPayload } from "node:module";
import { transformSync } from "esbuild";
import { expect, it } from "vitest";
import { lowerForHermes, readableSyntaxError } from "../src/hermes-syntax.ts";
import { editMap, followMap, mapsBy } from "../src/source-maps.ts";

const placeOf = (code: string, map: object, text: string) => {
  const lines = code.split("\n");
  const line = lines.findIndex((each) => each.includes(text));
  const entry = new SourceMap(map as SourceMapPayload).findEntry(line, lines[line]!.indexOf(text));
  return "originalSource" in entry
    ? `${entry.originalSource}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
    : "none";
};
const source = `const speed = 1;
export function go() {
  return window.first + window.second(speed);
}
export async function* steps() {
  yield marker();
}
`;
const minified = transformSync(source, {
  minifyWhitespace: true,
  sourcemap: "external",
  sourcefile: "game.ts",
});

it("keeps the places of a script behind an edit", () => {
  const { code } = minified;
  const map = JSON.parse(minified.map) as object;
  const edits = [...code.matchAll(/window/g)].map(({ index }) => ({
    start: index,
    end: index + 6,
    text: "globalThis",
  }));
  const edited = code.replaceAll("window", "globalThis");
  const changed = editMap(map, code, edits);
  for (const text of ["second", "marker"])
    expect(placeOf(edited, changed, text)).toBe(placeOf(code, map, text));
  expect(placeOf(edited, changed, "marker")).toBe("game.ts:6:9");
});

it("lowers async generators and `using`, and nothing else", () => {
  const map = JSON.parse(minified.map) as object;
  const lowered = lowerForHermes(minified.code, map)!;
  expect(lowered.code).not.toMatch(/async\s*function\s*\*/);
  expect(placeOf(lowered.code, lowered.map, "marker")).toBe("game.ts:6:9");
  const using = lowerForHermes("{ using file = open(); }", null)!;
  expect(using.code).not.toMatch(/using file/);
  const kept = `class A { #p = 1; static { this.q = 2; } has(o) { return #p in o; } }
async function wait() { for await (const x of [1]) x ?? 2n; }
`;
  expect(lowerForHermes(kept, null)).toBeUndefined();
  expect(lowerForHermes(kept + "async function* a() {}", null)!.code.replace(/\s+/g, "")).toContain(
    kept.replace(/\s+/g, ""),
  );
});

it("follows a map through others, and names a compiler's error", () => {
  const map = JSON.parse(minified.map) as object;
  const outer = transformSync(minified.code, {
    sourcemap: "external",
    sourcefile: "/dist/app.js",
  });
  const chain = followMap(
    JSON.parse(outer.map) as object,
    mapsBy((file) => (file === "/dist/app.js" ? map : undefined)),
    (file) => "src/" + file,
  );
  expect(placeOf(outer.code, chain, "marker")).toBe("src/game.ts:6:9");
  expect(chain).not.toHaveProperty("sourcesContent");
  const message = readableSyntaxError(
    "hermesc failed: /stage/app.js:1:7: error: this is not supported\nconst",
    "const speed = 1",
    () => ({ place: "src/game.ts:1:7", built: false }),
  );
  expect(message).toBe(
    "Hermes cannot compile src/game.ts:1:7: this is not supported\n    const speed = 1",
  );
});
