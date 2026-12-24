// Runs real packages as published and as optimized, and compares what they do.
//
//   bun run test:dependencies [--only name] [--fixpoint] [--list]
//
// Each target is a package from node_modules and a workload that calls into
// it. The workload runs on the package as published. Every file it loaded is
// then run through the default passes, and the workload runs again on the
// result. Both runs must give the same values, step by step.
//
// A comparison of code that never ran shows nothing. So the second run is
// measured with V8's coverage, and each rewrite is traced through the source
// map to the code it produced. The report says how many rewrites ran.
import { Session } from "node:inspector/promises";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { eachMapping, TraceMap } from "@jridgewell/trace-mapping";
import {
  defaultOptimizationPasses,
  transform,
  type DecisionRecord,
} from "../packages/core/src/index.ts";
import { createStradaOracle } from "../packages/oracle-strada/src/index.ts";
import { targets, type Step } from "./optimizer-dependencies/workloads.ts";

const root = resolve(import.meta.dirname, "..");
const out = join(root, ".reports/dependencies");
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : undefined;
const withFixpoint = args.includes("--fixpoint");

if (args.includes("--list")) {
  for (const target of targets) console.log(target.name);
  process.exit(0);
}

/** Where a package lives. Bun keeps all but the direct dependencies under `.bun`. */
function locate(name: string): string {
  const direct = join(root, "node_modules", name);
  if (existsSync(direct)) return realpathSync(direct);
  const store = join(root, "node_modules/.bun");
  const prefix = `${name.replace("/", "+")}@`;
  const found = readdirSync(store)
    .filter((entry) => entry.startsWith(prefix))
    .sort();
  const last = found.at(-1);
  if (!last) throw new Error(`${name} is not installed`);
  return realpathSync(join(store, last, "node_modules", name));
}

