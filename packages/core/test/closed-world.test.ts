import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStradaOracle } from "@hylo/oracle-strada";
import { inlinePass } from "../src/passes/inline.ts";
import { transform } from "../src/transform.ts";
import { lower } from "../src/lower.ts";
import { P2_FACTS_SCHEMA_VERSION } from "../src/p2-facts.ts";

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

describe("closed-world optimizer foundations", () => {
  it("records a module graph for imported project source", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-graph-"));
    const entry = join(dir, "entry.ts");
    const helper = join(dir, "helper.ts");
    writeFileSync(helper, "export function add(a: number, b: number) { return a + b; }\n");
    const code = "import { add } from './helper';\nglobalThis.__r = add(2, 3);\n";
    writeFileSync(entry, code);

    const oracle = createStradaOracle({ code, fileName: entry });
    try {
      const artifact = lower(oracle);
      expect(artifact.moduleGraph.modules.some((module) => module.endsWith("entry.ts"))).toBe(true);
      expect(artifact.moduleGraph.modules.some((module) => module.endsWith("helper.ts"))).toBe(
        true,
      );
      expect(
        artifact.moduleGraph.edges.some(
          (edge) => edge.from.endsWith("entry.ts") && edge.to?.endsWith("helper.ts"),
        ),
      ).toBe(true);
    } finally {
      oracle.dispose();
    }
  });

  it("adds planner metadata to decisions", () => {
    const out = transform(
      {
        code:
          "function add(a: number, b: number) { return a + b; }\n" + "globalThis.__r = add(2, 3);",
        fileName: "planner.ts",
      },
      { createOracle: createStradaOracle, passes: [inlinePass] },
    );

    expect(evalResult(out.code)).toBe(5);
    expect(out.rounds).toBe(1);
    expect(out.decisions[0]?.planner).toMatchObject({
      round: 1,
      outcome: "applied",
    });
    expect(out.decisions[0]?.planner?.candidateId).toContain("inline:");
  });

  it("exports minimal P2 facts from proof-backed decisions", () => {
    const out = transform(
      {
        code:
          "function add(a: number, b: number) { return a + b; }\n" +
          "function nope(x: number) { globalThis.__side = x; return x; }\n" +
          "globalThis.__r = add(2, 3) + nope(1);",
        fileName: "p2-facts.ts",
      },
      { createOracle: createStradaOracle, passes: [inlinePass] },
    );

    expect(evalResult(out.code)).toBe(6);
    expect(out.p2Facts.schemaVersion).toBe(P2_FACTS_SCHEMA_VERSION);
    expect(out.p2Facts.totals.candidates).toBe(out.decisions.length);
    expect(out.p2Facts.totals.applied).toBeGreaterThan(0);
    expect(out.p2Facts.totals.skipped).toBeGreaterThan(0);
    expect(out.p2Facts.rounds[0]?.moduleGraph.root).toBe("p2-facts.ts");
    expect(out.p2Facts.rounds[0]?.timing.round).toBe(1);

    const applied = out.p2Facts.candidates.find((candidate) => candidate.status === "applied");
    expect(applied).toMatchObject({
      kind: "call-inline",
      optimization: "inline",
      round: 1,
      moduleId: "p2-facts.ts",
    });
    expect(applied?.candidateId).toContain("inline:p2-facts.ts");
    expect(applied?.originChain).toContain("p2-facts.ts");
    expect(applied?.proofStages.map((stage) => stage.stage)).toContain("inlinable");

    const skipped = out.p2Facts.candidates.find((candidate) => candidate.status === "skipped");
    expect(skipped?.blockingPredicate).toBeTruthy();
    expect(skipped?.proofStages.some((stage) => stage.result === "fail")).toBe(true);
  });

  it("inlines a pure imported project-source helper", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-inline-import-"));
    const entry = join(dir, "entry.ts");
    const helper = join(dir, "helper.ts");
    writeFileSync(helper, "export function add(a: number, b: number) { return a + b; }\n");
    const code = "import { add } from './helper';\nglobalThis.__r = add(2, 3);\n";
    writeFileSync(entry, code);

    const out = transform(
      { code, fileName: entry },
      { createOracle: createStradaOracle, passes: [inlinePass] },
    );

    expect(out.decisions.filter((decision) => decision.optimization === "inline")).toHaveLength(1);
    expect(out.decisions[0]?.status).toBe("applied");
    expect(out.decisions[0]?.proof?.stages[0]).toMatchObject({
      stage: "enumerate",
      detail: "call to a visible project-source function",
    });
    expect(out.code).toContain("2 + 3");
  });

  it("reruns a bounded fixpoint so earlier rewrites expose later same-pass rewrites", () => {
    const out = transform(
      {
        code:
          "function add(a: number, b: number) { return a + b; }\n" +
          "function twice(x: number) { return add(x, x); }\n" +
          "function f() { return twice(3); }\n" +
          "globalThis.__r = f();",
        fileName: "fixpoint.ts",
      },
      {
        createOracle: createStradaOracle,
        passes: [inlinePass],
        strategy: "fixpoint",
        maxRounds: 3,
      },
    );

    expect(evalResult(out.code)).toBe(6);
    expect(out.rounds).toBe(3);
    expect(out.decisions.some((decision) => decision.planner?.round === 2)).toBe(true);
    expect(out.decisions.some((decision) => decision.planner?.round === 3)).toBe(true);
    expect(
      out.decisions.filter((decision) => decision.status === "applied").length,
    ).toBeGreaterThan(1);
    expect(out.timings.totalMs).toBeGreaterThan(0);
    expect(out.timings.rounds.map((round) => round.round)).toEqual([1, 2, 3]);
    expect(out.timings.rounds.every((round) => round.totalMs > 0)).toBe(true);
    expect(out.p2Facts.rounds.map((round) => round.round)).toEqual([1, 2, 3]);
    expect(new Set(out.p2Facts.candidates.map((candidate) => candidate.round)).size).toBe(3);
  });
});
