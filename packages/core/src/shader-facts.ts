import type { DecisionRecord } from "./decision.ts";
import type { ClosureDecl } from "./analysis/shader-aot-eligibility.ts";

export const SHADER_FACTS_SCHEMA_VERSION = "hylo.shader-facts.v1";

export type { ClosureDecl };

/** One discovered material-slot shader build, projected from a shader-aot-gate decision. */
export interface ShaderCandidateFact {
  readonly status: "applied" | "skipped";
  readonly module: string; // source file path (site.fileName)
  readonly builder: string; // enclosing builder name (site.scopePath[0]), or "<anonymous>"
  readonly line: number;
  readonly slot: string; // the NodeMaterial slot (evidence.slot)
  readonly stage: string; // "vertex" | "fragment" (evidence.stage)
  readonly materialName: string | undefined; // the material variable, when known (evidence.materialName)
  readonly reason: string;
  readonly proofStages: NonNullable<DecisionRecord["proof"]>["stages"] | [];
  /** The gate's proven determinate closure for this slot (`evidence.closure`): the set of
   *  project-source declarations the slot value transitively depends on. Present only on an
   *  APPLIED slot (a skip has no proven slice); each entry is JSON-safe so it survives the
   *  worklist boundary, and the U2 slicer emits exactly this set rather than re-walking the AST. */
  readonly closure?: readonly ClosureDecl[];
}

export interface ShaderFactExport {
  readonly schemaVersion: typeof SHADER_FACTS_SCHEMA_VERSION;
  readonly totals: {
    readonly candidates: number;
    readonly applied: number;
    readonly skipped: number;
  };
  readonly candidates: readonly ShaderCandidateFact[];
}

interface SlotEvidence {
  slot?: string;
  stage?: string;
  materialName?: string;
  closure?: readonly ClosureDecl[];
}

function toShaderFact(d: DecisionRecord): ShaderCandidateFact {
  const ev = (d.evidence ?? {}) as SlotEvidence;
  return {
    status: d.status,
    module: d.site.fileName,
    builder: d.site.scopePath[0] ?? "<anonymous>",
    line: d.site.line,
    slot: ev.slot ?? "<unknown>",
    stage: ev.stage ?? "<unknown>",
    materialName: ev.materialName,
    reason: d.reason,
    proofStages: d.proof?.stages ?? [],
    // The gate attaches `closure` only on an applied slot; carry it through verbatim, omit it
    // otherwise (a skip has no proven slice). The field is JSON-safe end to end.
    ...(ev.closure !== undefined ? { closure: ev.closure } : {}),
  };
}

/** One slot of a discovered material. */
export interface DiscoveredMaterialSlot {
  readonly slot: string;
  readonly stage: string;
}

/** A discovered material: the unit the bake will assemble into one complete program. */
export interface DiscoveredMaterial {
  readonly module: string; // source file the builder lives in
  readonly builder: string; // enclosing builder name (the candidate evaluable entry)
  readonly materialName: string | undefined; // the material variable, when known
  readonly slots: readonly DiscoveredMaterialSlot[];
  /** The gate's proven determinate closure for this material, material-wide: the slice the bake
   *  feeds to `loadIsolatedBuilder` so the isolated module IS the gate's proof, not an AST-walk
   *  re-derivation. Closure is per-slot at the gate; a material's builder is the single evaluable
   *  entry, so we pick the first applied slot's closure as the material-wide one (the builder and
   *  its dependency set are shared across that material's slots). Undefined when no applied slot
   *  carried a closure, in which case the bake falls back to the AST-walk slicer. */
  readonly closure?: readonly ClosureDecl[];
}

/** The projected shader worklist: bindable materials, plus the reported frontier (skipped). */
export interface ShaderWorklist {
  readonly materials: readonly DiscoveredMaterial[];
  readonly frontier: readonly ShaderCandidateFact[];
}

/**
 * Group the applied facts into materials (by module + builder + materialName), collecting each
 * material's slots. Skipped facts (blocked or inline-frontier) become the reported frontier.
 * Pure projection over the fact export; no AST, no IO.
 */
export function projectShaderWorklist(facts: ShaderFactExport): ShaderWorklist {
  const byKey = new Map<string, DiscoveredMaterialSlot[]>();
  // The material-wide closure, picked from the first applied slot that carries one. Closure is
  // per-slot at the gate, but the bake slices ONE builder per material, so the first slot's
  // proven closure is the slice to forward; later slots of the same material share that builder.
  const closureByKey = new Map<string, readonly ClosureDecl[]>();
  const order: Array<{
    key: string;
    module: string;
    builder: string;
    materialName: string | undefined;
  }> = [];
  for (const c of facts.candidates) {
    if (c.status !== "applied") continue;
    const key = `${c.module}\0${c.builder}\0${c.materialName ?? ""}`;
    let slots = byKey.get(key);
    if (!slots) {
      slots = [];
      byKey.set(key, slots);
      order.push({ key, module: c.module, builder: c.builder, materialName: c.materialName });
    }
    slots.push({ slot: c.slot, stage: c.stage });
    if (c.closure !== undefined && !closureByKey.has(key)) closureByKey.set(key, c.closure);
  }
  const materials = order.map((o) => {
    const closure = closureByKey.get(o.key);
    return {
      module: o.module,
      builder: o.builder,
      materialName: o.materialName,
      slots: byKey.get(o.key)!,
      ...(closure !== undefined ? { closure } : {}),
    };
  });
  const frontier = facts.candidates.filter((c) => c.status === "skipped");
  return { materials, frontier };
}

/** Build the shader fact export from a transform run's decisions (the shader-aot-gate ones). */
export function buildShaderFactExport(decisions: readonly DecisionRecord[]): ShaderFactExport {
  const candidates = decisions
    .filter((d) => d.optimization === "shader-aot-gate")
    .map(toShaderFact);
  return {
    schemaVersion: SHADER_FACTS_SCHEMA_VERSION,
    totals: {
      candidates: candidates.length,
      applied: candidates.filter((c) => c.status === "applied").length,
      skipped: candidates.filter((c) => c.status === "skipped").length,
    },
    candidates,
  };
}