/** A value as text, so two runs can be compared exactly. */
function show(value: unknown, depth = 0, seen = new Set<object>()): string {
  switch (typeof value) {
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "string":
      return JSON.stringify(value);
    case "bigint":
      return `${value}n`;
    case "undefined":
    case "boolean":
      return String(value);
    case "symbol":
      return value.toString();
    case "function":
      return `[function ${value.name}]`;
  }
  if (value === null) return "null";
  const object = value as object;
  if (seen.has(object)) return "[cycle]";
  if (depth > 8) return "[deep]";
  seen.add(object);
  try {
    const inner = (item: unknown) => show(item, depth + 1, seen);
    if (ArrayBuffer.isView(object)) {
      if (object instanceof DataView) return `DataView(${object.byteLength})`;
      const items = Array.from(object as unknown as ArrayLike<number>, (item) => show(item));
      return `${object.constructor.name}(${items.join(",")})`;
    }
    if (Array.isArray(object)) {
      const items: string[] = [];
      for (let index = 0; index < object.length; index++) {
        items.push(index in object ? inner(object[index]) : "<hole>");
      }
      return `[${items.join(",")}]`;
    }
    if (object instanceof Map) {
      return `Map{${[...object].map(([key, item]) => `${inner(key)}=>${inner(item)}`).join(",")}}`;
    }
    if (object instanceof Set) return `Set{${[...object].map(inner).join(",")}}`;
    if (object instanceof Date) return `Date(${object.getTime()})`;
    if (object instanceof RegExp) return String(object);
    if (object instanceof Error) return `${object.name}: ${object.message}`;
    const name = (Object.getPrototypeOf(object) as object | null)?.constructor?.name ?? "null";
    const fields = Object.keys(object).map(
      (key) => `${JSON.stringify(key)}:${inner((object as Record<string, unknown>)[key])}`,
    );
    return `${name === "Object" ? "" : name}{${fields.join(",")}}`;
  } finally {
    seen.delete(object);
  }
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Target = (typeof targets)[number];
type Result = { steps: [name: string, value: string][]; threw: number };

/** Load the package from `directory` and run the target's workload on it. */
async function runWorkload(target: Target, directory: string): Promise<Result> {
  const entry = join(directory, "node_modules", target.package, target.entry);
  const steps: Result["steps"] = [];
  let threw = 0;
  const step: Step = async (name, body) => {
    try {
      steps.push([name, show(await body())]);
    } catch (error) {
      threw++;
      steps.push([
        name,
        `threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
      ]);
    }
  };
  // Some packages draw random numbers, for ids and for shuffles.
  const realRandom = Math.random;
  Math.random = seeded(0x5afe);
  // What a package logs is part of what it does. Keep it out of the report and compare it.
  const real = { log: console.log, warn: console.warn, error: console.error };
  const logged: string[] = [];
  const keep =
    (level: string) =>
    (...items: unknown[]) =>
      void logged.push(
        `${level}: ${items.map((item) => (typeof item === "string" ? item : show(item, 6))).join(" ")}`,
      );
  if (!args.includes("--loud"))
    Object.assign(console, { log: keep("log"), warn: keep("warn"), error: keep("error") });
  try {
    const loaded = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
    await target.workload(loaded, step, seeded(0xdecade));
  } finally {
    Math.random = realRandom;
    Object.assign(console, real);
  }
  steps.push(["what the package logged", show(logged)]);
  return { steps, threw };
}

interface CoverageRange {
  startOffset: number;
  endOffset: number;
  count: number;
}
interface ScriptCoverage {
  url: string;
  functions: { ranges: CoverageRange[] }[];
}

const session = new Session();
session.connect();
await session.post("Profiler.enable");
await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });

/** The coverage of every file under `directory` since the last call. */
async function coverageUnder(directory: string): Promise<Map<string, CoverageRange[]>> {
  const taken = (await session.post("Profiler.takePreciseCoverage")) as {
    result: ScriptCoverage[];
  };
  const prefix = pathToFileURL(directory).href;
  const files = new Map<string, CoverageRange[]>();
  for (const script of taken.result) {
    if (!script.url.startsWith(prefix)) continue;
    const path = decodeURIComponent(new URL(script.url).pathname);
    const ranges = files.get(path) ?? [];
    for (const fn of script.functions) ranges.push(...fn.ranges);
    files.set(path, ranges);
  }
  return files;
}

/** How often the code at `offset` ran: the count of the smallest range around it. */
function countAt(ranges: readonly CoverageRange[], offset: number): number {
  let best: CoverageRange | undefined;
  for (const range of ranges) {
    if (offset < range.startOffset || offset >= range.endOffset) continue;
    if (!best || range.endOffset - range.startOffset < best.endOffset - best.startOffset) {
      best = range;
    }
  }
  return best?.count ?? 0;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

interface Rewritten {
  code: string;
  map: string | undefined;
  source: string;
  decisions: readonly DecisionRecord[];
}
const cache = new Map<string, Rewritten>();

/** Optimize one file. A file shared by two targets is only optimized once. */
function optimize(path: string, strategy: "single" | "fixpoint"): Rewritten {
  const source = readFileSync(path, "utf8");
  const key = `${strategy}\0${realpathSync(path)}`;
  let known = cache.get(key);
  if (!known) {
    const result = transform(
      { code: source, fileName: path },
      { createOracle: createStradaOracle, passes: defaultOptimizationPasses, strategy },
    );
    known = { code: result.code, map: result.map, source, decisions: result.decisions };
    cache.set(key, known);
  }
  return known;
}

/**
 * The offsets in the output that came from the source between `pos` and `end`.
 * A folded constant has no mapping of its own. Then the nearest mapped code
 * before it stands in: it sits in the same expression or statement.
 */
function outputOffsets(file: Rewritten, pos: number, end: number): number[] {
  if (!file.map) return [];
  const sourceLines = lineStarts(file.source);
  const outputLines = lineStarts(file.code);
  const found: number[] = [];
  let before = -1;
  let beforeOutput = -1;
  eachMapping(new TraceMap(file.map), (mapping) => {
    if (mapping.originalLine === null) return;
    const original = (sourceLines[mapping.originalLine - 1] ?? 0) + mapping.originalColumn;
    const output = (outputLines[mapping.generatedLine - 1] ?? 0) + mapping.generatedColumn;
    if (original < pos) {
      if (original > before) {
        before = original;
        beforeOutput = output;
      }
      return;
    }
    if (original < end && found.length < 12) found.push(output);
  });
  if (found.length === 0 && beforeOutput >= 0 && pos - before < 200) found.push(beforeOutput);
  return found;
}

function firstDifference(expected: Result, actual: Result): string {
  for (let index = 0; index < expected.steps.length; index++) {
    const [name, value] = expected.steps[index]!;
    const other = actual.steps[index]?.[1];
    if (other === value) continue;
    let at = 0;
    while (other !== undefined && at < value.length && value[at] === other[at]) at++;
    const from = Math.max(0, at - 60);
    return (
      `step "${name}" differs at character ${at}\n` +
      `  as published: …${value.slice(from, at + 100)}\n` +
      `  optimized:    …${(other ?? "<missing>").slice(from, at + 100)}`
    );
  }
  return "the runs have a different number of steps";
}

interface Row {
  target: string;
  files: number;
  steps: number;
  threw: number;
  applied: Record<string, number>;
  ran: Record<string, number>;
  unmapped: number;
  same: boolean;
  fixpointSame?: boolean;
  seconds: number;
}

rmSync(out, { recursive: true, force: true });
const rows: Row[] = [];
let failed = false;

for (const target of targets) {
  if (only && target.name !== only) continue;
  const start = performance.now();
  const home = locate(target.package);
  const keep = target.keep;
  const copy = (variant: string) => {
    const directory = join(out, target.name, variant);
    const destination = join(directory, "node_modules", target.package);
    mkdirSync(destination, { recursive: true });
    cpSync(home, destination, {
      recursive: true,
      dereference: true,
      filter: (path) => {
        const inside = relative(home, path);
        if (inside.split("/").includes("node_modules")) return false;
        return inside === "" || !keep || keep(inside);
      },
    });
    return directory;
  };

  // 1. As published. The coverage of this run says which files to optimize.
  const original = copy("original");
  const expected = await runWorkload(target, original);
  const loaded = [...(await coverageUnder(original)).keys()].filter((path) =>
    /\.[cm]?js$/.test(path),
  );
  if (loaded.length === 0) throw new Error(`${target.name}: the workload loaded no file`);

  // 2. Optimized, and optimized to a fixed point.
  const row: Row = {
    target: target.name,
    files: loaded.length,
    steps: expected.steps.length,
    threw: expected.threw,
    applied: {},
    ran: {},
    unmapped: 0,
    same: true,
    seconds: 0,
  };
  for (const strategy of withFixpoint ? (["single", "fixpoint"] as const) : (["single"] as const)) {
    const directory = copy(strategy === "single" ? "optimized" : "fixpoint");
    const rewritten = new Map<string, Rewritten>();
    for (const path of loaded) {
      const inside = relative(original, path);
      const file = optimize(path, strategy);
      writeFileSync(join(directory, inside), file.code);
      rewritten.set(join(directory, inside), file);
    }
    const actual = await runWorkload(target, directory);
    const coverage = await coverageUnder(directory);
    const same =
      actual.steps.length === expected.steps.length &&
      actual.steps.every(([, value], index) => value === expected.steps[index]![1]);
    if (!same) {
      failed = true;
      console.error(`\n${target.name} (${strategy}): ${firstDifference(expected, actual)}\n`);
    }
    if (strategy === "fixpoint") {
      row.fixpointSame = same;
      continue;
    }
    row.same = same;
    for (const [path, file] of rewritten) {
      const ranges = coverage.get(realpathSync(path)) ?? coverage.get(path) ?? [];
      for (const decision of file.decisions) {
        if (decision.status !== "applied") continue;
        const name = decision.optimization;
        row.applied[name] = (row.applied[name] ?? 0) + 1;
        // A rewrite of code that an earlier pass made has no place in the source.
        // It ran if that earlier rewrite ran, and is not counted on its own.
        if (decision.site.pos < 0) {
          row.unmapped++;
          continue;
        }
        const offsets = outputOffsets(file, decision.site.pos, decision.site.end);
        if (offsets.some((offset) => countAt(ranges, offset) > 0)) {
          row.ran[name] = (row.ran[name] ?? 0) + 1;
        } else if (args.includes("--sites")) {
          // Where the workload should go next.
          const { line, column, scopePath } = decision.site;
          const where = relative(join(directory, "node_modules", target.package), path);
          console.log(
            `       did not run: ${name} at ${where}:${line}:${column} in ${scopePath.join(".")}`,
          );
        }
      }
    }
  }
  row.seconds = Math.round((performance.now() - start) / 1000);
  rows.push(row);
  const total = (counts: Record<string, number>) =>
    Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(
    `${row.same && row.fixpointSame !== false ? "same  " : "DIFFER"} ${row.target}: ` +
      `${row.steps} steps (${row.threw} threw, the same both ways), ${row.files} files, ` +
      `${total(row.applied) - row.unmapped} rewrites of source code, ${total(row.ran)} of them ran` +
      `${row.unmapped ? `, ${row.unmapped} more inside code an earlier pass made` : ""}` +
      `${withFixpoint ? `, fixpoint ${row.fixpointSame ? "same" : "DIFFERS"}` : ""} (${row.seconds}s)`,
  );
  console.log(`       applied ${JSON.stringify(row.applied)} ran ${JSON.stringify(row.ran)}`);
  for (const [name, value] of expected.steps) {
    // A step that throws as published checks little. Say so, to get the workload fixed.
    if (value.startsWith("threw ")) console.log(`       step "${name}" ${value.slice(0, 200)}`);
  }
}

await session.post("Profiler.stopPreciseCoverage");
session.disconnect();
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "report.json"), JSON.stringify(rows, null, 2));

const sum = (pick: (row: Row) => Record<string, number>) =>
  rows.reduce((all, row) => all + Object.values(pick(row)).reduce((a, b) => a + b, 0), 0);
console.log(
  `\n${rows.length} targets, ${rows.reduce((all, row) => all + row.steps, 0)} steps, ` +
    `${sum((row) => row.applied) - rows.reduce((all, row) => all + row.unmapped, 0)} rewrites of source code, ` +
    `${sum((row) => row.ran)} ran under the workloads.`,
);
if (rows.length > 3 && sum((row) => row.ran) === 0) {
  console.error("No rewritten code ran, so the comparison showed nothing.");
  failed = true;
}
if (failed) process.exit(1);
console.log("Every package behaves the same as published and as optimized.");
