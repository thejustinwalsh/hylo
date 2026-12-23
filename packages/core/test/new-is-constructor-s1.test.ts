import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("SBBV stratum-1 IsConstructor completion", () => {
  it("classifies inert primitive and wrapper construction targets before native lowering", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let checksum = 0;
            try { new missingConstructor; } catch (error) {
              checksum += error instanceof ReferenceError ? 1 : 100;
            }
            try { var primitive = false; new primitive; } catch (error) {
              checksum += error instanceof TypeError ? 2 : 100;
            }
            try { var wrapper = new Number(NaN); new wrapper(); } catch (error) {
              checksum += error instanceof TypeError ? 4 : 100;
            }
            try { new new String("x"); } catch (error) {
              checksum += error instanceof TypeError ? 8 : 100;
            }
            return checksum;
          }
        `,
        fileName: "new-is-constructor-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "new-is-constructor-static", expected: 15 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
  });

  it("does not erase an argument whose evaluation may complete abruptly first", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            try {
              new false(void +1n);
              return 100;
            } catch (error) {
              return error instanceof TypeError ? 1 : -1;
            }
          }
        `,
        fileName: "new-is-constructor-argument-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "new-is-constructor-argument-order", expected: 1 },
      },
    );

    // The operand TypeError is preserved; an IsConstructor fold must not make
    // the callee's TypeError win over an earlier argument completion.
    expect(JSON.stringify(out.p2Executable)).not.toContain('"value":100');
  });
});
