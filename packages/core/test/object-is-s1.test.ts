import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("SBBV stratum-1 Object.is", () => {
  it("routes the standard SameValue surface through check-free static folds", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            return (Object.is(NaN, NaN) ? 1 : 0) +
              (Object.is(-0, -0) ? 2 : 0) +
              (Object.is(0, -0) ? 4 : 0) +
              (Object.is() ? 8 : 0) +
              (Object.is(undefined) ? 16 : 0) +
              (Object.is(null, undefined) ? 32 : 0) +
              (Object.is(false, false) ? 64 : 0) +
              (!Object.is(true, {}) ? 128 : 0) +
              (!Object.is(false, []) ? 256 : 0);
          }
        `,
        fileName: "object-is-s1.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-is-s1", expected: 475 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
  });

  it("keeps a generic SameValue operand in the boxed dynamic lane", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const identity = (value: unknown): unknown => value;
            return Object.is(identity(-0), -0) ? 1 : 0;
          }
        `,
        fileName: "object-is-dynamic-lane.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-is-dynamic-lane", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-call-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-same-value"');
  });
});
