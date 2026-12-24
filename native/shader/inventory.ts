// Lists the WGSL modules and pipelines that a native build recorded, and what
// stops the fragment emitter from compiling each module.
//
// The emitter (emit/compose.ts) takes a TSL graph, not WGSL. It emits one
// fragment function with f32 values, a uv input at location 0, one uniform
// block for each uniform and one colour output. A module that three.js
// generated for a whole material needs more than that, and this script names
// what. It reads the folder that `hylo build` records its shaders into.
//
// Usage: bun native/shader/inventory.ts <capture folder> [--json]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ModuleReport {
  readonly name: string;
  readonly stages: readonly string[];
  readonly bytes: number;
  /** Empty when the emitter's output could replace the module. */
  readonly blockers: readonly string[];
}

const checks: readonly [string, (code: string) => boolean][] = [
  ["vertex stage", (code) => /@vertex\b/.test(code)],
  ["compute stage", (code) => /@compute\b/.test(code)],
  ["derivatives", (code) => /\b(dpdx|dpdy|fwidth)\w*\s*\(/.test(code)],
  ["integer values", (code) => /\b(u32|i32)\b|\bvec[234]<[ui]32>|\bbitcast\b/.test(code)],
  ["control flow", (code) => /\b(if|for|while|loop|switch)\b\s*[({]/.test(code)],
  // three.js packs the uniforms of a bind group into one struct.
  [
    "uniform struct with several members",
    (code) =>
      [...code.matchAll(/struct\s+(\w+)\s*\{([^}]*)\}/g)].some(
        ([, name, body]) =>
          new RegExp(`var<uniform>\\s+\\w+\\s*:\\s*${name}\\b`).test(code) &&
          body!.split(",").filter((member) => member.includes(":")).length > 1,
      ),
  ],
  [
    "varyings other than uv",
    (code) => /@fragment/.test(code) && /@location\(\s*[1-9]\d*\s*\)[^;{]*?\bv_?\w+\s*:/.test(code),
  ],
  ["several colour outputs", (code) => /struct\s+OutputStruct\s*\{[^}]*@location\(\s*1\s*\)/.test(code)],
  [
    "cube, depth, array or storage textures",
    (code) => /\btexture_(cube|depth|2d_array|3d|storage|multisampled)\w*/.test(code),
  ],
  ["explicit texture level or gradient", (code) => /\btextureSample(Level|Grad|Bias|Compare)\w*\s*\(/.test(code)],
  ["function calls", (code) => (code.match(/\bfn\s+\w+/g) ?? []).length > 1],
];

export function inspectModule(name: string, code: string): ModuleReport {
  const stages = ["vertex", "fragment", "compute"].filter((stage) => code.includes("@" + stage));
  return {
    name,
    stages,
    bytes: Buffer.byteLength(code),
    blockers: checks.filter(([, test]) => test(code)).map(([blocker]) => blocker),
  };
}

export function inventory(capture: string) {
  const folder = join(capture, "wgsl");
  const modules = readdirSync(folder)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((file) => inspectModule(file, readFileSync(join(folder, file), "utf8")));
  const file = join(capture, "pipelines.json");
  const pipelines = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as {
        kind: string;
        vertex?: { module?: number };
        fragment?: { module?: number };
        compute?: { module?: number };
      }[])
    : [];
  const handled = (index?: number) => index !== undefined && !modules[index]?.blockers.length;
  const counts: Record<string, number> = {};
  for (const { blockers } of modules)
    for (const blocker of blockers) counts[blocker] = (counts[blocker] ?? 0) + 1;
  return {
    modules,
    pipelines: pipelines.length,
    handledModules: modules.filter(({ blockers }) => !blockers.length).length,
    // A pipeline is handled when the emitter can compile every stage of it.
    handledPipelines: pipelines.filter((pipeline) =>
      pipeline.kind === "compute"
        ? handled(pipeline.compute?.module)
        : handled(pipeline.vertex?.module) && handled(pipeline.fragment?.module),
    ).length,
    blockers: Object.entries(counts).sort((a, b) => b[1] - a[1]),
  };
}

if (import.meta.main) {
  const [capture, flag] = process.argv.slice(2);
  if (!capture) throw new Error("usage: bun native/shader/inventory.ts <capture folder> [--json]");
  const result = inventory(capture);
  if (flag === "--json") console.log(JSON.stringify(result, null, 1));
  else {
    for (const { name, stages, bytes, blockers } of result.modules)
      console.log(`${name.padEnd(9)} ${stages.join("+").padEnd(16)} ${String(bytes).padStart(6)} B  ${blockers.join(", ") || "can be compiled"}`);
    console.log(`\n${result.modules.length} modules, ${result.handledModules} within the emitter's reach`);
    console.log(`${result.pipelines} pipelines, ${result.handledPipelines} with every stage within reach`);
    for (const [blocker, count] of result.blockers) console.log(`  ${String(count).padStart(3)}  ${blocker}`);
  }
}
