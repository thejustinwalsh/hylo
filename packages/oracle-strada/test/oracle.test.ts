import { describe, expect, it } from "vitest";
import type * as ts from "typescript";
import { createStradaOracle } from "../src/index.ts";

describe("createStradaOracle", () => {
  it("parses the input as the named source file", () => {
    const oracle = createStradaOracle({
      code: "const a: number = 1;",
      fileName: "x.ts",
    });
    const sf = oracle.getSourceFile();
    expect(sf.fileName).toBe("x.ts");
    expect(sf.statements.length).toBe(1);
    oracle.dispose();
  });

  it("resolves the type at a node through the checker", () => {
    const oracle = createStradaOracle({
      code: "const a: number = 1; a;",
      fileName: "x.ts",
    });
    const sf = oracle.getSourceFile();
    // The last statement is the expression statement `a;`.
    const last = sf.statements[sf.statements.length - 1] as ts.ExpressionStatement;
    const type = oracle.getTypeAtNode(last.expression);
    expect(oracle.checker.typeToString(type)).toBe("number");
    oracle.dispose();
  });

  it("type-checks JavaScript input via allowJs", () => {
    const oracle = createStradaOracle({
      code: "const a = 1; a;",
      fileName: "x.js",
    });
    const sf = oracle.getSourceFile();
    expect(sf.fileName).toBe("x.js");
    oracle.dispose();
  });

  it("updates a warm file entry when the same file changes", () => {
    const first = createStradaOracle({
      code: "const a: number = 1; a;",
      fileName: "warm.ts",
    });
    const firstLast = first.getSourceFile().statements.at(-1) as ts.ExpressionStatement;
    expect(first.checker.typeToString(first.getTypeAtNode(firstLast.expression))).toBe("number");
    first.dispose();

    const second = createStradaOracle({
      code: "const a: string = 'x'; a;",
      fileName: "warm.ts",
    });
    const secondLast = second.getSourceFile().statements.at(-1) as ts.ExpressionStatement;
    expect(second.checker.typeToString(second.getTypeAtNode(secondLast.expression))).toBe("string");
    second.dispose();
  });
});
