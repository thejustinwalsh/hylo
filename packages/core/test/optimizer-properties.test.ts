import { createStradaOracle } from "@hylo/oracle-strada";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Pass } from "../src/pass.ts";
import { loopUnrollPass } from "../src/passes/loop-unroll.ts";
import { simplifyPass } from "../src/passes/simplify.ts";
import { transform } from "../src/transform.ts";

// Run both sides on Node. Keep IEEE-754 values intact through comparison.
function compare(body: string, pass: Pass) {
  const code = "function probe() { " + body + " }";
  const evaluate = (source: string) =>
    new Function('"use strict";' + source + "\nreturn probe();")();
  const expected = evaluate(code);
  const result = transform(
    { code, fileName: "probe.ts" },
    { createOracle: createStradaOracle, passes: [pass] },
  );
  expect(evaluate(result.code)).toStrictEqual(expected);
  return result;
}

describe("numeric substitution", () => {
  it("preserves signed differences inside larger expressions", () => {
    fc.assert(
      fc.property(fc.nat(1024), fc.nat(1024), (a, b) => {
        const { decisions } = compare(`return (${a} - ${b}) ** 3;`, simplifyPass);
        expect(decisions).toMatchObject([
          {
            optimization: "constant-fold",
            status: "applied",
            evidence: { kind: "numeric-arithmetic", operator: "-", value: a - b },
            proof: {
              stages: [
                { stage: "enumerate", result: "pass" },
                { stage: "literal-fold", result: "pass" },
              ],
            },
          },
        ]);
      }),
      {
        seed: 417,
        numRuns: 30,
        examples: [
          [0, 1],
          [1, 1],
          [1, 0],
        ],
      },
    );
  });

  it("preserves index values and checks the unroll boundary on both comparison operators", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -12, max: 12 }),
        fc.integer({ min: -1, max: 10 }),
        fc.boolean(),
        (start, width, inclusive) => {
          const init = Object.is(start, -0) ? "-0" : String(start);
          const bound = start + width;
          const { decisions, code } = compare(
            `
        const trace = [];
        for (let i = ${init}; i ${inclusive ? "<=" : "<"} ${bound}; ++i) {
          trace.push({i}, 1 / i, i ** 2);
        }
        return trace;
      `,
            loopUnrollPass,
          );
          const count = Math.max(0, width + Number(inclusive));
          const applied = count <= 8;
          expect(decisions).toHaveLength(1);
          const [decision] = decisions;
          expect(decision?.status).toBe(applied ? "applied" : "skipped");
          expect(decision?.proof?.stages.at(-1)).toMatchObject({
            stage: "unrollable",
            result: applied ? "pass" : "fail",
          });
          expect(code.includes("for (")).toBe(!applied);
          if (applied) expect(decision?.evidence).toMatchObject({ tripCount: count });
          else expect(decision?.proof?.blockingPredicate).toContain("exceeds the unroll limit");
        },
      ),
      {
        seed: 418,
        numRuns: 42,
        examples: [
          [-0, 1, false],
          [-2, 8, false],
          [-2, 8, true],
          [2, -1, false],
        ],
      },
    );
  });

  it("keeps counter writes in the original loop, including nested destructuring", () => {
    for (const assignment of [
      "[i] = [2]",
      "({i} = {i: 2})",
      "({item: [i]} = {item:[2]})",
      "(i)++",
      "for (i of [2]) {}",
    ]) {
      const { decisions } = compare(
        `const trace = []; for(let i=0; i<2; i++) { ${assignment}; trace.push(i) } return trace;`,
        loopUnrollPass,
      );
      expect(decisions[0]?.proof?.blockingPredicate).toContain("reassigns the index");
    }
  });

  it("preserves loop bindings read through a direct eval", () => {
    const { decisions } = compare(
      "const trace=[]; for(let i=0;i<2;i++) trace.push((eval)('i')); return trace;",
      loopUnrollPass,
    );
    // The file is not handed to any pass: see the gate in emit.ts.
    expect(decisions.map((decision) => decision.optimization)).toEqual(["safety-gate"]);
    expect(decisions[0]?.reason).toContain("direct eval");
  });

  it("keeps counters whose unit increments can round", () => {
    // Both loops terminate. Do not execute the non-progressing inclusive variant.
    for (const [start, bound] of [
      ["9007199254740991", "9007199254740992"],
      ["9007199254740992", "9007199254740991"],
    ]) {
      const { decisions } = compare(
        `let total=0; for(let i=${start}; i<${bound}; i++) { total++ } return total;`,
        loopUnrollPass,
      );
      expect(decisions[0]?.proof?.blockingPredicate).toContain("safe integer range");
    }
  });
});

describe("immediate property reads", () => {
  it("keeps implicit conversions in unused declarations and unselected fields", () => {
    const { decisions } = compare(
      `
      const trace = [];
      const x = { valueOf() { trace.push("coerce"); return 2; } };
      const dead = x + 1;
      const selected = ({ keep: 7, unused: -x }).keep;
      return [selected, trace];
    `,
      simplifyPass,
    );
    expect(decisions).toHaveLength(0);
  });

  it("preserves exceptions when arithmetic would mix BigInt with a number", () => {
    compare("try { const dead = 1n + 1; } catch (e) { return e.name; } return 'ok';", simplifyPass);
  });

  it("evaluates computed keys and their coercions even on a discarded object", () => {
    const { decisions } = compare(
      `
      let hits = 0;
      const key = { [Symbol.toPrimitive]() { hits += 10; return "k"; } };
      const unused = { [++hits]: 1, [key]: 2 };
      return hits;
    `,
      simplifyPass,
    );
    expect(decisions.some((d) => d.optimization === "dead-code-elimination")).toBe(false);
  });
  it("retains shorthand bindings through dead code elimination and folds a value read", () => {
    const { decisions } = compare("const x = 1; return [{x}, ({x}).x];", simplifyPass);
    expect(decisions).toMatchObject([
      { optimization: "return-local-scalarization", status: "applied" },
    ]);
  });

  it.each([
    "let x = 3; ({value:x}).value = 5; return x;",
    "let x = 3; ({value:x}).value++; return x;",
    "let x = 3; [({value:x}).value] = [5]; return x;",
    "let x = 3; return delete ({value:x}).value;",
    "function get() {return this.x} return (({x:42,get}).get)();",
    "function get() {return this.x} return ({x:42,get}).get?.();",
    "function get() {return this.x} return ({x:42,get}).get`text`;",
    "return ({__proto__:1}).__proto__ === Object.prototype;",
    "return ({value: function(){}}).value.name;",
    "return ({value: (()=>1)}).value.name;",
    "return ({value: class {}}).value.name;",
    "try { return typeof ({x:missing}).x; } catch(e) { return e.name; }",
  ])("preserves the observable reference or inferred name in %s", (body) => {
    const { decisions } = compare(body, simplifyPass);
    expect(
      decisions.some(
        (d) => d.optimization === "return-local-scalarization" && d.status === "applied",
      ),
    ).toBe(false);
  });
});
