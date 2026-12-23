import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

/**
 * Strict-equality (`===` / `!==`) lowering correctness probes.
 *
 * JS strict equality is type-sensitive: `false === 0` is `false` because
 * boolean !== number. The native backend stores everything as f64, so a blind
 * `fcmp oeq 0.0, 0.0` produces the wrong answer for cross-type comparisons.
 *
 * Three cases:
 *   1. Same primitive kind (number === number) → value comparison (eq / ne op).
 *   2. Different primitive kinds (boolean vs. number) → fold to const false / true.
 *   3. Unknown / un-provable kind (function return, any) → honest block.
 */

function lowerEntry(code: string) {
  return (
    transform(
      { code, fileName: "strict-eq.ts" },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "strict-eq-probe", expected: 0 },
      },
    ).p2Executable?.entry.statements ?? []
  );
}

describe("strict-equality lowering — three-case static dialectic", () => {
  // Case 1: same primitive kind (number === number) → static fold when known.
  it("folds known number === number", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let a: number = 5;
        let b: number = 3;
        const r = a === b;
        return r ? 1 : 0;
      }
    `);
    // Find the const-let for r
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toBeDefined();
    expect(letR).toMatchObject({ op: "let", value: { op: "const", value: 0 } });
  });

  it("folds known number !== number", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let a: number = 7;
        let b: number = 2;
        const r = a !== b;
        return r ? 1 : 0;
      }
    `);
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toBeDefined();
    expect(letR).toMatchObject({ op: "let", value: { op: "const", value: 1 } });
  });

  // Case 2: provably DIFFERENT primitive kinds → fold to constant false (===) / true (!==)
  it("folds (comparison-result) === (numeric-var) to const 0 (cross-type always false)", () => {
    // (a > b) produces boolean; c is a numeric local — boolean === number → false
    const stmts = lowerEntry(`
      function main(): number {
        let a: number = 5;
        let b: number = 3;
        let c: number = 1;
        const r = (a > b) === c;
        return r ? 1 : 0;
      }
    `);
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toBeDefined();
    // Must fold to const 0 (false), not an eq value compare.
    expect(letR).toMatchObject({ op: "let", value: { op: "const", value: 0 } });
  });

  it("folds (numeric-var) !== (comparison-result) to const 1 (cross-type always true)", () => {
    // c is numeric; (a < b) is boolean — number !== boolean → true
    const stmts = lowerEntry(`
      function main(): number {
        let a: number = 5;
        let b: number = 3;
        let c: number = 2;
        const r = c !== (a < b);
        return r ? 1 : 0;
      }
    `);
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toBeDefined();
    // Must fold to const 1 (true), not a ne value compare.
    expect(letR).toMatchObject({ op: "let", value: { op: "const", value: 1 } });
  });

  it("classifies boolean native intrinsics before strict equality lowering", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let z: number = 0;
        const nanCheck = isNaN(z / z) !== true;
        const finiteCheck = Number.isFinite(1) === true;
        return (nanCheck ? 100 : 1) + (finiteCheck ? 2 : 100);
      }
    `);
    const serialized = JSON.stringify(stmts);
    expect(serialized).toContain('"intrinsic":"global-is-nan"');
    expect(serialized).toContain('"intrinsic":"number-is-finite"');
    expect(serialized).not.toContain('"intrinsic":"dyn-strict-ne"');
    expect(serialized).not.toContain('"intrinsic":"dyn-strict-eq"');
  });

  it("lowers primitive loose inequality for boolean native intrinsics", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let z: number = 0;
        const nanCheck = isNaN(-z / z) != true;
        return nanCheck ? 100 : 1;
      }
    `);
    const serialized = JSON.stringify(stmts);
    const letNanCheck = stmts.find(
      (s: { op: string; name?: string }) => s.op === "let" && s.name === "nanCheck",
    );
    expect(letNanCheck).toMatchObject({
      op: "let",
      value: { op: "ne", left: { op: "intrinsic", intrinsic: "global-is-nan" } },
    });
    expect(serialized).not.toContain("dyn-strict");
    expect(serialized).not.toContain("dyn-add");
  });

  it("blocks loose equality on unknown operands until the central S3 substrate exists", () => {
    expect(() =>
      lowerEntry(`
        function helper(): number { return 1; }
        function main(): number {
          return helper() != true ? 1 : 0;
        }
      `),
    ).toThrow(/loose-equality-operand-not-supported/);
  });

  it("folds boolean-typed-var === number-typed-var to const 0 (seed-39 regression)", () => {
    // Mirrors the helper0 pattern from fuzz seed 39:
    //   (p1 === v0) is boolean; (p1 ? v0 : p1) is number (both ternary branches are number).
    //   Their === must fold to false, not a blind f64 comparison.
    const stmts = lowerEntry(`
      function main(): number {
        let p1: number = 3;
        let v0: number = 7;
        // boolExpr: boolean; numExpr: number (both ternary branches numeric)
        const boolExpr = p1 === v0;
        const numExpr = p1 ? v0 : p1;
        const r = boolExpr === numExpr;
        return r ? 1 : 0;
      }
    `);
    // boolExpr is statically known false (3 !== 7).
    const letBool = stmts.find(
      (s: { op: string; name?: string }) => s.op === "let" && s.name === "boolExpr",
    );
    expect(letBool).toMatchObject({ value: { op: "const", value: 0 } });

    // r is boolean === number → cross-type fold to const 0.
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toBeDefined();
    expect(letR).toMatchObject({ op: "let", value: { op: "const", value: 0 } });
  });

  it("folds static string concatenation before strict equality", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const same = "1" + 1 + 1 === ("1" + 1) + 1;
        const different = ("1" + 1) + 1 === "1" + (1 + 1);
        return same && !different ? 1 : 0;
      }
    `);

    const same = stmts.find(
      (s: { op: string; name?: string }) => s.op === "let" && s.name === "same",
    );
    const different = stmts.find(
      (s: { op: string; name?: string }) => s.op === "let" && s.name === "different",
    );

    expect(same).toMatchObject({ op: "let", value: { op: "const", value: 1 } });
    expect(different).toMatchObject({ op: "let", value: { op: "const", value: 0 } });
  });

  it("blocks dynamic string concatenation instead of lowering it as numeric addition", () => {
    expect(() =>
      lowerEntry(`
        function main(): number {
          function source(): number { return 7; }
          const prefix = "id";
          const dynamic = prefix + source();
          return dynamic === "id7" ? 1 : 0;
        }
      `),
    ).toThrow(/string-addition-dynamic-not-supported/);
  });

  // Case 3: boolean vs unknown → dynamic strict runtime route.
  it("routes boolean === unknown to runtime strict-equality intrinsic", () => {
    // A call expression returns unknown kind; comparing it with a proven-boolean
    // expression must go through dynamic strict-equality instead of static-folding.
    const stmts = lowerEntry(`
      function helper(): boolean { return true; }
      function main(): number {
        let a: number = 5;
        let b: number = 3;
        // boolExpr is boolean; helper() is unknown-kinded to the static oracle.
        const boolExpr = a > b;
        const r = boolExpr === helper();
        return r ? 1 : 0;
      }
    `);
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toMatchObject({
      op: "let",
      value: { op: "intrinsic", intrinsic: "dyn-strict-eq" },
    });
  });

  it("routes boolean !== unknown to runtime strict-inequality intrinsic", () => {
    const stmts = lowerEntry(`
      function helper(): number { return 1; }
      function main(): number {
        let a: number = 5;
        let b: number = 3;
        const boolExpr = a > b;
        const r = boolExpr !== helper();
        return r ? 1 : 0;
      }
    `);
    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toMatchObject({
      op: "let",
      value: { op: "intrinsic", intrinsic: "dyn-strict-ne" },
    });
  });

  it("keeps a generic catch payload out of Binary equality and boxes its string peer", () => {
    const stmts = lowerEntry(`
      function main(): number {
        try {
          1 - {
            valueOf: function() { throw "error"; },
            toString: function() { return 1; },
          };
        } catch (e) {
          return e === "error" ? 1 : 0;
        }
        return 0;
      }
    `);

    const tryCatch = stmts.find((s: { op: string }) => s.op === "try-catch");
    expect(tryCatch).toMatchObject({
      op: "try-catch",
      tryBody: [
        {
          op: "throw",
          value: { op: "intrinsic", intrinsic: "dyn-box-tag" },
        },
      ],
      catchBody: [
        {
          op: "return",
          value: {
            op: "conditional",
            condition: {
              op: "intrinsic",
              intrinsic: "dyn-strict-eq",
              args: [
                { op: "intrinsic", intrinsic: "dyn-assume-hylo" },
                { op: "intrinsic", intrinsic: "dyn-box-tag" },
              ],
            },
          },
        },
      ],
    });
  });

  it("routes dynamic addition results through dynamic strict inequality", () => {
    const stmts = lowerEntry(`
      function main(): number {
        var objectx = new Object();
        var objecty = new Object();
        objectx.prop = 1;
        objecty.prop = 1;
        const r = objectx.prop + objecty.prop !== 2;
        return r ? 1 : 0;
      }
    `);

    const letR = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "r");
    expect(letR).toMatchObject({
      op: "let",
      value: {
        op: "intrinsic",
        intrinsic: "dyn-strict-ne",
        args: [
          { op: "intrinsic", intrinsic: "dyn-add" },
          { op: "intrinsic", intrinsic: "dyn-box-number", args: [{ op: "const", value: 2 }] },
        ],
      },
    });
  });
});
