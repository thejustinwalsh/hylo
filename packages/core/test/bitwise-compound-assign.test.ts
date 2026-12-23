// packages/core/test/bitwise-compound-assign.test.ts
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

/**
 * Compound bitwise assignment lowering probes.
 *
 * JS compound assignment `a OP= b` desugars to `a = ToInt32(a) OP ToInt32(b)`.
 * These operators — ^=, &=, |=, <<=, >>=, >>>= — must lower by reusing the
 * same bitwise binary-expression path that handles standalone `a ^ b`, which
 * already applies the ToInt32 coercion and the non-negative-integer fast path.
 *
 * Local targets (identifier), field targets (obj.field), and both proven and
 * unproven integer operands all need coverage.
 */

function lowerEntry(code: string) {
  return (
    transform(
      { code, fileName: "bitwise-compound.ts" },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "bitwise-compound-probe", expected: 0 },
      },
    ).p2Executable?.entry.statements ?? []
  );
}

describe("compound bitwise assignment lowering", () => {
  // ---- local targets --------------------------------------------------------

  it("lowers x ^= y to assign(bit-xor) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0xff;
        let y = 0x0f;
        x ^= y;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/bit-xor/) },
    });
  });

  it("lowers x &= y to assign(bit-and) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0xf0;
        let y = 0x3c;
        x &= y;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/bit-and/) },
    });
  });

  it("lowers x |= y to assign(bit-or) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0xa0;
        let y = 0x0b;
        x |= y;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/bit-or/) },
    });
  });

  it("lowers x <<= n to assign(left-shift) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 1;
        let n = 3;
        x <<= n;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/left-shift/) },
    });
  });

  it("lowers x >>= n to assign(signed-right-shift) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0x80;
        let n = 2;
        x >>= n;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/signed-right-shift/) },
    });
  });

  it("lowers x >>>= n to assign(unsigned-right-shift) for local targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0x80000000;
        let n = 1;
        x >>>= n;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: expect.stringMatching(/unsigned-right-shift/) },
    });
  });

  // ---- field targets --------------------------------------------------------

  it("lowers obj.f ^= x to assign-field(bit-xor) for property targets", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const obj = { value: 42 };
        let x = 7;
        obj.value ^= x;
        return obj.value;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; field?: string }) => s.op === "assign-field" && s.field === "value",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign-field",
      field: "value",
      value: { op: expect.stringMatching(/bit-xor/) },
    });
  });

  // ---- non-negative integer fast path ----------------------------------------
  //
  // The fast path (positive-int-bit-xor etc.) requires BOTH operands to satisfy
  // isNonNegativeIntegerExpressionOrConstant. A { op: "var" } expression qualifies
  // only when the variable is in nonNegativeIntegerFrames (loop index, or an array
  // element read that the analysis tracked). A plain `let x = 5` is a mutable
  // binding that doesn't carry the fact. So a `let x = 5; x ^= 3` lowers to
  // bit-xor (not positive-int-bit-xor): x-var lacks the fact, 3-const qualifies,
  // but both are required for ^= fast path.
  //
  // The probe below verifies the correct non-positive path (no spurious throw),
  // and that the correct slow-path op is emitted.

  it("emits bit-xor (slow path) when LHS is a plain let (no non-neg fact)", () => {
    const stmts = lowerEntry(`
      function main(): number {
        let x = 0;
        x ^= 3;
        return x;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; name?: string }) => s.op === "assign" && s.name === "x",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign",
      name: "x",
      value: { op: "bit-xor" },
    });
  });

  // ---- dynamic-cycle shape: cursor.value ^= (x) % 17 -----------------------

  it("lowers cursor.value ^= (x % 17) as a field compound-assign (full dynamic-cycle shape)", () => {
    // This is the exact construct that dynamic-cycle uses (before its workaround).
    // Proves both the field-target path and composition with a mod RHS.
    const stmts = lowerEntry(`
      function main(): number {
        const cursor = { value: 100 };
        let x = 5;
        cursor.value ^= (x % 17);
        return cursor.value;
      }
    `);
    const assign = stmts.find(
      (s: { op: string; field?: string }) => s.op === "assign-field" && s.field === "value",
    );
    expect(assign).toBeDefined();
    expect(assign).toMatchObject({
      op: "assign-field",
      field: "value",
      value: { op: expect.stringMatching(/bit-xor/) },
    });
  });
});
