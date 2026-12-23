import { createStradaOracle } from "@hylo/oracle-strada";
import { expect, it } from "vitest";
import { transform } from "../src/transform.ts";

it.each([
  ["new Boolean(false)", 1],
  ["false", 0],
] as const)("selects the current wrapper identity after var x = %s", (initializer, expected) => {
  const code = `
    function main() {
      var x = new Boolean(true);
      var y = new Boolean(false);
      var z = new Boolean(false);
      var x = ${initializer};
      var y = new Boolean(false);
      var z = new Boolean(false);
      return (x ? y : z) === y ? 1 : 0;
    }
  `;
  const name = "wrapper-redeclaration";
  const out = transform(
    { code, fileName: `${name}.ts` },
    { createOracle: createStradaOracle, p2Executable: { name, expected } },
  );

  const result = out.p2Executable?.entry.statements.at(-1);
  expect(result).toMatchObject({
    op: "return",
    value: {
      op: "conditional",
      condition: { op: "const", value: expected },
      whenTrue: { op: "const", value: 1 },
      whenFalse: { op: "const", value: 0 },
    },
  });
});

it("tests the assigned number after a mutable wrapper loses its identity", () => {
  const code = `
    function main() {
      var value = new Boolean(true);
      value = 0;
      return value ? 1 : 2;
    }
  `;
  const name = "wrapper-numeric-reassignment";
  const out = transform(
    { code, fileName: `${name}.ts` },
    { createOracle: createStradaOracle, p2Executable: { name, expected: 2 } },
  );

  expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({
    op: "return",
    value: {
      op: "conditional",
      condition: { op: "var", name: "value" },
      whenTrue: { op: "const", value: 1 },
      whenFalse: { op: "const", value: 2 },
    },
  });
});
