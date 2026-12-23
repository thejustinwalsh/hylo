import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("SBBV stratum-1 IsCallable completion", () => {
  it("classifies inert primitive and wrapper call targets before native lowering", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let checksum = 0;
            try { var primitive = false; primitive(); } catch (error) {
              checksum += error instanceof TypeError ? 1 : 100;
            }
            try { var wrapper = new Number(NaN); wrapper(); } catch (error) {
              checksum += error instanceof TypeError ? 2 : 100;
            }
            try { (new String("x"))(); } catch (error) {
              checksum += error instanceof TypeError ? 4 : 100;
            }
            return checksum;
          }
        `,
        fileName: "call-is-callable-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "call-is-callable-static", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
  });

  it("does not erase an argument whose completion precedes IsCallable", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            try {
              false(void +1n);
              return 100;
            } catch (error) {
              return error instanceof TypeError ? 1 : -1;
            }
          }
        `,
        fileName: "call-is-callable-argument-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "call-is-callable-argument-order", expected: 1 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).not.toContain('"value":100');
  });
});
