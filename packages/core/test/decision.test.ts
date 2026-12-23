import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { Pass } from "../src/pass.ts";
import { recordDecision, siteOf } from "../src/artifact.ts";
import { transform } from "../src/transform.ts";

// A pass that records one decision per function declaration it sees. It changes
// no code; it only proves the decision-record seam carries through the pipeline.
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

describe("decision records", () => {
  it("flow from a pass out through transform", () => {
    const out = transform(
      {
        code: "function a() {}\nfunction b() {}\nglobalThis.x = 1;",
        fileName: "d.ts",
      },
      { createOracle: createStradaOracle, passes: [probePass] },
    );

    expect(out.decisions.length).toBe(2);
    const first = out.decisions[0];
    expect(first?.optimization).toBe("probe");
    expect(first?.status).toBe("skipped");
    expect(first?.site.fileName).toBe("d.ts");
    expect(first?.site.end).toBeGreaterThan(first?.site.pos ?? 0);
  });

  it("are empty for the default identity pipeline", () => {
    const out = transform(
      { code: "function a() {}", fileName: "d.ts" },
      { createOracle: createStradaOracle },
    );
    expect(out.decisions).toEqual([]);
  });
});
