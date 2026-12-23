import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as ts from "typescript";
import { describe, it, expect, afterEach } from "vitest";
import { analyzeShaderAotEligibility } from "../src/analysis/shader-aot-eligibility.ts";
import { buildModuleGraph } from "../src/analysis/module-graph.ts";
import type { Artifact } from "../src/artifact.ts";
import type { DecisionRecord } from "../src/decision.ts";

// Cross-module binding-time proof (spec §2, soundness extension U5).
//
// The gate must follow imported helpers across project module boundaries:
// a helper defined in helpers.ts and imported into scene.ts is PROJECT SOURCE,
// not a library boundary. Crucially, if that helper branches on a runtime-varying
// parameter, it blocks the caller — just as a locally-defined helper would.
// This test proves that hole is closed.

let tmpDir: string | undefined;

afterEach(() => {
  if (tmpDir) {
    try {
      rmSync(tmpDir, { recursive: true });
    } catch {
      /* ignore */
    }
    tmpDir = undefined;
  }
});

/** Build a ts.Program over two in-memory (temp-file) modules, run the gate over
 * scene.ts, and return all shader-aot-gate decisions from it. */
function crossModuleDecisions(helpersCode: string, sceneCode: string): DecisionRecord[] {
  tmpDir = mkdtempSync(join(tmpdir(), "hylo-cross-module-"));
  const helpersPath = join(tmpDir, "helpers.ts");
  const scenePath = join(tmpDir, "scene.ts");
  writeFileSync(helpersPath, helpersCode, "utf8");
  writeFileSync(scenePath, sceneCode, "utf8");

  const program = ts.createProgram({
    rootNames: [scenePath, helpersPath],
    options: {
      strict: false,
      noEmit: true,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  });

  const checker = program.getTypeChecker();
  const sceneSf = program.getSourceFile(scenePath)!;
  const graph = buildModuleGraph(program, sceneSf);
  const decisions: DecisionRecord[] = [];

  const artifact: Artifact = {
    program,
    sourceFile: sceneSf,
    oracle: {
      program,
      checker,
      getSourceFile: () => sceneSf,
      getTypeAtNode: (n: ts.Node) => checker.getTypeAtLocation(n),
      dispose: () => {},
    },
    noTransformNodes: new Set<ts.Node>(),
    moduleGraph: graph,
    optimizationRound: 1,
    decisions,
  };

  analyzeShaderAotEligibility(artifact);
  return decisions.filter((d) => d.optimization === "shader-aot-gate");
}

const HELPERS_CODE = `
export function tintSafe(base: any): any { return base; }
export function pickByMode(mode: any): any { if (mode > 0) { return 1; } return 0; }
`;

// scene.ts imports from helpers.ts; uses both.
// buildSafe: passes a compile-time constant through tintSafe (no control-flow hazard).
// buildUnsafe: passes the runtime param `mode` into pickByMode, which branches on it.
const SCENE_CODE = `
import { tintSafe, pickByMode } from "./helpers";
class MeshBasicNodeMaterial { colorNode: any; }
function color(...args: any[]): any { return {}; }
function buildSafe() {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = tintSafe(color(0, 1, 0));
  return m;
}
function buildUnsafe(mode: number) {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = pickByMode(mode);
  return m;
}
buildSafe();
buildUnsafe(1);
`;

describe("TSL shader AOT gate — cross-module helper resolution (U5)", () => {
  it("marks buildSafe applied: tintSafe is a pass-through, no control-flow hazard", () => {
    const decisions = crossModuleDecisions(HELPERS_CODE, SCENE_CODE);
    const safe = decisions.find((d) => {
      const scope = (d.site as any).scopePath as string[] | undefined;
      return scope?.includes("buildSafe");
    });
    expect(safe, "expected a shader-aot-gate decision for buildSafe").toBeDefined();
    expect(safe?.status).toBe("applied");
  });

  it("marks buildUnsafe applied/enumerable: pickByMode's runtime-arg branch is a finite-arm enumeration", () => {
    // Helper-branch consistency (rule 3): a helper that branches on a runtime arg with an
    // if/switch (finite arms) is enumerable, exactly like a governing if-branch or a value
    // ternary already is. pickByMode's `if (mode > 0)` has two finite arms; both are baked and
    // getCacheKey selects at runtime. This unifies the interprocedural path with the inline one.
    const decisions = crossModuleDecisions(HELPERS_CODE, SCENE_CODE);
    const unsafe = decisions.find((d) => {
      const scope = (d.site as any).scopePath as string[] | undefined;
      return scope?.includes("buildUnsafe");
    });
    expect(unsafe, "expected a shader-aot-gate decision for buildUnsafe").toBeDefined();
    expect(unsafe?.status).toBe("applied");
    expect((unsafe?.evidence as any)?.enumerated).toBe(true);
  });

  it("a helper with a runtime-conditioned LOOP still blocks across the module boundary (soundness held)", () => {
    // Finite branches enumerate; an unbounded loop does not. A helper that loops on a runtime
    // arg builds an unknown number of distinct graphs and must still block, interprocedurally.
    const helpers = `
export function loopHelper(n: number): any { let acc: any = null; for (let i = 0; i < n; i++) { acc = i; } return acc; }
`;
    const scene = `
import { loopHelper } from "./helpers";
class MeshBasicNodeMaterial { colorNode: any; }
function buildLoopy(count: number) {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = loopHelper(count);
  return m;
}
buildLoopy(3);
`;
    const decisions = crossModuleDecisions(helpers, scene);
    const loopy = decisions.find((d) => {
      const scope = (d.site as any).scopePath as string[] | undefined;
      return scope?.includes("buildLoopy");
    });
    expect(loopy?.status).toBe("skipped");
    expect(loopy?.proof?.blockingPredicate).toBeDefined();
  });
});
