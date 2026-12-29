import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { numericLoopVersioningPass, type Pass } from "../src/index.ts";
import { differential } from "./differential.ts";

const kernel = `
function kernel(limit, scale, seed) {
  let sum = seed;
  for (let i = 0; i < limit; i++) sum += i * scale + i * scale * scale + 7;
  return sum;
}
`;

describe("numeric loop versioning for Static Hermes", () => {
  it("guards local Numbers and preserves arithmetic including signed zero and NaN", () => {
    const { result, applied, actual } = differential(
      kernel +
        `function probe() {
        return [
          kernel(2.25, -3.5, 0.125), kernel(10, 0.2, 0), kernel(2, Infinity, 0),
          kernel(NaN, NaN, -0), kernel(-0, 4, -0), kernel(0, 4, -0),
          kernel(3, 1e41, 1e-126), kernel(-1, 1, Infinity),
        ];
      }`,
      [numericLoopVersioningPass],
      { fileName: "probe.js" },
    );
    expect(applied).toEqual(["numeric-loop-versioning"]);
    expect(actual).toMatchObject({
      value: [47.375, 80.79999999999998, NaN, -0, -0, -0, 3e82, Infinity],
    });
    expect(result.code).toMatch(
      /if \(typeof sum === "number".*typeof limit === "number".*typeof scale === "number"/,
    );
    expect(result.code).toMatch(/const _hyloNumber_\d+ = \+limit, _hyloNumber_\d+ = \+scale;/);
    expect(result.code).toMatch(/else \{\s*for \(let i = 0; i < limit; i\+\+\)/);
    expect(result.map).toContain('"probe.js"');
    expect(result.decisions[0]?.proof?.stages.map(({ stage }) => stage)).toContain(
      "numeric-version",
    );
  });

  it("preserves coercion order, repeated effects and exception behavior in fallback", () => {
    const { applied } = differential(
      kernel +
        `function probe() {
        const events = [];
        const limit = { valueOf() { events.push("limit"); return 3; } };
        const scale = { [Symbol.toPrimitive]() { events.push("scale"); return 2; } };
        const seed = { valueOf() { events.push("seed"); return ""; } };
        function outcome(fn) { try { return fn(); } catch (e) { return e.name; } }
        return [
          kernel(limit, scale, seed),
          kernel("2", "3", "seed"),
          kernel(0, Symbol(), seed) === seed,
          outcome(() => kernel(1, 2n, 0)),
          outcome(() => kernel(Symbol(), 2, 0)), events,
        ];
      }`,
      [numericLoopVersioningPass],
      { fileName: "probe.js" },
    );
    expect(applied).toHaveLength(1);
  });

  it.each([
    ["index or locals mutate through the step", "sum += i++ * scale"],
    ["function calls may observe or mutate the accumulator", "sum += probeValue(i)"],
    ["property reads may coerce or call a getter", "sum += scale.bound * i"],
    ["captured values are not local", "sum += outside * i"],
    ["string literals are generic", "sum += 'x'"],
  ])("does not version when %s", (_, update) => {
    const { applied, result } = differential(
      kernel.replace("sum += i * scale + i * scale * scale + 7", update) +
        `
      const outside = 3;
      function probeValue(i) { return i; }
      function probe() { return kernel(2, { bound: 2 }, 1); }
    `,
      [numericLoopVersioningPass],
      { fileName: "probe.js" },
    );
    expect(applied).toHaveLength(0);
    expect(
      result.decisions.some(({ proof }) => proof?.blockingPredicate?.includes("loop update")),
    ).toBe(true);
  });

  it("keeps the per-function version budget and leaves no-transform functions alone", () => {
    const loops = Array.from(
      { length: 4 },
      (_, index) => `let sum${index} = 0; for (let i = 0; i < n; i++) sum${index} += i;`,
    ).join("\n");
    const code = `
      /** @hylo no-transform */
      ${kernel.trimStart()}
      function probe(n = 5) { ${loops} return sum0 + sum1 + sum2 + sum3 + kernel(n, 1, 0); }
    `;
    const { applied, result } = differential(code, [numericLoopVersioningPass], {
      strategy: "fixpoint",
    });
    expect(applied).toHaveLength(3);
    expect(result.decisions.some(({ reason }) => reason.includes("version budget"))).toBe(true);
    expect(result.code).toMatch(/function kernel\([^)]*\) \{\s*let sum = seed;\s*for/);
  });

  it("keeps generated Number names distinct from bindings with the same spelling", () => {
    const { applied, actual } = differential(
      `function kernel(_hyloNumber_1, _hyloNumber_2, _hyloSum_1) {
        let sum = _hyloSum_1;
        for (let _hyloSum_2 = 0; _hyloSum_2 < _hyloNumber_1; _hyloSum_2++)
          sum += _hyloNumber_2 * _hyloSum_2;
        return sum;
      }
      function probe() { return [kernel(5, 3, 2), kernel("5", 3, "sum")]; }`,
      [numericLoopVersioningPass],
    );
    expect(applied).toHaveLength(1);
    expect(actual).toEqual({ value: [32, "sum036912"] });
  });

  it("caps the number of guarded inputs and the size of the cloned arithmetic", () => {
    const arithmetic = Array.from({ length: 20 }, () => "factor * i").join(" + ");
    const source = `
      function wide(n, a, b, c) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += a * b * c * i;
        return sum;
      }
      function large(n, factor) {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += ${arithmetic};
        return sum;
      }
      function probe() { return [wide(2, 3, 4, 5), large(2, 3)]; }
    `;
    const { applied, result } = differential(source, [numericLoopVersioningPass]);
    expect(applied).toHaveLength(0);
    expect(result.decisions.map(({ reason }) => reason)).toEqual([
      "loop exceeds the numeric version code-size budget",
      "loop exceeds the numeric version code-size budget",
    ]);
  });

  it("does not trust stale symbol information after an earlier transformer edits a loop", () => {
    const changeStep: Pass = {
      name: "test-change-step",
      transformer: () => (context) => (source) => {
        const visit: ts.Visitor = (node) => {
          if (ts.isForStatement(node) && ts.isPostfixUnaryExpression(node.incrementor!)) {
            const { factory } = context;
            return factory.updateForStatement(
              node,
              node.initializer,
              node.condition,
              factory.createBinaryExpression(
                node.incrementor.operand,
                ts.SyntaxKind.PlusEqualsToken,
                factory.createNumericLiteral(2),
              ),
              node.statement,
            );
          }
          return ts.visitEachChild(node, visit, context);
        };
        return ts.visitEachChild(source, visit, context);
      },
    };
    const { result, applied } = differential(
      kernel + "function probe() { return kernel(0, 1, 0); }",
      [changeStep, numericLoopVersioningPass],
    );
    expect(applied).toHaveLength(0);
    expect(result.code).toContain("i += 2");
  });
});
