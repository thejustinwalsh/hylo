// Fonts for probe-pages.ts: a TrueType font whose letter has a color glyph (COLR version 1) that
// we write, a font without one of its tables, and damaged ones.
// https://learn.microsoft.com/typography/opentype/spec/colr

/** Bytes, with other paints whose place goes into three bytes at an offset. */
export type Paint = number[] | { bytes: number[]; to: [at: number, paint: Paint][] };
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u24 = (n: number) => [(n >> 16) & 255, ...u16(n)];
const u32 = (n: number) => [(n >>> 24) & 255, ...u24(n)];
/** A number between -2 and 2. */
const small = (n: number) => u16(Math.round(n * 16384));

export const solid = (color = 0, alpha = 1): Paint => [2, ...u16(color), ...small(alpha)];
export const glyphAgain = (glyph: number): Paint => [11, ...u16(glyph)];
export const layers = (count: number, first: number): Paint => [1, count, ...u32(first)];
export const clip = (glyph: number, paint: Paint): Paint => ({
  bytes: [10, 0, 0, 0, ...u16(glyph)],
  to: [[1, paint]],
});
export const translate = (paint: Paint, x: number, y: number): Paint => ({
  bytes: [14, 0, 0, 0, ...u16(x), ...u16(y)],
  to: [[1, paint]],
});
export const scale = (paint: Paint, x: number, y: number): Paint => ({
  bytes: [16, 0, 0, 0, ...small(x), ...small(y)],
  to: [[1, paint]],
});
/** An angle of 1 is half a turn. */
export const rotate = (paint: Paint, angle: number): Paint => ({
  bytes: [24, 0, 0, 0, ...small(angle)],
  to: [[1, paint]],
});
export const skew = (paint: Paint, x: number, y: number): Paint => ({
  bytes: [28, 0, 0, 0, ...small(x), ...small(y)],
  to: [[1, paint]],
});
export const transform = (paint: Paint, matrix: number[]): Paint => ({
  bytes: [12, 0, 0, 0, 0, 0, 0],
  to: [
    [1, paint],
    [4, matrix.flatMap((n) => u32(Math.round(n * 65536)))],
  ],
});
export const composite = (over: Paint, mode: number, under: Paint): Paint => ({
  bytes: [32, 0, 0, 0, mode, 0, 0, 0],
  to: [
    [1, over],
    [5, under],
  ],
});
export const stops = (list: [offset: number, color: number][], extend = 0) => [
  extend,
  ...u16(list.length),
  ...list.flatMap(([offset, color]) => [...small(offset), ...u16(color), ...small(1)]),
];
const filled = (kind: number, line: number[], rest: number[]): Paint => ({
  bytes: [kind, 0, 0, 0, ...rest],
  to: [[1, line]],
});
export const linear = (line: number[], ...points: number[]) => filled(4, line, points.flatMap(u16));
export const radial = (line: number[], ...circles: number[]) =>
  filled(6, line, circles.flatMap(u16));
export const sweep = (line: number[], x: number, y: number, from: number, to: number) =>
  filled(8, line, [...u16(x), ...u16(y), ...small(from), ...small(to)]);

function write(paint: Paint): number[] {
  if (Array.isArray(paint)) return paint;
  const out = [...paint.bytes];
  for (const [at, next] of paint.to) {
    out.splice(at, 3, ...u24(out.length));
    for (const byte of write(next)) out.push(byte);
  }
  return out;
}

/** A list of paints with their places, and with a glyph's number for each if there are any. */
function writeList(paints: readonly Paint[], glyphs?: readonly number[]): number[] {
  const head = u32(paints.length);
  const body: number[] = [];
  const size = head.length + paints.length * (glyphs ? 6 : 4);
  paints.forEach((paint, i) => {
    if (glyphs) head.push(...u16(glyphs[i]!));
    head.push(...u32(size + body.length));
    for (const byte of write(paint)) body.push(byte);
  });
  for (const byte of body) head.push(byte);
  return head;
}

