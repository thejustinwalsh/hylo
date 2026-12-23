// M6 — the runtime resolver: the read side of the shader manifest. Given a manifest and
// a chosen native target (the platform the build is running on), it answers two lookups:
//
//   bySource(code, stage)  — the createProgram seam: hash the generated source, find the
//                            precompiled artifact for this target. This is the minimal
//                            rail — three.js still builds the source string, but the
//                            driver's source→binary compile is replaced by a loaded blob.
//   byGraphKey(graphKey)   — the getForRender bypass seam: look up by the TSL graph's
//                            cache key, so the NodeBuilder need not generate at all.
//
// Both verify the loaded bytes against the manifest's sha256 before returning them. A
// stale or corrupt artifact throws — the rail never binds bytes it cannot vouch for.
import { readFileSync } from "node:fs";
import { type ManifestEntry, type ShaderManifest, type ShaderStage, artifactPath, loadManifest, sha256Bytes, sourceHash } from "./manifest.ts";
import type { ShaderFormat, ShaderTarget } from "../fanout.ts";

export interface ResolvedArtifact {
  readonly target: ShaderTarget;
  readonly format: ShaderFormat;
  readonly bytes: Uint8Array;
  readonly name?: string;
}

export class ShaderResolver {
  private readonly bySourceHash = new Map<string, ManifestEntry>();
  private readonly byGraph = new Map<string, ManifestEntry>();

  constructor(
    private readonly manifest: ShaderManifest,
    private readonly manifestPath: string,
    private readonly target: ShaderTarget,
  ) {
    for (const e of manifest.entries) {
      this.bySourceHash.set(e.sourceHash, e);
      this.byGraph.set(`${e.graphKey}\0${e.stage}`, e);
    }
  }

  static fromManifestFile(path: string, target: ShaderTarget): ShaderResolver {
    return new ShaderResolver(loadManifest(path), path, target);
  }

  /** The three.js version the manifest's source hashes were produced against. */
  get three(): string {
    return this.manifest.three;
  }

  private load(entry: ManifestEntry): ResolvedArtifact | null {
    const t = entry.targets[this.target];
    if (!t) return null; // no artifact for this platform — caller takes the runtime path
    const bytes = new Uint8Array(readFileSync(artifactPath(this.manifestPath, t)));
    const digest = sha256Bytes(bytes);
    if (digest !== t.sha256) {
      throw new Error(`shader artifact integrity check failed for ${t.file}: sha256 ${digest} != manifest ${t.sha256}`);
    }
    return { target: this.target, format: t.format, bytes, name: entry.name };
  }

  /** createProgram seam — resolve by the generated source string and stage. */
  bySource(code: string, stage: ShaderStage): ResolvedArtifact | null {
    // The headless bake has no source string. Only graph keys identify those records.
    if (code === "") return null;
    const entry = this.bySourceHash.get(sourceHash(code, stage));
    return entry ? this.load(entry) : null;
  }

  /** getForRender bypass seam — resolve by the TSL graph cache key (and stage). */
  byGraphKey(graphKey: string, stage: ShaderStage = "fragment"): ResolvedArtifact | null {
    const entry = this.byGraph.get(`${graphKey}\0${stage}`);
    return entry ? this.load(entry) : null;
  }
}
