// Compose the source maps of successive rounds into one map that points from
// the final code back to the first input.

interface RawMap {
  version: number;
  file?: string;
  sourceRoot?: string;
  sources: string[];
  sourcesContent?: (string | null)[];
  names: string[];
  mappings: string;
}

/** One mapping: generated column, then source index, line, column and name index. */
type Segment = readonly [number, number, number, number, number];

const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = new Map([...CHARS].map((char, index) => [char, index]));

function decode(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let source = 0;
  let line = 0;
  let column = 0;
  let name = 0;
  for (const text of mappings.split(";")) {
    const segments: Segment[] = [];
    let generated = 0;
    for (const part of text.split(",")) {
      if (part === "") continue;
      const fields: number[] = [];
      let value = 0;
      let shift = 0;
      for (const char of part) {
        const digit = VALUES.get(char);
        if (digit === undefined) throw new Error(`invalid source map character ${char}`);
        value += (digit & 31) * 2 ** shift;
        if (digit & 32) {
          shift += 5;
        } else {
          fields.push(value % 2 === 1 ? -(value - 1) / 2 : value / 2);
          value = 0;
          shift = 0;
        }
      }
      generated += fields[0] ?? 0;
      // A segment of one field maps to no source. It ends the mapping before it.
      if (fields.length < 4) {
        segments.push([generated, -1, 0, 0, -1]);
        continue;
      }
      source += fields[1]!;
      line += fields[2]!;
      column += fields[3]!;
      if (fields.length > 4) name += fields[4]!;
      segments.push([generated, source, line, column, fields.length > 4 ? name : -1]);
    }
    segments.sort((a, b) => a[0] - b[0]);
    lines.push(segments);
  }
  return lines;
}

function vlq(value: number): string {
  let rest = value < 0 ? -value * 2 + 1 : value * 2;
  let out = "";
  do {
    let digit = rest % 32;
    rest = Math.floor(rest / 32);
    if (rest > 0) digit += 32;
    out += CHARS[digit];
  } while (rest > 0);
  return out;
}

function encode(lines: readonly (readonly Segment[])[]): string {
  let source = 0;
  let line = 0;
  let column = 0;
  let name = 0;
  return lines
    .map((segments) => {
      let generated = 0;
      return segments
        .map((segment) => {
          let out = vlq(segment[0] - generated);
          generated = segment[0];
          if (segment[1] < 0) return out;
          out += vlq(segment[1] - source) + vlq(segment[2] - line) + vlq(segment[3] - column);
          source = segment[1];
          line = segment[2];
          column = segment[3];
          if (segment[4] >= 0) {
            out += vlq(segment[4] - name);
            name = segment[4];
          }
          return out;
        })
        .join(",");
    })
    .join(";");
}

/** The segment that covers `column` on a line: the last one that starts at or before it. */
function lookup(segments: readonly Segment[] | undefined, column: number): Segment | undefined {
  if (!segments) return undefined;
  let low = 0;
  let high = segments.length - 1;
  let found: Segment | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (segments[middle]![0] <= column) {
      found = segments[middle];
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/**
 * `later` maps its output to the code that `earlier` produced. The result maps
 * that output to the sources of `earlier`. A position that `earlier` does not
 * map has no source in the result either.
 */
export function composeSourceMaps(earlier: string, later: string): string {
  const first = JSON.parse(earlier) as RawMap;
  const second = JSON.parse(later) as RawMap;
  const firstLines = decode(first.mappings);
  const names: string[] = [];
  const nameIndex = new Map<string, number>();
  const intern = (name: string | undefined): number => {
    if (name === undefined) return -1;
    let index = nameIndex.get(name);
    if (index === undefined) {
      index = names.length;
      names.push(name);
      nameIndex.set(name, index);
    }
    return index;
  };
  const lines = decode(second.mappings).map((segments) => {
    const out: Segment[] = [];
    for (const segment of segments) {
      const origin = segment[1] < 0 ? undefined : lookup(firstLines[segment[2]], segment[3]);
      const mapped: Segment =
        origin === undefined || origin[1] < 0
          ? [segment[0], -1, 0, 0, -1]
          : [
              segment[0],
              origin[1],
              origin[2],
              // The earlier map is only as fine as its segments.
              origin[3],
              intern(origin[4] >= 0 ? first.names[origin[4]] : second.names[segment[4]]),
            ];
      const last = out[out.length - 1];
      // Two unmapped segments in a row say nothing more than one.
      if (mapped[1] < 0 && (last === undefined || last[1] < 0)) continue;
      out.push(mapped);
    }
    return out;
  });
  const composed: RawMap = {
    version: 3,
    ...(second.file === undefined ? {} : { file: second.file }),
    ...(first.sourceRoot === undefined ? {} : { sourceRoot: first.sourceRoot }),
    sources: first.sources,
    ...(first.sourcesContent === undefined ? {} : { sourcesContent: first.sourcesContent }),
    names,
    mappings: encode(lines),
  };
  return JSON.stringify(composed);
}
