// The stack traces of an app that runs modules of a Vite dev server, with the lines of the
// source files. The app has the modules after Vite changed them.
import { SourceMap, type SourceMapPayload } from "node:module";

/** Takes the map off the end of a module, where Vite puts it. */
export function takeMap(code: string): { code: string; map: object | null } {
  const found =
    /\n\/\/# sourceMappingURL=data:application\/json;(?:charset=[^;]+;)?base64,(\S+)\s*$/.exec(
      code,
    );
  if (!found) return { code, map: null };
  return {
    code: code.slice(0, found.index),
    map: JSON.parse(Buffer.from(found[1]!, "base64").toString()) as object,
  };
}

/**
 * Names the places in the text of an error as the source files have them, such as
 * src/main.ts:12:5. It leaves out the lines of the app itself and of Vite's client.
 */
export function readableTrace(text: string, origin: string, maps: ReadonlyMap<string, object>) {
  if (!/^\s+at .*:\d+:\d+\)?$/m.test(text)) return text;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const frame = /^(\s+at )(.*?) ?\(?(?:address at )?([^\s()]*):(\d+):(\d+)\)?$/.exec(line);
    if (!frame) {
      if (!/^\s+at .*\(native\)$/.test(line)) lines.push(line);
      continue;
    }
    const [, start, name, address, row, column] = frame as unknown as string[];
    if (!address!.startsWith(origin + "/")) continue;
    const path = address!.slice(origin.length);
    if (path.startsWith("/@vite/")) continue;
    const map = maps.get(path);
    const place = map && new SourceMap(map as SourceMapPayload).findEntry(+row! - 1, +column! - 1);
    const [at, to] =
      place && "originalLine" in place
        ? [place.originalLine + 1, place.originalColumn + 1]
        : [row, column];
    const file = path
      .slice(1)
      .replace(/[?#].*$/, "")
      .replace(/^@fs\//, "/");
    // Hermes names the parts of an async function like this.
    const called = name!.replace(/^\?anon_\d+_/, "").replace(/^anonymous$/, "");
    lines.push(called ? `${start}${called} (${file}:${at}:${to})` : `${start}${file}:${at}:${to}`);
  }
  return lines.join("\n");
}
