// wasm-build.ts <wasm2c> <file.wasm> <output folder>: writes C for a WebAssembly module, and
// prints the module's name. wasm2c (wabt) writes the module's code. This adds <name>-hylo.c,
// which tells wasm.cpp about its imports and exports. Compile every <name>*.c of the folder.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

type Kind = "function" | "table" | "memory" | "global" | "tag";
export interface WasmImport {
  module: string;
  name: string;
  kind: Kind;
  /** Of a function or a tag: its number in `types`. Of a global: i, j, f or d. */
  type?: number | string;
  mutable?: boolean;
  limits?: [number, number | null];
}
export interface WasmExport extends Omit<WasmImport, "module"> {}
export interface WasmShape {
  /** Such as "ijf>d": the parameters and the results. */
  types: string[];
  imports: WasmImport[];
  exports: WasmExport[];
}

const letters: Record<number, string> = {
  0x7f: "i",
  0x7e: "j",
  0x7d: "f",
  0x7c: "d",
  0x7b: "o",
  0x70: "k",
  0x6f: "e",
  0x69: "x",
};

/** The types, imports and exports. Throws for bytes that are no module. */
export function readWasm(bytes: Uint8Array): WasmShape {
  let at = 8;
  const magic = [0, 97, 115, 109, 1, 0, 0, 0];
  if (magic.some((byte, i) => bytes[i] !== byte)) throw new Error("not a WebAssembly module");
  const number = () => {
    let result = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[at++]!;
      result += (byte & 127) * scale;
      if (byte < 128) return result;
    }
  };
  const text = () => {
    const length = number();
    return new TextDecoder().decode(bytes.subarray(at, (at += length)));
  };
  const type = () => {
    const letter = letters[bytes[at++]!];
    if (!letter) throw new Error("it uses a type that the build does not know");
    return letter;
  };
  const list = <T>(read: () => T): T[] => Array.from({ length: number() }, read);
  const limits = (): [number, number | null] => {
    const flags = number();
    if (flags & ~1) throw new Error("it uses a shared or a 64-bit memory");
    return [number(), flags & 1 ? number() : null];
  };
  const kinds: Kind[] = ["function", "table", "memory", "global", "tag"];
  const all: Record<Kind, Omit<WasmImport, "module" | "name">[]> = {
    function: [],
    table: [],
    memory: [],
    global: [],
    tag: [],
  };
  const describe = {
    function: () => ({ kind: "function" as const, type: number() }),
    table: () => (type(), { kind: "table" as const, limits: limits() }),
    memory: () => ({ kind: "memory" as const, limits: limits() }),
    global: () => ({ kind: "global" as const, type: type(), mutable: bytes[at++] === 1 }),
    tag: () => (at++, { kind: "tag" as const, type: number() }),
  };
  /** Moves past a constant expression. */
  const skip = () => {
    for (;;) {
      const op = bytes[at++]!;
      if (op === 0x0b) return;
      if (op === 0x43) at += 4;
      else if (op === 0x44) at += 8;
      else if (op === 0xd0) at++;
      else if (op === 0xfd) (number(), (at += 16));
      else if (op === 0x41 || op === 0x42 || op === 0x23 || op === 0xd2) number();
      else if (!(op >= 0x6a && op <= 0x7e)) throw new Error("it uses an unknown constant");
    }
  };
  const shape: WasmShape = { types: [], imports: [], exports: [] };
  while (at < bytes.length) {
    const section = bytes[at++]!;
    const size = number();
    const end = at + size;
    if (section === 1)
      shape.types = list(() => {
        if (bytes[at++] !== 0x60) throw new Error("it uses a type that is no function");
        return `${list(type).join("")}>${list(type).join("")}`;
      });
    else if (section === 2)
      shape.imports = list(() => {
        const [module, name] = [text(), text()];
        const item = describe[kinds[bytes[at++]!]!]();
        all[item.kind].push(item);
        return { module, name, ...item };
      });
    else if (section === 3) list(() => all.function.push({ kind: "function", type: number() }));
    else if (section === 4)
      list(() => {
        if (bytes[at] === 0x40) throw new Error("it uses a table with a first value");
        all.table.push(describe.table());
      });
    else if (section === 5) list(() => all.memory.push(describe.memory()));
    else if (section === 6) list(() => (all.global.push(describe.global()), skip()));
    else if (section === 13) list(() => all.tag.push(describe.tag()));
    else if (section === 7)
      shape.exports = list(() => {
        const name = text();
        const kind = kinds[bytes[at++]!]!;
        return { name, ...all[kind][number()]! };
      });
    at = end;
  }
  return shape;
}

