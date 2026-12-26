// Follows a compiler's source map through the maps of the files that it names. Hermes' compiler
// has an option for this, but writes a map of the script that it read.
import { SourceMap, type SourceMapPayload } from "node:module";

type Json = Partial<SourceMapPayload> & Record<string, unknown>;
export interface Place {
  readonly file: string;
  /** From 0, as in maps. */
  readonly line: number;
  readonly column: number;
}

const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const values = new Map([...digits].map((digit, value) => [digit, value]));
function decode(text: string): number[] {
  const numbers: number[] = [];
  let [value, shift] = [0, 0];
  for (const digit of text) {
    const part = values.get(digit)!;
    value += (part & 31) * 2 ** shift;
    shift += 5;
    if (part & 32) continue;
    numbers.push(value % 2 ? -(value - 1) / 2 : value / 2);
    [value, shift] = [0, 0];
  }
  return numbers;
}
function encode(number: number): string {
  let rest = number < 0 ? -number * 2 + 1 : number * 2;
  let text = "";
  do {
    const part = rest % 32;
    rest = Math.floor(rest / 32);
    text += digits[rest ? part + 32 : part]!;
  } while (rest);
  return text;
}

/** Calls `change` with each segment of a map: its line and column, and the place that it names. */
function rewrite(mappings: string, change: (segment: Segment) => Segment | undefined): string {
  let place = [0, 0, 0];
  let written = [0, 0, 0];
  const rows: string[][] = [];
  const columns: number[] = [];
  for (const [line, row] of mappings.split(";").entries()) {
    let column = 0;
    for (const text of row ? row.split(",") : []) {
      const numbers = decode(text);
      column += numbers[0]!;
      const named = numbers.length > 1;
      if (named) place = place.map((value, index) => value + numbers[index + 1]!);
      const segment = change({ line, column, ...(named && { place: place as Segment["place"] }) });
      if (!segment) continue;
      let out = encode(segment.column - (columns[segment.line] ?? 0));
      columns[segment.line] = segment.column;
      if (segment.place) {
        for (const [index, value] of segment.place.entries())
          out += encode(value - written[index]!);
        written = segment.place;
      }
      (rows[segment.line] ??= []).push(out);
    }
  }
  return Array.from(rows, (row) => row?.join(",") ?? "").join(";");
}
interface Segment {
  readonly line: number;
  readonly column: number;
  /** The source's number, the line and the column. */
  readonly place?: [source: number, line: number, column: number] | undefined;
}

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
/** The code after the edits, which are in its order. */
export function applyEdits(code: string, edits: readonly Edit[]): string {
  let changed = "";
  let from = 0;
  for (const { start, end, text } of edits) {
    changed += code.slice(from, start) + text;
    from = end;
  }
  return changed + code.slice(from);
}

/** The map of `code` after the edits, which are in its order. */
export function editMap(map: object, code: string, edits: readonly Edit[]): object {
  const starts = (text: string) => {
    const found = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) found.push(at + 1);
    return found;
  };
  const before = starts(code);
  const after = starts(applyEdits(code, edits));
  // Segments come in the order of the code, as the edits do.
  let [next, moved, row] = [0, 0, 0];
  const mappings = rewrite((map as Json).mappings ?? "", ({ line, column, place }) => {
    const at = (before[line] ?? 0) + column;
    for (; next < edits.length && edits[next]!.end <= at; next++) {
      const { start, end, text } = edits[next]!;
      moved += text.length - (end - start);
    }
    const edit = edits[next];
    // Inside an edit, only its start still has a place.
    if (edit && edit.start < at) return undefined;
    const to = at + moved;
    while ((after[row + 1] ?? Infinity) <= to) row++;
    return { line: row, column: to - after[row]!, ...(place && { place }) };
  });
  return { ...map, mappings };
}

/** Where a place of a file comes from, through every map that `mapOf` knows. */
export function follow(place: Place, mapOf: (file: string) => SourceMap | undefined): Place {
  // Each step is a file that a tool wrote, so there are only a few.
  for (let step = 0; step < 8; step++) {
    const entry = mapOf(place.file)?.findEntry(place.line, place.column);
    if (!entry || !("originalSource" in entry) || !entry.originalSource) break;
    place = {
      file: entry.originalSource,
      line: entry.originalLine,
      column: entry.originalColumn,
    };
  }
  return place;
}

/** The map with the places at the start of the chain. `nameOf` gives a file its name in it. */
export function followMap(
  map: object,
  mapOf: (file: string) => SourceMap | undefined,
  nameOf: (file: string) => string,
): object {
  const { sources = [], mappings = "", names: _, sourcesContent: __, ...rest } = map as Json;
  const files = new Map<string, number>();
  const chained = rewrite(mappings, ({ place, ...at }) => {
    if (!place) return at;
    const [source, line, column] = place;
    const end = follow({ file: sources[source]!, line, column }, mapOf);
    const name = nameOf(end.file);
    if (!files.has(name)) files.set(name, files.size);
    return { ...at, place: [files.get(name)!, end.line, end.column] };
  });
  return { ...rest, sources: [...files.keys()], names: [], mappings: chained };
}

/** Reads each file's map once. `load` gives the map, with the names of files made absolute. */
export function mapsBy(load: (file: string) => object | undefined) {
  const known = new Map<string, SourceMap | undefined>();
  return (file: string): SourceMap | undefined => {
    if (!known.has(file)) {
      const map = load(file);
      known.set(file, map && new SourceMap(map as SourceMapPayload));
    }
    return known.get(file);
  };
}