/** The COLR table: the paints of glyphs, and the layers that `layers` names. */
export function colorTable(glyphs: Readonly<Record<number, Paint>>, more: readonly Paint[] = []) {
  const numbers = Object.keys(glyphs).map(Number);
  const base = writeList(
    numbers.map((glyph) => glyphs[glyph]!),
    numbers,
  );
  const list = writeList(more);
  const head = [...u16(1), ...u16(0), ...u32(0), ...u32(0), ...u16(0), ...u32(34)];
  const table = new Uint8Array(34 + base.length + list.length);
  table.set([...head, ...u32(34 + base.length), ...u32(0), ...u32(0), ...u32(0)]);
  table.set(base, 34);
  table.set(list, 34 + base.length);
  return table;
}
/** Red, green, and a blue that is half transparent. */
const palette = Uint8Array.from(
  [
    u16(0),
    u16(3),
    u16(1),
    u16(3),
    u32(14),
    u16(0),
    [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 128],
  ].flat(),
);

export type Tables = ReadonlyMap<string, Uint8Array>;
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function tablesOf(font: Uint8Array): Tables {
  const data = view(font);
  const tables = new Map<string, Uint8Array>();
  for (let i = 0; i < data.getUint16(4); i++) {
    const at = 12 + 16 * i;
    const start = data.getUint32(at + 8);
    const name = String.fromCharCode(...font.subarray(at, at + 4));
    tables.set(name, font.subarray(start, start + data.getUint32(at + 12)));
  }
  return tables;
}

export function fontOf(tables: Tables): Uint8Array {
  const names = [...tables.keys()].sort();
  const padded = (length: number) => Math.ceil(length / 4) * 4;
  let at = 12 + 16 * names.length;
  const font = new Uint8Array(
    [...tables.values()].reduce((sum, { length }) => sum + padded(length), at),
  );
  const data = view(font);
  data.setUint32(0, 0x10000);
  data.setUint16(4, names.length);
  names.forEach((name, i) => {
    const table = tables.get(name)!;
    const record = 12 + 16 * i;
    for (let c = 0; c < 4; c++) font[record + c] = name.charCodeAt(c);
    data.setUint32(record + 8, at);
    data.setUint32(record + 12, table.length);
    font.set(table, at);
    at += padded(table.length);
  });
  return font;
}

export const withColors = (font: Uint8Array, table: Uint8Array) =>
  fontOf(new Map([...tablesOf(font), ["COLR", table], ["CPAL", palette]]));

/** The number of a letter's glyph, from a character map of format 4. */
export function glyphOf(font: Uint8Array, letter: string): number {
  const map = view(tablesOf(font).get("cmap")!);
  const code = letter.charCodeAt(0);
  for (let i = 0; i < map.getUint16(2); i++) {
    const at = map.getUint32(8 + 8 * i);
    if (map.getUint16(at) !== 4) continue;
    const size = map.getUint16(at + 6);
    for (let s = 0; s < size; s += 2) {
      const start = map.getUint16(at + 16 + size + s);
      if (code > map.getUint16(at + 14 + s) || code < start) continue;
      const delta = map.getUint16(at + 16 + 2 * size + s);
      const place = at + 16 + 3 * size + s;
      const range = map.getUint16(place);
      return ((range ? map.getUint16(place + range + 2 * (code - start)) : code) + delta) & 0xffff;
    }
  }
  throw new Error(`The font has no ${letter}`);
}

/** One byte in `share` gets another value, the same ones in each run. */
export function damage(bytes: Uint8Array, share: number, seed: number): Uint8Array {
  const out = bytes.slice();
  let state = 12345 + seed * 777;
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 8;
  for (let i = Math.max(2, Math.min(out.length / share, 60_000)); i > 0; i--)
    out[next() % out.length] = next() & 255;
  return out;
}
