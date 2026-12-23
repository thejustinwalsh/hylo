import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { rollup } from "rollup";
import type { DecisionRecord, P2FactExport, Pass } from "@hylo/core";
import { recordDecision, siteOf } from "@hylo/core";
import { hylo } from "../src/index.ts";

const probePass: Pass = {
  name: "probe",
  transformer: (artifact) => () => (sourceFile) => {
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node)) {
        recordDecision(artifact, {
          site: siteOf(node),
          optimization: "probe",
          status: "skipped",
          reason: "demonstration only",
        });
      }
      node.forEachChild(visit);
    };
    sourceFile.forEachChild(visit);
    return sourceFile;
  },
};

describe("hylo() decision sink", () => {
  it("forwards decisions and P2 facts during the build", async () => {
    const collected: { file: string; decisions: readonly DecisionRecord[] }[] = [];
    const facts: { file: string; facts: P2FactExport }[] = [];
    const virtualId = "\0entry.ts";
    const bundle = await rollup({
      input: "entry.ts",
      plugins: [
        {
          name: "virtual",
          resolveId: (id) => (id === "entry.ts" ? virtualId : null),
          load: (id) =>
            id === virtualId ? "function compute() { return 1; }\nglobalThis.x = compute();" : null,
        },
        hylo({
          passes: [probePass],
          onDecisions: (file, decisions) => collected.push({ file, decisions }),
          onP2Facts: (file, p2Facts) => facts.push({ file, facts: p2Facts }),
        }),
      ],
    });
    await bundle.generate({ format: "iife" });
    await bundle.close();

    expect(collected.length).toBe(1);
    expect(collected[0]?.decisions.length).toBe(1);
    expect(collected[0]?.decisions[0]?.optimization).toBe("probe");
    expect(facts.length).toBe(1);
    expect(facts[0]?.file).toBe(collected[0]?.file);
    expect(facts[0]?.facts.candidates[0]?.optimization).toBe("probe");
  });
});
