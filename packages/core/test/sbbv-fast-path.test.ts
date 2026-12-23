import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

type IrNode = Record<string, unknown>;

function visit(node: unknown, visitNode: (node: IrNode) => void): void {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) visit(item, visitNode);
    return;
  }
  const record = node as IrNode;
  visitNode(record);
  for (const value of Object.values(record)) visit(value, visitNode);
}

describe("SBBV stratum-1 negative fast-path gate", () => {
  it("honours a configured version budget, not just the compiled-in default", () => {
    // The cap was previously the compiled-in default no matter what config said,
    // so "the budget is configurable" was plumbing nobody had exercised. Four
    // specializable loops with an explicit budget of one: exactly one guard.
    const loop = (index: number) => `
      const bag${index}: Record<string, number> = {};
      bag${index}["k"] = ${index + 1};
      const v${index} = bag${index}["k"];
      for (let i = 0; i < 4; i++) {
        total += v${index};
      }
    `;
    const guardsFor = (sbbvVersionBudget: number): number => {
      const out = transform(
        {
          code: `
            function main(): number {
              let total = 0;
              ${[0, 1, 2, 3].map(loop).join("\n")}
              return total;
            }
          `,
          fileName: "sbbv-configured-budget.ts",
        },
        {
          createOracle: createStradaOracle,
          config: { sbbvVersionBudget },
          p2Executable: { name: "sbbv-configured-budget", expected: 40 },
        },
      );
      let guards = 0;
      visit(out.p2Executable, (node) => {
        if ((node as { intrinsic?: unknown }).intrinsic === "dyn-typeof") guards += 1;
      });
      return guards;
    };

    expect(guardsFor(1)).toBe(1);
    expect(guardsFor(2)).toBe(2);
  });

  it("boxes a loop-carried local on the entry edge so both merge edges agree", () => {
    // SBBV increment two. `v` is a raw f64 on the zero-iteration path and a boxed
    // HyloValue on every other path, so the comparison after the loop used to be
    // refused with "passes a HyloValue to op Binary::Equal". Boxing on the ENTRY
    // edge — before the loop, where the path is still known — makes both edges
    // agree with no runtime test and no guard from the budget.
    //
    // Native values are verified separately: the shape below returns 1, and so does
    // the same program with a loop that provably never runs. Value correctness is
    // not checked by transform().
    const out = transform(
      {
        code: `
          function main(): number {
            const bag: Record<string, number> = {};
            bag["k"] = 7;
            let v = 0;
            for (let i = 0; i < 1; i += 1) {
              v = bag["k"];
            }
            return v === 7 ? 1 : 0;
          }
        `,
        fileName: "sbbv-loop-carried-join.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sbbv-loop-carried-join", expected: 1 },
      },
    );

    // The box sits before the loop, not inside it: a conversion on the entry edge
    // runs once, and putting it in the body would miss the zero-iteration path.
    // The initializer's block wraps both, so flatten before comparing order.
    const ordered: string[] = [];
    const walkOrdered = (nodes: readonly IrNode[]): void => {
      for (const node of nodes) {
        if (node.op === "block") {
          walkOrdered((node.statements ?? []) as IrNode[]);
          continue;
        }
        if (node.op === "while") {
          ordered.push("loop");
          continue;
        }
        if (
          node.op === "assign" &&
          node.name === "v" &&
          JSON.stringify(node.value).includes("dyn-box-number")
        ) {
          ordered.push("box");
        }
      }
    };
    walkOrdered((out.p2Executable?.entry.statements ?? []) as unknown as IrNode[]);
    expect(ordered).toContain("box");
    expect(ordered).toContain("loop");
    expect(ordered.indexOf("box")).toBeLessThan(ordered.indexOf("loop"));

    // And the comparison after the loop went dynamic rather than being refused.
    let dynEq = 0;
    visit(out.p2Executable, (node) => {
      if ((node as { intrinsic?: unknown }).intrinsic === "dyn-strict-eq") dynEq += 1;
    });
    expect(dynEq).toBeGreaterThan(0);
  });

  it("stops specializing at the version budget and emits the generic loop", () => {
    // The budget must actually bind, or "the budget is wired" is an unverified
    // claim. Four specializable loops against a cap of three: exactly three
    // guards are emitted and the fourth loop stays generic. At the cap the
    // lowering emits correct-but-unspecialized code; it never refuses.
    const loop = (index: number) => `
      const bag${index}: Record<string, number> = {};
      bag${index}["k"] = ${index + 1};
      const v${index} = bag${index}["k"];
      for (let i = 0; i < 4; i++) {
        total += v${index};
      }
    `;
    const out = transform(
      {
        code: `
          function main(): number {
            let total = 0;
            ${[0, 1, 2, 3].map(loop).join("\n")}
            return total;
          }
        `,
        fileName: "sbbv-version-budget.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sbbv-version-budget", expected: 40 },
      },
    );

    let guards = 0;
    visit(out.p2Executable, (node) => {
      if ((node as { intrinsic?: unknown }).intrinsic === "dyn-typeof") guards += 1;
    });
    expect(guards).toBe(3);
  });

  it("guards a loop-invariant HyloValue local once instead of converting per iteration", () => {
    // SBBV increment one. `v` is loop-invariant and cannot change, yet the loop
    // body converted it on every iteration. One guard at the loop header proving
    // the number lane removes the whole per-iteration cost.
    //
    // Count inside the LOOP BODY only. A hoisted guard legitimately carries one
    // conversion at the header, and counting function-wide would make a working
    // fix look like a failure.
    const out = transform(
      {
        code: `
          function main(): number {
            const bag: Record<string, number> = {};
            bag["k"] = 3;
            const v = bag["k"];
            let total = 0;
            for (let i = 0; i < 8; i++) {
              total += v;
            }
            return total;
          }
        `,
        fileName: "sbbv-loop-invariant-convert.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sbbv-loop-invariant-convert", expected: 24 },
      },
    );

    const bodies: string[] = [];
    visit(out.p2Executable, (node) => {
      const record = node as { op?: unknown; bodyStatements?: unknown };
      if (record.op === "while" && record.bodyStatements !== undefined) {
        bodies.push(JSON.stringify(record.bodyStatements));
      }
    });
    expect(bodies.length).toBeGreaterThan(0);

    const specialized = bodies.filter((body) => !body.includes("dyn-to-number"));
    expect(specialized.length).toBeGreaterThan(0);

    // The guard itself is hoisted out of the loop, so it appears once in the
    // function and never inside a specialized body.
    expect(JSON.stringify(out.p2Executable)).toContain('"intrinsic":"dyn-typeof"');
  });

  it("keeps a proven-static numeric loop free of dynamic calls, tags, and loop guards", () => {
    const out = transform(
      {
        code: `
          function kernel(limit: number): number {
            let total = 0;
            for (let i = 0; i < limit; i++) {
              total += i * 3 + 1;
            }
            return total;
          }

          function main(): number {
            const staticRecord = { width: 3 };
            return Object.hasOwn(staticRecord, "width") ? kernel(12) : -1;
          }
        `,
        fileName: "sbbv-stratum-1-static-loop.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sbbv-stratum-1-static-loop", expected: 210 },
      },
    );

    const forbidden: string[] = [];
    visit(out.p2Executable, (node) => {
      if (node.op === "intrinsic" && typeof node.intrinsic === "string") {
        if (node.intrinsic.startsWith("dyn-")) forbidden.push(node.intrinsic);
      }
      if (node.op === "tag") forbidden.push("tag");
      if (node.op === "while") {
        const condition = JSON.stringify(node.condition);
        if (condition.includes("dyn-")) forbidden.push("dynamic-loop-guard");
      }
    });

    expect(forbidden).toEqual([]);
  });
});
