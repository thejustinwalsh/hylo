import { expect, it } from "vitest";
import fc from "fast-check";
import * as ts from "typescript";
import { numberExpression } from "../src/analysis/constant.ts";

it("prints finite literals with the same value and sign in Node", () => {
  const printer = ts.createPrinter();
  const source = ts.createSourceFile("value.ts", "", ts.ScriptTarget.ESNext);
  const check = (value: number) => {
    const code = printer.printNode(
      ts.EmitHint.Expression,
      numberExpression(ts.factory, value),
      source,
    );
    expect(new Function("return (" + code + ")")()).toBe(value);
  };
  for (const x of [0, -0, 1, -1, -Number.MIN_VALUE, Number.MAX_VALUE]) check(x);
  fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), check), {
    seed: 2687,
    numRuns: 150,
  });
});
