// M6 — the interception rail that puts a precompiled shader on the GPU at runtime.
//
// three.js (r0.184.0) turns a TSL graph into a bound GPU program along this path:
//
//   PipelineCache.getForRender()            three.webgpu.js:31977
//     renderObject.getNodeBuilderState()    → generates vertexShader/fragmentShader source
//     new ProgrammableStage(code, stage)    three.webgpu.js:31755  (wraps the source string)
//     backend.createProgram(stage)          three.webgpu.js:31997..32027
//       → WebGPUBackend.createProgram()      three.webgpu.js:81929
//           device.createShaderModule({ code: program.code })   ← source → GPU module
//
// The last line is where source becomes a GPU module. To bind a precompiled artifact
// instead, we patch backend.createProgram: hash program.code + program.stage, look the
// shader up in the manifest, and if it's there, hand the device the precompiled bytes —
// the source compiler is never invoked. A shader the build did not precompile falls
// straight through to the original createProgram, so the runtime path is untouched. That
// is the whole point: AOT is additive, never a regression for anything it doesn't cover.
//
// There is an earlier, stronger seam — getForRender itself, before getNodeBuilderState()
// runs — keyed by the graph's getCacheKey(). Resolving there skips source generation
// entirely (ShaderResolver.byGraphKey). canBypass() exposes that decision for a native
// renderer subclass to consult; wiring it requires overriding getForRender, which is the
// integration step against a live native device.
import type { ShaderStage } from "./manifest.ts";
import type { ResolvedArtifact, ShaderResolver } from "./resolver.ts";
import type { ShaderTarget } from "../fanout.ts";

/** A native device that can turn precompiled bytes into a GPU shader module. */
export interface PrecompiledDevice {
  createPrecompiledModule(bytes: Uint8Array, target: ShaderTarget, label: string): unknown;
}

/** The three.js ProgrammableStage fields the rail needs (three.webgpu.js:31755). */
export interface ProgramLike {
  readonly code: string;
  readonly stage: ShaderStage;
  readonly name: string;
}

export type CreateProgramOutcome =
  | { readonly route: "precompiled"; readonly target: ShaderTarget; readonly artifact: ResolvedArtifact; readonly module: unknown }
  | { readonly route: "runtime" };

export class ShaderInterceptor {
  constructor(
    private readonly resolver: ShaderResolver,
    private readonly device: PrecompiledDevice,
  ) {}

  /**
   * Resolve a shader to a precompiled module, graphKey-primary. The graph cache key is the
   * robust key — it keys on structure, not source text, so it survives three.js codegen-
   * formatting changes; the source hash is the fallback for when only the generated source
   * is in hand (the bare createProgram seam). A miss on both → runtime path.
   */
  bindShader(opts: { graphKey?: string; code?: string; stage: ShaderStage; name?: string }): CreateProgramOutcome {
    let artifact = opts.graphKey ? this.resolver.byGraphKey(opts.graphKey, opts.stage) : null;
    if (!artifact && opts.code !== undefined) artifact = this.resolver.bySource(opts.code, opts.stage);
    if (!artifact) return { route: "runtime" };
    const label = `${opts.stage}${opts.name ? `_${opts.name}` : ""}`;
    const module = this.device.createPrecompiledModule(artifact.bytes, artifact.target, label);
    return { route: "precompiled", target: artifact.target, artifact, module };
  }

  /** createProgram seam: bind a precompiled module if the build covered this shader (source key). */
  createProgram(program: ProgramLike): CreateProgramOutcome {
    return this.bindShader({ code: program.code, stage: program.stage, name: program.name });
  }

  /** getForRender bypass seam: true if generation can be skipped for this graph+stage. */
  canBypass(graphKey: string, stage: ShaderStage = "fragment"): boolean {
    return this.resolver.byGraphKey(graphKey, stage) !== null;
  }

  /** Resolve the precompiled artifact for a graph key (the bypass payload). */
  resolveByGraphKey(graphKey: string, stage: ShaderStage = "fragment"): ResolvedArtifact | null {
    return this.resolver.byGraphKey(graphKey, stage);
  }
}

/**
 * Bridges the two seams. The graph cache key is known at getForRender (where the node graph
 * is in hand) but the createProgram patch only sees the ProgrammableStage. At getForRender,
 * `record(generatedSource, graphKey)`; pass `graphKeyOf` to installShaderInterception so the
 * patch resolves graphKey-primary. Integration sketch (a native renderer's getForRender):
 *
 *   const state = renderObject.getNodeBuilderState();
 *   const key = captureMaterial(renderObject.material)[0]?.graphKey;   // headless capture (M7)
 *   if (key) { index.record(state.vertexShader, key); index.record(state.fragmentShader, key); }
 *
 * The generated source is still built (it's needed for the pipeline layout); what the bind
 * replaces is the driver's source→binary compile.
 */
export class GraphKeyIndex {
  private readonly bySource = new Map<string, string>();
  record(generatedSource: string, graphKey: string): void {
    this.bySource.set(generatedSource, graphKey);
  }
  readonly graphKeyOf = (program: ProgramLike): string | undefined => this.bySource.get(program.code);
}

/** The minimal shape of the three.js backend the patch needs. */
export interface BackendLike {
  createProgram(program: ProgramLike): void;
  get(program: object): { module?: unknown };
}

/**
 * Patch a three.js backend so createProgram binds a precompiled module for any shader the
 * build covered, and defers to the original implementation for everything else. Returns a
 * restore() that puts the original method back (useful for tests and hot-reload).
 *
 * The patch mirrors WebGPUBackend.createProgram (three.webgpu.js:81929): on a hit it sets
 * backend.get(program).module to the precompiled module — the same slot the original fills
 * with device.createShaderModule({code}) — so the rest of three.js is none the wiser.
 *
 * Supply `graphKeyOf` to resolve graphKey-primary: it returns the render graph's
 * getCacheKey() for a program (e.g. via the headless capture in `capture/`), and the bind
 * tries that robust structural key before the source hash. Without it, the patch is the
 * pure source-substitution rail.
 */
export function installShaderInterception(
  backend: BackendLike,
  interceptor: ShaderInterceptor,
  opts?: { graphKeyOf?: (program: ProgramLike) => string | undefined },
): { restore(): void } {
  const original = backend.createProgram.bind(backend);
  backend.createProgram = function patched(program: ProgramLike): void {
    const graphKey = opts?.graphKeyOf?.(program);
    const outcome = interceptor.bindShader({ graphKey, code: program.code, stage: program.stage, name: program.name });
    if (outcome.route === "precompiled") {
      backend.get(program).module = outcome.module;
      return;
    }
    original(program);
  };
  return {
    restore() {
      backend.createProgram = original;
    },
  };
}
