// Compiles the fragment modules of a recorded run with the Hylo compiler and
// compares each with the library naga made, pixel for pixel, on this Mac's GPU.
//
// Usage: bun native/shader/wgsl/verify.ts <capture folder> [--out shaders folder] [--timing N] [--json]
//
// --out writes the libraries that pass, and hylo.json, into a shaders folder.
// The app then compiles them in place of naga's (see shaders.m).
//
// A module passes when every input set gives the same bits in every colour
// target. Only a module that passes may replace naga's library.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compileCapture, type StageLibrary } from "./capture.ts";
import { parse, type Module, type Type } from "./parse.ts";
import { readFileSync } from "node:fs";

export interface Verdict {
  readonly module: number;
  readonly key: string;
  readonly pipelines: readonly string[];
  /** The name of the fragment function in naga's library. */
  readonly entry: string;
  /** The Hylo source, when the compiler did not refuse the module. */
  readonly hylo?: string;
  readonly refused?: string;
  /** Set when Metal refused a library or the two have different buffers. */
  readonly error?: string;
  readonly sets?: number;
  readonly identicalSets?: number;
  readonly differingValues?: number;
  readonly worstDifference?: number | string;
  /** Share of the compared values that are finite numbers. */
  readonly finiteShare?: number;
  /** Colour targets whose pixels were not all the same, summed over the sets. */
  readonly variedTargets?: number;
  /** Front-end compile time of naga's source and of Hylo's, in ms. */
  readonly compileMs?: readonly [number, number];
  readonly gpuMs?: readonly [number, number];
  readonly gpuMsRange?: readonly [number, number, number, number];
  readonly nagaBytes: number;
  readonly hyloBytes?: number;
  readonly passed: boolean;
}

const here = dirname(new URL(import.meta.url).pathname);

/** Build the comparison tool, once, into the ignored build folder. */
function tool(): string {
  const source = join(here, "metal-diff.m");
  const binary = join(here, "..", "build", "metal-diff");
  if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(dirname(binary), { recursive: true });
    execFileSync("clang", [
      "-fobjc-arc",
      "-O1",
      "-Wall",
      "-Werror",
      source,
      "-framework",
      "Metal",
      "-framework",
      "Foundation",
      "-o",
      binary,
    ]);
  }
  return binary;
}

const widths: Readonly<Record<string, number>> = { f32: 1, i32: 1, u32: 1 };
function shape(type: Type): { metal: string; size: number; whole: boolean } {
  const short = /^vec([234])([fiu])$/.exec(type.name);
  const inner =
    typeof type.args[0] === "object"
      ? type.args[0].name
      : short
        ? { f: "f32", i: "i32", u: "u32" }[short[2]!]!
        : type.name;
  const size = type.name.startsWith("vec") ? Number(type.name[3]) : (widths[type.name] ?? NaN);
  const base = { f32: "float", i32: "int", u32: "uint" }[inner];
  if (!base || Number.isNaN(size)) throw new Error(`varying of type ${type.name}`);
  return { metal: size === 1 ? base : `metal::${base}${size}`, size, whole: inner !== "f32" };
}

/** A vertex function that covers the target and feeds the fragment function's varyings. */
function vertexFor(
  module: Module,
  entryPoint?: string,
): { source: string; floats: number; targets: number } {
  const entry = module.functions.find(
    (fn) =>
      fn.attributes.some((attribute) => attribute.name === "fragment") &&
      (entryPoint === undefined || fn.name === entryPoint),
  )!;
  const members: string[] = [];
  const lines: string[] = [];
  let floats = 0;
  for (const parameter of entry.parameters) {
    const at = parameter.attributes.find((attribute) => attribute.name === "location")?.args[0];
    if (at === undefined) continue;
    const { metal, size, whole } = shape(parameter.type);
    members.push(`    ${metal} v${at} [[user(loc${at})${whole ? ", flat" : ""}]];`);
    const parts: string[] = [];
    for (let i = 0; i < size; i++, floats++) {
      const value = `(values[${floats * 3}] + values[${floats * 3 + 1}] * p.x + values[${floats * 3 + 2}] * p.y)`;
      parts.push(whole ? `metal::abs(values[${floats * 3}]) * 4.0` : value);
    }
    lines.push(`    out.v${at} = ${metal}(${parts.join(", ")});`);
  }
  const result = entry.result!;
  const struct = module.structs.find((item) => item.name === result.name);
  const targets = struct
    ? struct.members.filter((member) =>
        member.attributes.some((attribute) => attribute.name === "location"),
      ).length
    : 1;
  const source = `#include <metal_stdlib>
struct hylo_V {
    metal::float4 position [[position]];
${members.join("\n")}
};
vertex hylo_V hylo_vertex(uint id [[vertex_id]], const device float* values [[buffer(0)]]) {
    metal::float2 p = metal::float2(float((id << 1) & 2), float(id & 2));
    hylo_V out;
    out.position = metal::float4(p * 2.0 - 1.0, 0.5, 1.0);
${lines.join("\n")}
    return out;
}
`;
  return { source, floats, targets };
}