/** What wasm.cpp looks a module up by: FNV-1a, 64 bits. */
export function wasmHash(bytes: Uint8Array): string {
  // Two halves of 32 bits. The prime is 2^40 + 0x1b3.
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (const byte of bytes) {
    low = (low ^ byte) >>> 0;
    const product = low * 0x1b3;
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 2 ** 32) + (low << 8)) >>> 0;
    low = product >>> 0;
  }
  return high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0");
}

const cText = (text: string) =>
  `"${[...new TextEncoder().encode(text)]
    .map((c) =>
      c < 32 || c > 126 || c === 34 || c === 92 || c === 63
        ? `\\${c.toString(8).padStart(3, "0")}`
        : String.fromCharCode(c),
    )
    .join("")}"`;
const cType: Record<string, string> = { i: "u32", j: "u64", f: "f32", d: "f64" };

/** A name as wasm2c writes it in a comment. */
const commentName = (name: string) =>
  `'${[...new TextEncoder().encode(name)]
    .map((c) =>
      c < 32 || c > 126 || c === 63 || c === 47
        ? `\\${c.toString(16).toUpperCase().padStart(2, "0")}`
        : String.fromCharCode(c),
    )
    .join("")}'`;

/** Writes the C files. `parts` is their number, to compile a large module faster. */
export function buildWasm(wasm2c: string, file: string, out: string, parts = 1): string {
  const bytes = new Uint8Array(readFileSync(file));
  const shape = readWasm(bytes);
  const hash = wasmHash(bytes);
  const name = `wasm_${hash}`;
  const signature = (type: unknown) => shape.types[type as number]!;
  const used = [...shape.imports, ...shape.exports];
  for (const item of used) {
    if (item.kind === "tag" && "module" in item) throw new Error("it imports an exception tag");
    if (item.kind === "global" && !cType[item.type as string])
      throw new Error("it shares a global that is a reference or a vector");
    if (item.kind === "function" && signature(item.type).length > 100)
      throw new Error("it shares a function with too many parameters");
    // A vector is allowed: JavaScript cannot call such a function, in a browser neither.
    if (item.kind === "function" && /[kex]/.test(signature(item.type)))
      throw new Error("it shares a function with references");
  }
  mkdirSync(out, { recursive: true });
  const source = join(out, `${name}.c`);
  const convert = (...more: string[]) =>
    spawnSync(
      wasm2c,
      [
        file,
        ...["--enable-exceptions", "--enable-extended-const", ...more],
        ...["-n", name, `--num-outputs=${parts}`, "-o", source],
      ],
      { encoding: "utf8" },
    );
  let run = convert();
  // With tail calls every function has two forms, so only a module that has some gets them.
  if (run.status !== 0) run = convert("--enable-tail-call");
  if (run.status !== 0) throw new Error(run.stderr || `wasm2c: ${run.error ?? run.status}`);

  // wasm2c has its own way to make a C name of any name. Its header has both, sorted.
  const header = join(out, `${name}.h`);
  let code = readFileSync(header, "utf8");
  const declared = <T extends WasmExport>(
    kind: string,
    items: T[],
    names: (item: T) => string[],
  ) => {
    const found = new Map(
      [...code.matchAll(new RegExp(`/\\* ${kind}: (.*) \\*/\\n(.*?)\\(\\*?(.*)`, "g"))].map(
        (match) => {
          const [, comment, start, rest] = match as unknown as [string, string, string, string];
          const [, result, symbol] = /^(.*?)(\w+)$/.exec(start)!;
          const owner = /^(struct \w+)\*/.exec(rest)?.[1];
          return [comment, { result: result!.trim(), symbol: symbol!, owner }] as const;
        },
      ),
    );
    // A memory, a table and a global that it imports: "type *symbol;" in the instance, and
    // "extern type* symbol(struct owner*);" before it.
    for (const [, comment, result, symbol] of code.matchAll(
      new RegExp(`/\\* ${kind}: (.*) \\*/\\n *(\\w+ \\*)(\\w+);`, "g"),
    ) as Iterable<unknown> as Iterable<[string, string, string, string]>)
      found.set(comment, {
        result,
        symbol,
        owner: new RegExp(`${symbol}\\((struct \\w+)\\*`).exec(code)?.[1],
      });
    return items.map((item) => {
      const one = found.get(names(item).map(commentName).join(" "));
      if (!one) throw new Error(`wasm2c has no ${kind} ${names(item).join(" ")}`);
      return one;
    });
  };
  const imports = declared("import", shape.imports, (item) => [item.module, item.name]);
  const exports = declared("export", shape.exports, (item) => [item.name]);
  const instance = /typedef struct (\w+) \{/.exec(code)![1]!;
  const count = /_instantiate\((.*)\);/.exec(code)![1]!.split(",").length - 1;
  // The limit of the stack, see module.h.
  code = code.replace(`typedef struct ${instance} {`, (all) => `${all}\n  char *hylo_stack;`);
  // Two modules can import the same names, and their functions here differ.
  const own = imports.map(({ symbol }) => `#define ${symbol} ${name}_${symbol}\n`).join("");
  code = code.replace('#include "wasm-rt.h"', (all) => `${own}${all}`);
  writeFileSync(header, code);
  // With several files, their common part is in a header.
  const common = parts === 1 ? source : join(out, `${name}-impl.h`);
  const text = readFileSync(common, "utf8");
  const start = text.indexOf("#define FUNC_PROLOGUE");
  const end = text.indexOf("\n", text.indexOf("#define FUNC_EPILOGUE", start));
  if (start < 0 || end < start) throw new Error("wasm2c has another FUNC_PROLOGUE");
  const prologue = "#define FUNC_PROLOGUE HYLO_CHECK_STACK\n#define FUNC_EPILOGUE";
  writeFileSync(
    common,
    `${text.slice(0, start)}${prologue}${text.slice(end)}`.replace(
      "#define FUNC_PROLOGUE",
      '#include "module.h"\n#define FUNC_PROLOGUE',
    ),
  );

  const simple = (type: string) => !/[^ijfd>]/.test(type) && type.length <= 100;
  const lines = [`// Made by wasm-build.ts.`, `#include "${name}.h"`, `#include "module.h"`, ""];
  const struct = (results: string) => `struct wasm_multi_${results}`;
  const result = (results: string) =>
    results.length === 0 ? "void" : results.length === 1 ? cType[results]! : struct(results);
  const types = [...new Set(shape.types.filter(simple))];
  /** The parameters of a C function, and the C code that puts them in `a`. */
  const parameters = (type: string) => [...type.split(">")[0]!];
  const passes = (type: string) => {
    const from = parameters(type);
    return {
      list: from.map((p, i) => `, ${cType[p]} p${i}`).join(""),
      names: from.map((_, i) => `, p${i}`).join(""),
      types: from.map((p) => `, ${cType[p]}`).join(""),
    };
  };
  types.forEach((type, number) => {
    const from = parameters(type);
    const to = type.split(">")[1]!;
    const { list, types: only } = passes(type);
    const call = `((${result(to)} (*)(void *${only}))f)(self${from.map((p, i) => `, a[${i}].${p}`).join("")})`;
    lines.push(
      `static void call${number}(wasm_rt_function_ptr_t f, void *self, const HyloValue *a, HyloValue *r) {`,
      to.length === 0
        ? `  ${call};`
        : to.length === 1
          ? `  r[0].${to} = ${call};`
          : `  ${struct(to)} all = ${call};\n${[...to].map((r, i) => `  r[${i}].${r} = all.${r}${i};`).join("\n")}`,
      "}",
      `static ${result(to)} script${number}(void *slot${list}) {`,
      `  HyloValue a[${from.length || 1}], r[${to.length || 1}];`,
      ...from.map((p, i) => `  a[${i}].${p} = p${i};`),
      "  hylo_wasm_script(slot, a, r);",
      to.length === 0
        ? ""
        : to.length === 1
          ? `  return r[0].${to};`
          : `  return (${struct(to)}){${[...to].map((r, i) => `r[${i}].${r}`).join(", ")}};`,
      "}",
    );
  });
  const table = types.map(
    (type, i) =>
      `  {${cText(type)}, ${type.indexOf(">")}, ${type.length - type.indexOf(">") - 1}, call${i}, (wasm_rt_function_ptr_t)script${i}, 0},`,
  );
  imports.forEach(({ result: returns, symbol, owner }, i) => {
    const item = shape.imports[i]!;
    if (item.kind !== "function") {
      lines.push(`${returns} ${symbol}(${owner} *self) { return hylo_wasm_address(self, ${i}); }`);
      return;
    }
    const type = signature(item.type);
    const { list, names } = passes(type);
    const call = `script${types.indexOf(type)}(hylo_wasm_slot(self, ${i})${names})`;
    lines.push(
      `${returns} ${symbol}(${owner} *self${list}) { ${type.endsWith(">") ? "" : "return "}${call}; }`,
    );
  });
  const typeName: Record<string, string> = {
    i: "WASM_RT_I32",
    j: "WASM_RT_I64",
    f: "WASM_RT_F32",
    d: "WASM_RT_F64",
  };
  const about = JSON.stringify({
    imports: shape.imports.map((i) => ({
      ...i,
      type: i.kind === "function" ? signature(i.type) : i.type,
    })),
    exports: shape.exports.map((e) => ({
      ...e,
      type: e.kind === "function" ? signature(e.type) : e.type,
    })),
  });
  const kind = { function: "f", memory: "m", table: "t", global: "g", tag: "e" };
  lines.push(
    `static HyloSignature signatures[] = {`,
    ...table,
    "  {0}};",
    `static const int import_signatures[] = {${[...shape.imports.map((i) => (i.kind === "function" ? types.indexOf(signature(i.type)) : -1)), -1].join(", ")}};`,
    "static const HyloExport exports[] = {",
    ...shape.exports.map(
      (e, i) =>
        `  {'${kind[e.kind]}', ${e.kind === "function" ? types.indexOf(signature(e.type)) : -1}, (wasm_rt_function_ptr_t)${exports[i]!.symbol}},`,
    ),
    "  {0}};",
    "static void prepare(void) {",
    ...types.map((type, i) => {
      const [from, to] = type.split(">") as [string, string];
      const each = [...from, ...to].map((t) => `, ${typeName[t]}`).join("");
      return `  signatures[${i}].id = wasm2c_${instance.slice(4)}_get_func_type(${from.length}, ${to.length}${each});`;
    }),
    "}",
    `static void instantiate(void *instance, void *imports) { wasm2c_${instance.slice(4)}_instantiate(instance${", imports".repeat(count)}); }`,
    `static void end(void *instance) { wasm2c_${instance.slice(4)}_free(instance); }`,
    // A C string can be long, but not every compiler takes one literal of 64 KB or more.
    `static const char about[] =`,
    ...(about.match(/.{1,1000}/gsu) ?? []).map((part) => `  ${cText(part)}`),
    "  ;",
    `static HyloWasmModule module = {${cText(hash)}, ${bytes.length}, about, sizeof(${instance}),`,
    `  signatures, ${types.length}, import_signatures, ${shape.imports.length}, exports, prepare, instantiate, end, 0};`,
    `__attribute__((constructor)) static void add(void) { hylo_wasm_add(&module); }`,
    "",
  );
  writeFileSync(join(out, `${name}-hylo.c`), lines.join("\n"));
  return name;
}

if (import.meta.main) {
  const [wasm2c, file, out, parts] = process.argv.slice(2);
  if (!wasm2c || !file || !out)
    throw new Error("wasm-build.ts <wasm2c> <file.wasm> <folder> [parts]");
  console.log(buildWasm(wasm2c, file, out, Number(parts ?? 1)));
}
