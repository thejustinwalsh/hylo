import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { createStradaOracle } from "@hylo/oracle-strada";
import { isProvablyPure } from "../src/analysis/purity.ts";
import { localEscapes } from "../src/analysis/escape.ts";
import { isReflectivelyObserved } from "../src/analysis/usage.ts";
import { getAssertions, getDirectives } from "../src/analysis/assert.ts";
import { buildCandidateIndex } from "../src/analysis/candidates.ts";
import { loopProfitability } from "../src/analysis/profitability.ts";

function analyze(code: string): { sf: ts.SourceFile; checker: ts.TypeChecker } {
  const oracle = createStradaOracle({ code, fileName: "a.ts" });
  return { sf: oracle.getSourceFile(), checker: oracle.checker };
}

function find<T extends ts.Node>(root: ts.Node, predicate: (n: ts.Node) => n is T): T {
  let found: T | undefined;
  const visit = (n: ts.Node): void => {
    if (!found && predicate(n)) found = n;
    if (!found) n.forEachChild(visit);
  };
  visit(root);
  if (!found) throw new Error("node not found");
  return found;
}

function findVariable(root: ts.Node, name: string): ts.VariableDeclaration {
  let found: ts.VariableDeclaration | undefined;
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) {
      found = n;
    }
    n.forEachChild(visit);
  };
  visit(root);
  if (!found) throw new Error(`variable ${name} not found`);
  return found;
}

describe("isProvablyPure", () => {
  it("accepts arithmetic over locals", () => {
    const { sf, checker } = analyze("const a = 1; const b = 2; const r = a - b;");
    const r = findVariable(sf, "r");
    expect(isProvablyPure(r.initializer!, checker)).toBe(true);
  });

  it("accepts an object literal of data-property reads", () => {
    const { sf, checker } = analyze(
      "function f() { const bi = { x: 1 }, bj = { x: 2 }; const d = { dx: bj.x - bi.x }; return d.dx + bi.x; }",
    );
    const d = findVariable(sf, "d");
    expect(isProvablyPure(d.initializer!, checker)).toBe(true);
  });

  it("does not take a declared type as proof that a read is a data property", () => {
    const { sf, checker } = analyze(
      "interface B { x: number }\n" +
        "function f(bi: B, bj: B) { const d = { dx: bj.x - bi.x }; return d.dx; }",
    );
    const d = findVariable(sf, "d");
    expect(isProvablyPure(d.initializer!, checker)).toBe(false);
  });

  it("rejects a call (presumed effectful)", () => {
    const { sf, checker } = analyze("function g() { return 1; } const r = g();");
    const r = findVariable(sf, "r");
    expect(isProvablyPure(r.initializer!, checker)).toBe(false);
  });

  it("rejects a getter read", () => {
    const { sf, checker } = analyze(
      "class C { get g() { return 1; } }\nconst c = new C(); const r = c.g;",
    );
    const r = findVariable(sf, "r");
    expect(isProvablyPure(r.initializer!, checker)).toBe(false);
  });

  it("rejects an array spread", () => {
    const { sf, checker } = analyze("const a = [1]; const r = [...a];");
    const r = findVariable(sf, "r");
    expect(isProvablyPure(r.initializer!, checker)).toBe(false);
  });
});

describe("localEscapes", () => {
  it("is false when the local is only read field by field", () => {
    const { sf, checker } = analyze("function f() { const d = { x: 1 }; return d.x + d.x; }");
    const fn = find(sf, ts.isFunctionDeclaration);
    expect(localEscapes(findVariable(sf, "d"), fn, checker)).toBe(false);
  });

  it("is true when the local is returned", () => {
    const { sf, checker } = analyze("function f() { const d = { x: 1 }; return d; }");
    const fn = find(sf, ts.isFunctionDeclaration);
    expect(localEscapes(findVariable(sf, "d"), fn, checker)).toBe(true);
  });

  it("is true when the local is passed to a call", () => {
    const { sf, checker } = analyze(
      "function g(o: object) {}\nfunction f() { const d = { x: 1 }; g(d); }",
    );
    // f is the second function declaration; the call g(d) escapes d.
    const fns: ts.FunctionDeclaration[] = [];
    sf.forEachChild((n) => {
      if (ts.isFunctionDeclaration(n)) fns.push(n);
    });
    expect(localEscapes(findVariable(sf, "d"), fns[1]!, checker)).toBe(true);
  });
});

describe("isReflectivelyObserved", () => {
  it("is true for delete on a member", () => {
    const { sf, checker } = analyze("function f() { const d = { x: 1 }; delete d.x; }");
    const fn = find(sf, ts.isFunctionDeclaration);
    expect(isReflectivelyObserved(findVariable(sf, "d"), fn, checker)).toBe(true);
  });

  it("is true for a for-in over the local", () => {
    const { sf, checker } = analyze("function f() { const d = { x: 1 }; for (const k in d) {} }");
    const fn = find(sf, ts.isFunctionDeclaration);
    expect(isReflectivelyObserved(findVariable(sf, "d"), fn, checker)).toBe(true);
  });

  it("is false for plain field reads", () => {
    const { sf, checker } = analyze("function f() { const d = { x: 1 }; return d.x; }");
    const fn = find(sf, ts.isFunctionDeclaration);
    expect(isReflectivelyObserved(findVariable(sf, "d"), fn, checker)).toBe(false);
  });
});

describe("getAssertions", () => {
  it("reads @hylo directive tokens from a leading comment", () => {
    const { sf } = analyze("// @hylo local pure\nconst d = 1;");
    const stmt = find(sf, ts.isVariableStatement);
    const tokens = getAssertions(stmt, sf);
    expect(tokens.has("local")).toBe(true);
    expect(tokens.has("pure")).toBe(true);
  });

  it("returns empty when there is no directive", () => {
    const { sf } = analyze("const d = 1;");
    const stmt = find(sf, ts.isVariableStatement);
    expect(getAssertions(stmt, sf).size).toBe(0);
  });

  it("classifies manual action and assertion tokens", () => {
    const { sf } = analyze(
      "// @hylo optimize inline local stable-length future-token\nconst d = 1;",
    );
    const stmt = find(sf, ts.isVariableStatement);
    const directives = getDirectives(stmt, sf);
    expect(directives.actions.has("optimize")).toBe(true);
    expect(directives.actions.has("inline")).toBe(true);
    expect(directives.assertions.has("local")).toBe(true);
    expect(directives.assertions.has("stable-length")).toBe(true);
    expect(directives.unknown.has("future-token")).toBe(true);
  });
});

describe("candidate index and profitability", () => {
  it("enumerates core optimization candidates with loop depth", () => {
    const { sf, checker } = analyze(
      "function sink(o: { x: number }) { return o.x; }\n" +
        "function f() {\n" +
        "  for (let i = 0; i < 2; i++) {\n" +
        "    const o = { x: i };\n" +
        "    o.x = o.x + 1;\n" +
        "    sink(o);\n" +
        "  }\n" +
        "}",
    );
    const index = buildCandidateIndex(sf, checker);
    expect(index.loops.length).toBe(1);
    expect(index.calls.some((call) => call.loopDepth === 1)).toBe(true);
    expect(index.objectAllocations.some((allocation) => allocation.loopDepth === 1)).toBe(true);
    expect(index.fieldWrites.some((write) => write.key === "x" && write.loopDepth === 1)).toBe(
      true,
    );
    expect(loopProfitability(index.loops[0]!).score).toBeGreaterThan(0);
  });
});
