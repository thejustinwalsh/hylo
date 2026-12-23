// M6 — the shader manifest: the contract between the AOT build and the native runtime.
//
// The build emits, per shader stage it precompiled, one manifest entry carrying:
//   • graphKey  — the TSL graph's Node.getCacheKey(), the key for the *generation-bypass*
//                 path (consulted in three.js getForRender before any source is built);
//   • sourceHash — a stage-scoped hash of the generated shader source, the key for the
//                 *source-substitution* path (consulted in backend.createProgram, where
//                 only program.code + program.stage are in hand);
//   • targets   — the precompiled artifact per native platform (file + sha256 + format).
//
// The runtime resolver (resolver.ts) looks an entry up by either key and hands the bytes
// to the device. The sha256 lets the runtime verify what it loads: a stale or corrupt
// artifact fails loud instead of binding wrong shader code to the GPU.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ShaderFormat, ShaderTarget } from "../fanout.ts";

export type ShaderStage = "vertex" | "fragment" | "compute";

/** What the build hands buildManifest per precompiled shader stage. */
export interface ShaderRecord {
  /** The TSL graph's Node.getCacheKey() — the generation-bypass key. */
  readonly graphKey: string;
  readonly stage: ShaderStage;
  /** Generated source for substitution, or an empty string for a graph-only bake. */
  readonly code: string;
  readonly name?: string;
  readonly artifacts: ReadonlyArray<{
    readonly target: ShaderTarget;
    readonly format: ShaderFormat;
    readonly bytes?: Uint8Array;
    readonly source?: string;
    readonly note?: string;
  }>;
}

export interface ManifestTarget {
  readonly format: ShaderFormat;
  /** Artifact path, relative to the manifest's directory. */
  readonly file: string;
  readonly sha256: string;
  readonly note?: string;
}

export interface ManifestEntry {
  readonly graphKey: string;
  readonly stage: ShaderStage;
  readonly sourceHash: string;
  readonly name?: string;
  readonly targets: Partial<Record<ShaderTarget, ManifestTarget>>;
}

export interface ShaderManifest {
  readonly schemaVersion: 1;
  /** three.js version the source hashes were produced against — a mismatch invalidates them. */
  readonly three: string;
  readonly entries: readonly ManifestEntry[];
}

const SCHEMA_VERSION = 1 as const;

/** The runtime key for a generated shader: stage-scoped SHA-256 of the source bytes. */
export function sourceHash(code: string, stage: ShaderStage): string {
  return createHash("sha256").update(stage).update("\0").update(code, "utf8").digest("hex");
}

function sha256Bytes(data: Uint8Array | string): string {
  return createHash("sha256").update(typeof data === "string" ? Buffer.from(data, "utf8") : data).digest("hex");
}

// Filenames carry the format extension, so HLSL and DXIL (both target "directx") land as
// distinct files — HLSL kept standalone on disk even when DXIL is the bound artifact.
const EXT: Record<ShaderFormat, string> = { spirv: "spv", glsl: "glsl", hlsl: "hlsl", dxil: "dxil", msl: "msl" };

/**
 * Build a manifest from the per-shader records and write each artifact to `artifactDir`.
 * Use the payload digest for filenames. A headless bake has no generated source,
 * so distinct graphs in the same stage can share the same source hash. The
 * `file` recorded for each target is relative to `manifestDir` (where the manifest JSON
 * will live), so the resolver finds artifacts regardless of where the drop is mounted;
 * `manifestDir` defaults to `artifactDir` (manifest co-located with its artifacts).
 */
export function buildManifest(
  records: readonly ShaderRecord[],
  opts: { three: string; artifactDir: string; manifestDir?: string },
): ShaderManifest {
  mkdirSync(opts.artifactDir, { recursive: true });
  const manifestDir = opts.manifestDir ?? opts.artifactDir;
  const entries: ManifestEntry[] = records.map((rec) => {
    const sh = sourceHash(rec.code, rec.stage);
    const targets: Partial<Record<ShaderTarget, ManifestTarget>> = {};
    for (const a of rec.artifacts) {
      const payload = a.bytes ?? a.source;
      if (payload === undefined) continue; // rails-only target (no artifact produced) — omit, runtime falls through
      const sha256 = sha256Bytes(payload);
      const name = `${sha256}.${rec.stage}.${a.target}.${EXT[a.format]}`;
      writeFileSync(join(opts.artifactDir, name), payload);
      const file = relative(manifestDir, join(opts.artifactDir, name));
      targets[a.target] = { format: a.format, file, sha256, note: a.note };
    }
    return { graphKey: rec.graphKey, stage: rec.stage, sourceHash: sh, name: rec.name, targets };
  });
  return { schemaVersion: SCHEMA_VERSION, three: opts.three, entries };
}

export function writeManifest(path: string, manifest: ShaderManifest): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
}

export function loadManifest(path: string): ShaderManifest {
  const m = JSON.parse(readFileSync(path, "utf8")) as ShaderManifest;
  if (m.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`shader manifest schema ${m.schemaVersion} != supported ${SCHEMA_VERSION}`);
  }
  return m;
}

/** Resolve a manifest target's artifact path relative to the manifest file's location. */
export function artifactPath(manifestPath: string, target: ManifestTarget): string {
  return join(dirname(manifestPath), target.file);
}

export { relative, sha256Bytes };
