// What Hermes cannot parse in a page's scripts. The pinned Hermes takes the rest of the language,
// except for async generators and `using`. They become ordinary functions here, and nothing else
// changes: async functions stay as they are, because the engine runs its own ones faster.
import { transformSync } from "esbuild";

const unknown = /\basync\s*(?:function\b\s*)?\*|\busing\s+[\p{ID_Start}$_]/u;

/** The script and its map as Hermes takes them, or undefined when they can stay. */
export function lowerForHermes(
  code: string,
  map: object | null,
): { code: string; map: object } | undefined {
  // The words can also be in a text or a comment. Then esbuild finds nothing to do.
  if (!unknown.test(code)) return;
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
 * The text of a compiler's error for the page's author. `place` finds what a place in the script
 * was, and says whether that is a file of the web build and not a source file.
 */
export function readableSyntaxError(
  message: string,
  script: string,
  find: (line: number, column: number) => { place: string; built: boolean },
): string {
  const found = /^.*?:(\d+):(\d+): error: (.*)$/m.exec(message);
  if (!found) return message;
  const [line, column] = [+found[1]!, +found[2]!];
  const { place, built } = find(line, column);
  // A minified line can be the whole program.
  const near = (script.split("\n")[line - 1] ?? "").slice(Math.max(column - 41, 0), column + 60);
  return (
    `Hermes cannot compile ${place}: ${found[3]!}\n    ${near.trim()}` +
    (built
      ? "\nThis is a file of the web build. With build.sourcemap in the Vite config, the error names the source file."
      : "")
  );
}
