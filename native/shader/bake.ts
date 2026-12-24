import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type NodeLike, captureGraph, coverageVerdict } from "./capture/capture-graph.ts";
import type { ShaderStage } from "./runtime/manifest.ts";
import { materialize } from "./emit/materialize.ts";
import { captureIr } from "./emit/capture-ir.ts";
import { composeFragment } from "./emit/compose.ts";
import { UnsupportedShader } from "./emit/lower.ts";
import { serializeSpirvText } from "./m2/serialize.ts";
import {
  type ShaderBuildInput,
  type BuildResult,
  buildShaderManifest,
} from "./runtime/build-shaders.ts";

interface CoverageEntry {
  readonly name: string;
  readonly status: string;
}
interface CoverageMatrix {
  readonly entries: readonly CoverageEntry[];
}

/** The set of coverage-verified op names — the gate's `verified` argument. Read from the
 * authoritative matrix so the bake never claims to emit an op the matrix hasn't verified. */
export function loadVerifiedOps(
  matrixPath = join(import.meta.dir, "coverage", "coverage.json"),
): ReadonlySet<string> {
  const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as CoverageMatrix;
  return new Set(matrix.entries.filter((e) => e.status === "verified").map((e) => e.name));
}

/** One material node-graph to bake. `root` is the three.js node the closed-world projection
 * collected (its colorNode/positionNode); it serves both the gate and the emitter. */
export interface BakeMaterial {
  readonly name: string;
  readonly stage: ShaderStage;
  readonly root: NodeLike;
}

export interface FallbackReport {
  readonly name: string;
  readonly stage: ShaderStage;
  readonly reason: string;
}

// composeFragment() always emits a fragment entry point. Op coverage cannot change its stage.
function unsupportedStage(stage: ShaderStage): string | undefined {
  if (stage !== "fragment") return `cannot bake ${stage} with the fragment emitter`;
}

/** Split materials by the soundness gate. Emittable ones are baked; the rest stay on the
 * runtime string path (additive invariant) and are reported with the exact blocking ops/types. */
export function gateMaterials(
  materials: readonly BakeMaterial[],
  verified: ReadonlySet<string>,
): { emittable: BakeMaterial[]; fallback: FallbackReport[] } {
  const emittable: BakeMaterial[] = [];
  const fallback: FallbackReport[] = [];
  for (const m of materials) {
    const reason = unsupportedStage(m.stage);
    if (reason) {
      fallback.push({ name: m.name, stage: m.stage, reason });
      continue;
    }
    const captured = captureGraph(m.root, m.stage);
    const verdict = coverageVerdict(captured, verified);
    if (verdict.emittable) {
      emittable.push(m);
    } else {
      const blockers = [...verdict.uncovered, ...verdict.unknownTypes].join(", ");
      fallback.push({ name: m.name, stage: m.stage, reason: `not emittable: ${blockers}` });
    }
  }
  return { emittable, fallback };
}

/** Run the emit chain on one emittable material. `tsl` is the three/tsl module the
 * materializer's stub builder reads to resolve derived accessors. The generated source
 * (the source-hash fallback key) is filled by the Route 1 renderer pass, not here. */
export function emitMaterial(m: BakeMaterial, tsl: Record<string, unknown>): ShaderBuildInput {
  const reason = unsupportedStage(m.stage);
  if (reason) throw new Error(reason);
  const captured = captureGraph(m.root, m.stage);
  const ir = captureIr(materialize(m.root as never, tsl));
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  return { graphKey: captured.graphKey, stage: m.stage, generatedSource: "", spv, name: m.name };
}

/** Bake every emittable material into `outDir` (manifest + fan-out blobs); return the build
 * result and the fallback report for the build log. Non-emittable materials are never emitted —
 * they keep the runtime string path by construction. */
export function bakeShaders(
  materials: readonly BakeMaterial[],
  verified: ReadonlySet<string>,
  tsl: Record<string, unknown>,
  outDir: string,
): { result: BuildResult; fallback: FallbackReport[] } {
  const { emittable, fallback } = gateMaterials(materials, verified);
  const inputs: ShaderBuildInput[] = [];
  for (const m of emittable) {
    try {
      inputs.push(emitMaterial(m, tsl));
    } catch (error) {
      // The emitter refuses a graph that it cannot compile correctly.
      if (!(error instanceof UnsupportedShader)) throw error;
      fallback.push({ name: m.name, stage: m.stage, reason: error.message });
    }
  }
  const result = buildShaderManifest(inputs, outDir);
  return { result, fallback };
}

/** What the closed-world projection emits for the GPU side: where three/tsl resolves, and the
 * list of material builders (module + named export, each `(T) => root`). */
export interface SceneDescriptor {
  readonly tsl: string; // package specifier or absolute path to three.tsl.js
  readonly materials: ReadonlyArray<{
    name: string;
    stage: ShaderStage;
    module: string; // Absolute path or module specifier relative to bake.ts.
    export: string;
  }>;
}

/** Import each material builder, build its root with the resolved TSL, and bake the lot. */
export async function bakeFromDescriptor(
  descriptor: SceneDescriptor,
  outDir: string,
): Promise<{ result: BuildResult; fallback: FallbackReport[] }> {
  const tsl = (await import(descriptor.tsl)) as Record<string, unknown>;
  const verified = loadVerifiedOps();
  const materials: BakeMaterial[] = [];
  for (const entry of descriptor.materials) {
    const mod = (await import(entry.module)) as Record<string, unknown>;
    const builder = mod[entry.export] as (t: Record<string, unknown>) => NodeLike;
    materials.push({ name: entry.name, stage: entry.stage, root: builder(tsl) });
  }
  return bakeShaders(materials, verified, tsl, outDir);
}

// CLI: `bun native/shader/bake.ts <descriptor.json> <outDir>`
if (import.meta.main) {
  const [descriptorPath, outDir] = process.argv.slice(2);
  if (!descriptorPath || !outDir) {
    console.error("usage: bun bake.ts <descriptor.json> <outDir>");
    process.exit(64);
  }
  const descriptor = JSON.parse(readFileSync(descriptorPath, "utf8")) as SceneDescriptor;
  const { result, fallback } = await bakeFromDescriptor(descriptor, outDir);
  const count = result.manifest.entries.length;
  console.log(`baked ${count} shader${count === 1 ? "" : "s"} → ${result.manifestPath}`);
  for (const f of fallback) console.log(`  fallback: ${f.name} (${f.stage}) — ${f.reason}`);
}
