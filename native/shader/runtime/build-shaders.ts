// M6 — the build entry point that ties the lane together: gate-eligible shaders go
// emit → SPIR-V → fan-out (every native target) → manifest + on-disk artifacts, ready
// for the runtime resolver to bind. One call per build; the output directory is the
// drop the native runtime ships and loads.
//
// A shader input carries what only the front end knows: the TSL graph's getCacheKey()
// (graphKey), the stage, and the source three.js generates for it (captured via the
// Route 1 oracle / getShaderAsync — that exact string is the runtime source-hash key),
// plus the AOT SPIR-V our emitter produced. buildShaderManifest fans each .spv out and
// records the lot. Inputs that did not pass the gate never reach here — they stay on the
// runtime path by construction.
import { join } from "node:path";
import { fanOut } from "../fanout.ts";
import { type ShaderManifest, type ShaderRecord, type ShaderStage, buildManifest, writeManifest } from "./manifest.ts";

export interface ShaderBuildInput {
  /** The TSL graph's Node.getCacheKey() — the generation-bypass key. */
  readonly graphKey: string;
  readonly stage: ShaderStage;
  /** The exact source three.js generates for this shader (the runtime source-hash key). */
  readonly generatedSource: string;
  /** The AOT SPIR-V our emitter produced for this shader. */
  readonly spv: Uint8Array;
  readonly name?: string;
}

export interface BuildResult {
  readonly manifest: ShaderManifest;
  readonly manifestPath: string;
  readonly artifactDir: string;
}

/**
 * Fan every input shader out across the native targets and write a manifest + artifacts
 * into `outDir`. A SPIR-V that fails the hub's validation throws (a bad emit is a build
 * bug, not a runtime question) — the build fails loud rather than shipping a wrong binary.
 */
export function buildShaderManifest(inputs: readonly ShaderBuildInput[], outDir: string, three = "0.184.0"): BuildResult {
  const records: ShaderRecord[] = inputs.map((input) => {
    const { spvValid, artifacts } = fanOut(input.spv);
    if (!spvValid) throw new Error(`shader "${input.name ?? input.graphKey}" produced SPIR-V that failed validation`);
    return {
      graphKey: input.graphKey,
      stage: input.stage,
      code: input.generatedSource,
      name: input.name,
      // Carry only the artifacts the hub actually produced (rails-only targets are omitted
      // from the manifest; the runtime falls through to its path for those platforms).
      artifacts: artifacts
        .filter((a) => a.available && (a.bytes || a.source))
        .map((a) => ({ target: a.target, format: a.format, bytes: a.bytes, source: a.source, note: a.note })),
    };
  });
  const artifactDir = join(outDir, "artifacts");
  const manifest = buildManifest(records, { three, artifactDir, manifestDir: outDir });
  const manifestPath = join(outDir, "shaders.manifest.json");
  writeManifest(manifestPath, manifest);
  return { manifest, manifestPath, artifactDir };
}
