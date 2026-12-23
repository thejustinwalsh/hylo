import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lowerStaticConditional(code: string, name: string, expected: number) {
  return transform(
    { code, fileName: `${name}.ts` },
    {
      createOracle: createStradaOracle,
      p2Executable: { name, expected },
    },
  );
}

describe("SBBV stratum-1 static conditional selection", () => {
  it("lowers only the true arm when ToBoolean is statically true", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          return true ? 7 : 19;
        }
      `,
      "static-conditional-true",
      7,
    );

    expect(JSON.stringify(out.p2Executable)).not.toContain('"op":"conditional"');
  });

  it("lowers only the false arm when ToBoolean is statically false", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          return false ? 19 : 7;
        }
      `,
      "static-conditional-false",
      7,
    );

    expect(JSON.stringify(out.p2Executable)).not.toContain('"op":"conditional"');
  });

  it("does not lower an unsupported dead arm into a selected static path", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          return true ? 7 : unsupportedDeadHelper();
        }
      `,
      "static-conditional-dead-unsupported",
      7,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("unsupportedDeadHelper");
    expect(serialized).not.toContain('"op":"conditional"');
  });

  it("classifies a selected unresolved read through try/catch while ignoring a dead one", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          try {
            return true ? selectedMissingValue : deadMissingValue;
          } catch (error) {
            return error instanceof ReferenceError ? 1 : -1;
          }
        }
      `,
      "static-conditional-selected-reference-error",
      1,
    );

    expect(JSON.stringify(out.p2Executable)).not.toContain("deadMissingValue");
  });

  it("retains an abrupt condition evaluation instead of erasing it during selection", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          try {
            return (void +1n) ? 7 : 19;
          } catch (error) {
            return error instanceof TypeError ? 1 : -1;
          }
        }
      `,
      "static-conditional-throwing-condition",
      1,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"value":7');
    expect(serialized).not.toContain('"value":19');
  });

  it("keeps the selected static path free of dynamic calls and tag operations", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          return true ? (3 * 7) : unsupportedDeadHelper();
        }
      `,
      "static-conditional-s1-negative",
      21,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
    expect(serialized).not.toContain('"op":"conditional"');
  });

  it("folds a selected null arm through central SameValue analysis without a null lane", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          return (false ? true : null) !== null ? 0 : 1;
        }
      `,
      "static-conditional-null-same-value",
      1,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
    expect(serialized).not.toContain('"op":"conditional"');
  });

  it("selects inert nullish values before conditional ToBoolean lowering", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          const nullBranch = (null ?? false) ? 0 : 42;
          const undefinedBranch = (undefined ?? true) ? 0 : 42;
          const falsyValue = (0 ?? true) ? 0 : 42;
          const symbolValue = (Symbol() ?? false) ? 0 : 42;
          const objectValue = ({} ?? false) ? 0 : 42;
          return nullBranch + undefinedBranch + falsyValue + symbolValue + objectValue;
        }
      `,
      "static-nullish-conditional-selection",
      84,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
    expect(serialized).not.toContain('"op":"conditional"');
  });

  it("preserves erased primitive-wrapper allocation identity through static selection", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          var truthy = new Boolean(true);
          var falsey = new Boolean(false);
          var number = new Number(1);
          var nan = new Number(NaN);
          var string = new String("x");
          const same = (truthy ? falsey : number) === falsey;
          const distinct = (truthy ? falsey : number) === number;
          const selectedNumber = (0 ? falsey : number) === number;
          const selectedNaN = (nan ? nan : 1) === nan;
          const selectedString = ("" ? number : string) === string;
          return same + distinct + selectedNumber + selectedNaN + selectedString;
        }
      `,
      "static-wrapper-identity-selection",
      4,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
    expect(serialized).not.toContain('"op":"conditional"');
  });

  it("clears an erased wrapper identity before a later mutable read", () => {
    const out = lowerStaticConditional(
      `
        function main(): number {
          var value = new Boolean(true);
          value = false;
          return value ? 1 : 2;
        }
      `,
      "static-wrapper-identity-assignment-invalidation",
      2,
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"name":"value","value":{"op":"const","value":0}');
    expect(serialized).not.toContain('"intrinsic":"dyn-');
    expect(serialized).not.toContain('"op":"tag"');
  });
});
