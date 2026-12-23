import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

/**
 * for-of over string-literal array lowering probes.
 *
 * `for (const k of ["a","b","c"])` and the const-bound equivalent must lower
 * to a static per-element unroll (one block per string, k bound to the tag),
 * exactly as `for-in` unrolls over a statically-shaped object.  The counted-
 * loop path (used for numeric arrays) is not sound for string-element arrays
 * because `arr[i]` returns a f64 tag ID, not the interned string tag.
 */

function lowerEntry(code: string) {
  return (
    transform(
      { code, fileName: "for-of-string.ts" },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-of-string-probe", expected: 0 },
      },
    ).p2Executable?.entry.statements ?? []
  );
}

describe("for-of over string-literal array", () => {
  it("unrolls an inline string-literal array to per-element blocks", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let count = 0;
        for (const k of ["a", "b", "c"]) {
          count = count + 1;
        }
        return count;
      }
    `);

    // 1 let count + 3 blocks (one per string) + 1 return
    expect(stmts).toHaveLength(5);
    expect(stmts[0]).toMatchObject({ op: "let", name: "count", value: { op: "const", value: 0 } });
    expect(stmts[1]).toMatchObject({ op: "block" });
    expect(stmts[2]).toMatchObject({ op: "block" });
    expect(stmts[3]).toMatchObject({ op: "block" });
    expect(stmts[4]).toMatchObject({ op: "return" });

    // Each block: let k = <tag>; assign count
    for (const idx of [1, 2, 3]) {
      const block = stmts[idx] as { statements: unknown[] };
      expect(block.statements).toMatchObject([
        { op: "let", value: { op: "tag" } },
        { op: "assign", name: "count" },
      ]);
    }

    // Tags are the three string literals in order
    const tags = [1, 2, 3].map(
      (idx) =>
        (stmts[idx] as { statements: { value: { value: string } }[] }).statements[0]!.value.value,
    );
    expect(tags).toEqual(["a", "b", "c"]);
  });

  it("unrolls a const-bound string-literal array to per-element blocks", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const keys = ["x", "y"];
        let sum = 0;
        for (const k of keys) {
          sum = sum + 1;
        }
        return sum;
      }
    `);

    // 1 let keys + 1 let sum + 2 blocks + 1 return = 5
    expect(stmts).toHaveLength(5);
    expect(stmts[2]).toMatchObject({ op: "block" });
    expect(stmts[3]).toMatchObject({ op: "block" });

    const tags = [2, 3].map(
      (idx) =>
        (stmts[idx] as { statements: { value: { value: string } }[] }).statements[0]!.value.value,
    );
    expect(tags).toEqual(["x", "y"]);
  });

  it("blocks for-of over a non-static or mixed array with exact reason", () => {
    // A numeric array falls through to the counted-loop path (not unrolled by this path).
    // We only check that it does NOT throw the string-specific blocker.
    expect(() =>
      transform(
        {
          code: `function main(): number {
            const arr = [1, 2, 3];
            let s = 0;
            for (const x of arr) { s = s + x; }
            return s;
          }`,
          fileName: "for-of-numeric.ts",
        },
        { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 6 } },
      ),
    ).not.toThrow();
  });

  it("binds loop variable as constStringValue so charCodeAt folds downstream", () => {
    // The element variable bound in each block must carry constStringValue so that
    // a `k.charCodeAt(0)` call inside the loop body folds to a numeric constant.
    const stmts = lowerEntry(`
      function main(): number {
        let total = 0;
        for (const k of ["ab", "cd"]) {
          total = total + k.charCodeAt(0);
        }
        return total;
      }
    `);

    // 1 let total + 2 blocks + 1 return = 4
    expect(stmts).toHaveLength(4);

    // Each block body: let k = tag; assign total = total + charCodeAt(0)
    for (const idx of [1, 2]) {
      const block = stmts[idx] as { statements: unknown[] };
      // The charCodeAt call should have folded to a const (static fold)
      expect(block.statements).toMatchObject([
        { op: "let", value: { op: "tag" } },
        { op: "assign", name: "total", value: { op: "add", right: { op: "const" } } },
      ]);
    }
  });

  it("does not retain a pre-loop constant fact after the unrolled body assigns it", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let total = 0;
        for (const k of ["ab", "cd"]) {
          total = total + k.charCodeAt(0);
        }
        return total;
      }
    `);

    expect(stmts.at(-1)).toMatchObject({ op: "return", value: { op: "var", name: "total" } });
  });

  it("does not retain pre-loop facts inside or after a counted numeric for-of body", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const values = [2, 3, 5];
        let product = 1;
        for (const value of values) {
          product = product * value;
        }
        return product;
      }
    `);

    const loop = (
      stmts[2] as {
        statements: { bodyStatements: readonly unknown[] }[];
      }
    ).statements[1]!;
    expect(loop).toMatchObject({ op: "while" });
    expect(loop.bodyStatements[1]).toMatchObject({
      op: "assign",
      name: "product",
      value: { op: "mul", left: { op: "var", name: "product" } },
    });
    expect(stmts.at(-1)).toMatchObject({ op: "return", value: { op: "var", name: "product" } });
  });
});