const entryOf = (library: StageLibrary) => /^fragment \w+ (\w+)\(/m.exec(library.naga)?.[1] ?? "";

/**
 * Write the libraries that passed into a shaders folder, for shaders.m to use
 * in place of naga's: hylo/<key>.metal and hylo.json.
 */
export function writeReplacements(verdicts: readonly Verdict[], directory: string): number {
  const passed = verdicts.filter((verdict) => verdict.passed && verdict.hylo && verdict.entry);
  rmSync(join(directory, "hylo"), { recursive: true, force: true });
  mkdirSync(join(directory, "hylo"), { recursive: true });
  const libraries = passed.map((verdict) => {
    const file = `hylo/${verdict.key}.metal`;
    writeFileSync(join(directory, file), verdict.hylo!);
    return {
      key: verdict.key,
      entry: verdict.entry,
      file,
      sha256: createHash("sha256").update(verdict.hylo!).digest("hex"),
    };
  });
  writeFileSync(join(directory, "hylo.json"), JSON.stringify({ version: 1, libraries }, null, 2));
  return libraries.length;
}

export function verifyCapture(capture: string, timingRounds = 0): Verdict[] {
  const verdicts = compare(capture, compileCapture(capture), timingRounds);
  // Two materials can read alike, and a library is then paired with the wrong
  // module first. Try the next most alike module for a library that differs.
  const rejected = new Map<string, Set<number>>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const differing = verdicts.filter((verdict) => !verdict.passed && verdict.hylo);
    if (!differing.length) break;
    for (const verdict of differing)
      rejected.set(verdict.key, (rejected.get(verdict.key) ?? new Set()).add(verdict.module));
    const keys = new Set(differing.map((verdict) => verdict.key));
    const next = compileCapture(capture, rejected).filter((library) => keys.has(library.key));
    if (!next.length) break;
    for (const verdict of compare(capture, next, timingRounds)) {
      rejected.get(verdict.key)!.add(verdict.module);
      if (verdict.passed) verdicts[verdicts.findIndex((old) => old.key === verdict.key)] = verdict;
    }
  }
  return verdicts;
}

function compare(
  capture: string,
  libraries: readonly StageLibrary[],
  timingRounds: number,
): Verdict[] {
  const work = mkdtempSync(join(tmpdir(), "hylo-metal-diff-"));
  try {
    const jobs: object[] = [];
    const ready = new Map<string, StageLibrary>();
    for (const library of libraries) {
      if (!library.hylo) continue;
      const module = parse(readFileSync(join(capture, "wgsl", `${library.module}.wgsl`), "utf8"));
      const { source, floats, targets } = vertexFor(module, library.entryPoint);
      const files = {
        naga: join(work, `${library.key}.naga.metal`),
        hylo: join(work, `${library.key}.hylo.metal`),
        vertex: join(work, `${library.key}.vertex.metal`),
      };
      writeFileSync(files.naga, library.naga);
      writeFileSync(files.hylo, library.hylo);
      writeFileSync(files.vertex, source);
      const entry = entryOf(library);
      // The size of the random buffer values of each input set. A negative size
      // gives values from zero up, as colours and strengths are.
      jobs.push({
        name: library.key,
        ...files,
        options: library.options,
        entry,
        targets,
        varyingFloats: floats,
        ranges: [1, -1, -1, 0.5, -2, 2, 8, -1, -4, 1, -1, -0.5],
        seed: library.module + 1,
        timingRounds,
      });
      ready.set(library.key, library);
    }
    const file = join(work, "jobs.json");
    writeFileSync(file, JSON.stringify(jobs));
    const output = jobs.length
      ? execFileSync(tool(), [file], { encoding: "utf8", maxBuffer: 1 << 26, timeout: 600_000 })
      : "";
    const results = new Map<string, Record<string, unknown>>();
    for (const line of output.split("\n"))
      if (line) results.set((JSON.parse(line) as { name: string }).name, JSON.parse(line));
    return libraries.map((library): Verdict => {
      const result = results.get(library.key) as Partial<Verdict> | undefined;
      const { name: _name, ...measured } = (result ?? {}) as Record<string, unknown>;
      const passed =
        !!result && !result.error && result.sets === result.identicalSets && (result.sets ?? 0) > 0;
      return {
        module: library.module,
        key: library.key,
        pipelines: library.pipelines,
        entry: entryOf(library),
        ...(library.hylo !== undefined && { hylo: library.hylo, hyloBytes: library.hylo.length }),
        ...(library.refused !== undefined && { refused: library.refused }),
        ...(library.hylo !== undefined && !result && { error: "the comparison did not run" }),
        ...(measured as Partial<Verdict>),
        nagaBytes: library.naga.length,
        passed,
      };
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const verdicts = verifyCapture(args[0]!, Number(flag("--timing") ?? 0));
  if (args.includes("--json"))
    console.log(
      JSON.stringify(
        verdicts.map(({ hylo: _hylo, ...rest }) => rest),
        null,
        1,
      ),
    );
  else
    for (const verdict of verdicts) {
      const state = verdict.passed
        ? `same pixels in ${verdict.sets} input sets, ${Math.round((verdict.finiteShare ?? 0) * 100)}% finite`
        : (verdict.refused ??
          verdict.error ??
          `differs in ${(verdict.sets ?? 0) - (verdict.identicalSets ?? 0)} of ${verdict.sets} sets, ${verdict.differingValues} values, worst ${verdict.worstDifference}`);
      console.log(`module ${verdict.module}: ${verdict.passed ? "PASS" : "keep naga"}: ${state}`);
    }
  const passed = verdicts.filter((verdict) => verdict.passed);
  console.error(`${passed.length} of ${verdicts.length} fragment libraries pass`);
  const out = flag("--out");
  if (out) console.error(`wrote ${writeReplacements(verdicts, out)} libraries to ${out}`);
}
