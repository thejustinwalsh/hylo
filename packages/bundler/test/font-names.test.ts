import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { licensesOf } from "../src/app-licenses.ts";
import { fontNames } from "../src/font-names.ts";

const numbers = (size: 2 | 4, ...values: number[]) => {
  const bytes = Buffer.alloc(values.length * size);
  values.forEach((value, index) => bytes.writeUIntBE(value, index * size, size));
  return bytes;
};
/** A `name` table with an old Macintosh text and an English one for each name. */
function table(names: Record<number, string>): Buffer {
  const records: Buffer[] = [];
  const strings: Buffer[] = [];
  let at = 0;
  for (const [id, text] of Object.entries(names))
    for (const [platform, language, bytes] of [
      [1, 0, Buffer.from("old")],
      [3, 0x409, Buffer.from(text, "utf16le").swap16()],
      [3, 0x407, Buffer.from("deutsch", "utf16le").swap16()],
    ] as const) {
      records.push(numbers(2, platform, 1, language, Number(id), bytes.length, at));
      strings.push(bytes);
      at += bytes.length;
    }
  return Buffer.concat([
    numbers(2, 0, records.length, 6 + records.length * 12),
    ...records,
    ...strings,
  ]);
}
const tag = (text: string) => Buffer.from(text, "latin1");
const names = { 0: "© 2020 A", 1: "Font A", 13: "The license of A", 14: "https://a.test" };
const expected = {
  family: "Font A",
  copyright: "© 2020 A",
  license: "The license of A",
  licenseUrl: "https://a.test",
};
const name = table(names);
const trueType = (bytes: Buffer) =>
  Buffer.concat([
    tag("\0\x01\0\0"),
    numbers(2, 1, 0, 0, 0),
    tag("name"),
    numbers(4, 0, 28, bytes.length),
    bytes,
  ]);

it("reads the names of each kind of font", () => {
  expect(fontNames(trueType(name))).toEqual(expected);
  const packed = deflateSync(name);
  const woff = Buffer.concat([
    tag("wOFF"),
    Buffer.alloc(8),
    numbers(2, 1),
    Buffer.alloc(30),
    tag("name"),
    numbers(4, 64, packed.length, name.length, 0),
    packed,
  ]);
  expect(fontNames(woff)).toEqual(expected);
  const glyphs = Buffer.alloc(300, 7);
  const all = brotliCompressSync(Buffer.concat([glyphs, name]));
  const long = (value: number) => Buffer.from([128 | (value >> 7), value & 127]);
  const woff2 = Buffer.concat([
    tag("wOF2"),
    Buffer.alloc(8),
    numbers(2, 2, 0),
    numbers(4, 0, all.length),
    Buffer.alloc(24),
    // glyf changes its size, and name does not.
    Buffer.from([10]),
    long(999),
    long(300),
    Buffer.from([5]),
    long(name.length),
    all,
  ]);
  expect(fontNames(woff2)).toEqual(expected);
});

it("does not read what is not a font", () => {
  for (const text of ["", "@font-face{}", "wOF2", "wOFF" + "\xff".repeat(60)])
    expect(fontNames(tag(text))).toBeUndefined();
});

it("puts the licenses of the page's fonts into an app", () => {
  const folder = mkdtempSync(join(tmpdir(), "hylo-font-names-"));
  try {
    mkdirSync(join(folder, "dist/hylo-fonts"), { recursive: true });
    const put = (path: string, bytes: Buffer | string) => writeFileSync(join(folder, path), bytes);
    put("licenses.txt", "Hermes: MIT\n");
    const license = () => licensesOf(folder, join(folder, "dist"));
    put("dist/hylo-fonts/0001", "@font-face{}");
    expect(license()).toBe("Hermes: MIT\n");
    put("dist/hylo-fonts/0002", trueType(name));
    put("dist/b.ttf", trueType(table({ ...names, 1: "Font B" })));
    put("dist/c.ttf", trueType(table({ 1: "Font C" })));
    const small = trueType(table({ 0: "© D", 1: "Font D" })).toString("base64");
    put("dist/a.css", `@font-face{src:url(data:font/ttf;base64,${small})}`);
    const text = license();
    expect(text).toContain("Fonts in the page");
    expect(text).toMatch(/\nFont B, Font A\n=+\n\n© 2020 A\nThe license of A\nhttps:\/\/a\.test\n/);
    expect(text).toMatch(/\nFont C\n=+\n\nThe font names no copyright and no license\.\n/);
    expect(text).toMatch(/\nFont D\n=+\n\n© D\n/);
    expect(text).not.toContain("OPEN FONT LICENSE");
    put("dist/e.ttf", trueType(table({ 1: "Font E", 14: "https://scripts.sil.org/OFL" })));
    expect(license().match(/SIL OPEN FONT LICENSE/g)).toHaveLength(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
