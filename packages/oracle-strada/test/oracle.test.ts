import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as ts from "typescript";
import type { TypeOracle } from "@hylo/core";
import { defaultOptimizationPasses, transform } from "@hylo/core";
import { createStradaOracle } from "../src/index.ts";

function lastType(oracle: TypeOracle): string {
  const last = oracle.getSourceFile().statements.at(-1) as ts.ExpressionStatement;
  return oracle.checker.typeToString(oracle.getTypeAtNode(last.expression));
}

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

  it("keeps only the last returned program warm", () => {
    const input = { code: "export const answer = 42;", fileName: "recent.ts" };
    const first = createStradaOracle(input);
    first.dispose();

    const repeated = createStradaOracle(input);
    expect(repeated.program).toBe(first.program);
    repeated.dispose();

    createStradaOracle({ code: "export const other = 7;", fileName: "other.ts" }).dispose();
    const reopened = createStradaOracle(input);
    expect(reopened.program).not.toBe(first.program);
    expect(reopened.getSourceFile().text).toBe(input.code);
    reopened.dispose();
  });

  it("keeps overlapping views of the same input independent", () => {
    const fileName = "overlapping.ts";
    const numeric = createStradaOracle({ code: "const a: number = 1; a;", fileName });
    const textual = createStradaOracle({ code: "const a: string = 'x'; a;", fileName });
    try {
      expect(lastType(textual)).toBe("string");
      expect(lastType(numeric)).toBe("number");
    } finally {
      textual.dispose();
      numeric.dispose();
    }
  });

  it("refreshes an edited disk import in a warm service", () => {
    const directory = mkdtempSync(join(tmpdir(), "hylo-strada-"));
    const dependency = join(directory, "values.ts");
    const input = {
      code: 'import { value } from "./values"; value;',
      fileName: join(directory, "caller.ts"),
    };
    try {
      writeFileSync(dependency, "export const value: number = 1;");
      utimesSync(dependency, 1_600_000_000, 1_600_000_000);
      const first = createStradaOracle(input);
      expect(lastType(first)).toBe("number");
      first.dispose();

      writeFileSync(dependency, "export const value: string = 'x';");
      utimesSync(dependency, 1_600_000_001, 1_600_000_001);
      const edited = createStradaOracle(input);
      expect(lastType(edited)).toBe("string");
      edited.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("emits the same optimized source, maps, and decisions from cold and warm services", () => {
    const input = { code: "export const answer = (6 * 7) + 0;", fileName: "emission.ts" };
    const options = { createOracle: createStradaOracle, passes: defaultOptimizationPasses };
    const cold = transform(input, options);
    const warm = transform(input, options);
    createStradaOracle({ code: "export const other = 7;", fileName: "elsewhere.ts" }).dispose();
    const reopened = transform(input, options);

    expect(cold.code).toContain("answer = 42");
    expect(cold.map).toBeDefined();
    expect(cold.decisions.some(({ status }) => status === "applied")).toBe(true);
    for (const result of [warm, reopened]) {
      expect(result.code).toBe(cold.code);
      expect(result.map).toBe(cold.map);
      expect(result.decisions).toEqual(cold.decisions);
    }
  });
});
