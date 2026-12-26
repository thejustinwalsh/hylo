import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { copy } from "../../host/runtime/hermes/copy.ts";
import { findWasm, useStubs } from "../../host/runtime/hermes/wasm-find.ts";
import { readStub, stubOf } from "../../host/runtime/hermes/wasm-stub.ts";
import { copyEdits } from "../src/byte-copies.ts";
import { lowerForHermes } from "../src/hermes-syntax.ts";

const loops = (code: string) => copyEdits(code).map(({ text }) => text);

it("finds loops that only copy an array", () => {
  // draco_wasm_wrapper.js
  const draco = "function f(b,c,d){d>>>=0;for(var g=0;g<b.length;g++)c[d+g]=b[g]}";
  expect(lowerForHermes(draco, null)!.code).toBe(
    "function f(b,c,d){d>>>=0;for(var g=hyloCopy(c,d,b);g<b.length;g++)c[d+g]=b[g]}",
  );
  expect(loops("for (let i = 0; i < a.length; ++i) { M.HEAPU8[i + p] = a[i]; }")).toEqual([
    "hyloCopy(M.HEAPU8,p,a)",
  ]);
  expect(loops("for(i=0;i<o.data.length;i++)c[i]=o.data[i]")).toEqual(["hyloCopy(c,0,o.data)"]);
});

it("leaves every other loop, and text", () => {
  for (const code of [
    "for(var g=0;g<b.length;g++)c[d+g]=b[g]*2",
    "for(var g=0;g<b.length;g++)c[d+g]=b[g+1]",
    "for(var g=0;g<b.length;g++)c[d+g]=a[g]",
    "for(var g=0;g<b.length;g++)c[d+g]+=b[g]",
    "for(var g=0;g<b.length;g+=2)c[d+g]=b[g]",
    "for(var g=0;g<b.length;g++)c[d++]=b[g]",
    "for(var g=0;g<b.length;g++)c[next()+g]=b[g]",
    "for(var g=0;g<b.length;g++)c[g+g]=b[g]",
    "for(var g=0;g<b.length;g++){c[g]=b[g];n++}",
    "for(var g=0,h=1;g<b.length;g++)c[g]=b[g]",
    "for(var g=0;g<b.length;g++)get().x[g]=b[g]",
    "s='for(var g=0;g<b.length;g++)c[d+g]=b[g]'",
    "/* for(var g=0;g<b.length;g++)c[d+g]=b[g] */",
  ])
    expect([code, loops(code)]).toEqual([code, []]);
});

it("does the same as the loop for all kinds of arrays, places and overlaps", () => {
  const kinds = [
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
  ];
  type Items = Uint8Array;
  const bytes = Uint8Array.from({ length: 128 }, (_, i) => (i * 73 + 41) & 255);
  // The first half has no NaN in a Float32Array or a Float64Array, whose bits can change.
  const make = (kind: (typeof kinds)[number], buffer: ArrayBuffer, at: number, length: number) =>
    new kind(buffer, at, length) as unknown as Items;
  let copied = 0;
  for (const To of kinds)
    for (const From of kinds)
      for (const at of [0, 1, 3, 4, 7, -1, 0.5, NaN, "1", undefined])
        for (const shared of [false, true])
          for (const start of [0, 8]) {
            const run = (first: (c: Items, d: never, b: Items) => number) => {
              const buffer = bytes.slice().buffer;
              const other = shared ? buffer : bytes.slice().reverse().buffer;
              const [c, b] = [make(To, buffer, 0, 6), make(From, other, start, 3)];
              const d = at as never;
              let g = first(c, d, b);
              for (; g < b.length; g++) c[d + g] = b[g]!;
              return [g, [...new Uint8Array(buffer)]];
            };
            const fast = run((c, d, b) => {
              const count = copy(c, d, b);
              copied += count;
              return count;
            });
            expect([To.name, From.name, at, shared, start, fast]).toEqual([
              To.name,
              From.name,
              at,
              shared,
              start,
              run(() => 0),
            ]);
          }
  expect(copied).toBeGreaterThan(300);
  // What is not a typed array is the loop's.
  for (const from of [[1, 2], "ab", { length: 1 }, new DataView(new ArrayBuffer(4)), null])
    expect(copy(new Uint8Array(4), 0, from)).toBe(0);
  expect(copy([], 0, new Uint8Array(4))).toBe(0);
  expect(copy(new Uint8Array(4), 0, new Proxy(new Uint8Array(2), {}))).toBe(0);
});

it("puts a stub in the place of a linked module, and keeps the length of scripts", () => {
  const folder = mkdtempSync(join(tmpdir(), "hylo-wasm-"));
  try {
    // An empty module with a custom section, so that its base64 ends in "=".
    const module = (size: number) =>
      // The size takes two bytes, seven bits in each.
      new Uint8Array(
        [0, 97, 115, 109, 1, 0, 0, 0, 0, (size & 127) | 128, size >> 7, 1, 65].concat(
          Array(size - 2).fill(7),
        ),
      );
    const [one, two, small] = [module(5001), module(5003), module(200)];
    const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    const script = [
      `load("${text(one)}");`,
      `load('data:application/wasm;base64,${text(two)}', 1);`,
      `const é = "\\n${text(one)}";`,
    ].join("\n");
    mkdirSync(join(folder, "assets"));
    writeFileSync(join(folder, "assets/a.js"), script);
    writeFileSync(join(folder, "assets/a.wasm"), one);
    writeFileSync(join(folder, "assets/other.wasm"), "not a module");
    writeFileSync(join(folder, "assets/small.wasm"), small);
    const found = findWasm([folder]);
    expect(found.size).toBe(3);
    useStubs([folder], found);
    const [stubOne, stubTwo] = [...found].map(([hash, { bytes }]) => stubOf(hash, bytes.length));
    const changed = readFileSync(join(folder, "assets/a.js"), "utf8");
    expect(changed.length).toBe(script.length);
    expect(
      changed
        .replace(/ +;/g, ";")
        .replace(/ +([,)])/g, "$1")
        .split("\n"),
    ).toEqual([
      `load("${text(stubOne!)}");`,
      `load('data:application/wasm;base64,${text(stubTwo!)}', 1);`,
      // It is a part of a longer text.
      `const é = "\\n${text(one)}";`,
    ]);
    const stub = new Uint8Array(readFileSync(join(folder, "assets/a.wasm")));
    expect(stub).toHaveLength(36);
    expect(WebAssembly.validate(stub)).toBe(true);
    expect(found.get(readStub(stub)!.hash)!.bytes).toHaveLength(readStub(stub)!.length);
    expect(readFileSync(join(folder, "assets/other.wasm"), "utf8")).toBe("not a module");
    expect(new Uint8Array(readFileSync(join(folder, "assets/small.wasm")))).toEqual(small);
    expect(readStub(one)).toBeUndefined();
  } finally {
    rmSync(folder, { recursive: true });
  }
});
