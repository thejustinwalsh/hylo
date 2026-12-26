// What Hermes cannot parse in a page's scripts, and copies of memory that it does item by item. The pinned Hermes takes the rest of the language,
// except for async generators and `using`. They become ordinary functions here, and nothing else
// of the syntax changes: async functions stay as they are, because the engine runs its own ones faster.
import { createRequire } from "node:module";
import { copyEdits } from "./byte-copies.ts";
import { applyEdits, editMap } from "./source-maps.ts";

const unknown =
  /\basync\s*(?:function\b\s*)?\*|\busing\s+[\p{ID_Start}$_][\p{ID_Continue}$]*\s*(?:=|of\b)/u;

/** The script and its map as Hermes takes them, or undefined when they can stay. */
export function lowerForHermes(
  code: string,
  map: object | null,
): { code: string; map: object | null } | undefined {
  const edits = copyEdits(code);
  const copied = edits.length
    ? { code: applyEdits(code, edits), map: map && editMap(map, code, edits) }
    : undefined;
  const lowered = lowerSyntax(copied?.code ?? code, copied ? copied.map : map);
  return lowered ?? copied;
}

function lowerSyntax(code: string, map: object | null): { code: string; map: object } | undefined {
  // The words can also be in a text or a comment. Then esbuild finds nothing to do.
  if (!unknown.test(code)) return;
  // Only here, so that a build for the desktop does not load it.
  const require = createRequire(import.meta.url);
  const { transformSync } = require("esbuild") as typeof import("esbuild");
  const inline = map
    ? "\n//# sourceMappingURL=data:application/json;base64," +
      Buffer.from(JSON.stringify(map)).toString("base64")
    : "";
  const result = transformSync(code + inline, {
    supported: { "async-generator": false, using: false },
    sourcemap: "external",
    // The names of files come from the map that goes in.
    sourcesContent: true,
    charset: "utf8",
    legalComments: "inline",
    logLevel: "silent",
  });
  return { code: result.code, map: JSON.parse(result.map) as object };
}

/**
 * The text of a compiler's error for the page's author. `placeOf` finds what a place in the script
 * was before the build.
 */
export function readableSyntaxError(
  message: string,
  script: string,
  placeOf: (line: number, column: number) => string,
): string {
  const found = /^.*?:(\d+):(\d+): error: (.*)$/m.exec(message);
  if (!found) return message;
  const [line, column] = [+found[1]!, +found[2]!];
  // A minified line can be the whole program.
  const near = (script.split("\n")[line - 1] ?? "").slice(Math.max(column - 41, 0), column + 60);
  return `Hermes cannot compile ${placeOf(line, column)}: ${found[3]!}\n    ${near.trim()}`;
}
