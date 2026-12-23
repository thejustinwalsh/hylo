// This example consumes an eligibility decision and a mix-gradient graph.
// See bake.ts for live three.js graph capture and fragment emission.
import { type MixGradientFragment, emitFragmentSpirv } from "./m2/emit-spirv.ts";
import { serializeSpirvText } from "./m2/serialize.ts";
import { type ShaderArtifact, fanOut } from "./fanout.ts";

/** The eligibility verdict the packages/core gate produces for a shader build. */
export interface GateDecision {
  readonly eligible: boolean;
  /** Blocking predicate when !eligible (e.g. "runtime value reaches build-time control flow"). */
  readonly reason?: string;
}

export type ShaderRoute =
  | { readonly route: "aot"; readonly spv: Uint8Array; readonly artifacts: readonly ShaderArtifact[] }
  | { readonly route: "runtime"; readonly reason: string };

/**
 * Route one shader. Eligible (gate-proven shape-static) shaders are precompiled to
 * SPIR-V and fanned out to every native target through the SPIR-V hub (fanout.ts);
 * everything else stays on the runtime TSL path with its blocking predicate. AOT is
 * purely additive — a blocked shader behaves exactly as it does today.
 */
export function compileShader(decision: GateDecision, graph: MixGradientFragment): ShaderRoute {
  if (!decision.eligible) {
    return { route: "runtime", reason: decision.reason ?? "shader not provably shape-static" };
  }
  const spv = serializeSpirvText(emitFragmentSpirv(graph));
  const { spvValid, artifacts } = fanOut(spv);
  // The emitter just produced this SPIR-V; if it fails validation that is a hub bug,
  // not a runtime-eligibility question — surface it rather than silently degrading.
  if (!spvValid) throw new Error("AOT emit produced SPIR-V that failed validation");
  return { route: "aot", spv, artifacts };
}

if (import.meta.main) {
  const aot = compileShader({ eligible: true }, { colorA: [0.1, 0.2, 0.9], colorB: [1.0, 0.45, 0.1] });
  const blocked = compileShader(
    { eligible: false, reason: "shader structure depends on runtime parameter 'mode'" },
    { colorA: [0, 0, 0], colorB: [1, 1, 1] },
  );
  if (aot.route === "aot") {
    const live = aot.artifacts.filter((a) => a.available).length;
    console.log(`eligible → aot (${aot.spv.length}b .spv → ${live}/${aot.artifacts.length} targets: ${aot.artifacts.map((a) => a.target).join(", ")})`);
  }
  if (blocked.route === "runtime") console.log(`blocked  → runtime (${blocked.reason})`);
}
