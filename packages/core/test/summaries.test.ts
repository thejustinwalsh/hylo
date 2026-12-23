import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createStradaOracle } from "@hylo/oracle-strada";
import { computeSummaries } from "../src/analysis/summaries.ts";

const COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
};

function leaksByFunction(code: string): Map<string, boolean[]> {
  const oracle = createStradaOracle({ code, fileName: "s.ts" });
  const sf = oracle.getSourceFile();
  const checker = oracle.checker;
  const map = computeSummaries(sf, checker);
  const byName = new Map<string, boolean[]>();
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name) {
      const symbol = checker.getSymbolAtLocation(n.name);
      const summary = symbol ? map.get(symbol) : undefined;
      if (summary) byName.set(n.name.text, [...summary.paramLeaks]);
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return byName;
}

function reflectsByFunction(code: string): Map<string, boolean[]> {
  const oracle = createStradaOracle({ code, fileName: "s.ts" });
  const sf = oracle.getSourceFile();
  const checker = oracle.checker;
  const map = computeSummaries(sf, checker);
  const byName = new Map<string, boolean[]>();
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name) {
      const symbol = checker.getSymbolAtLocation(n.name);
      const summary = symbol ? map.get(symbol) : undefined;
      if (summary) byName.set(n.name.text, [...summary.paramReflects]);
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return byName;
}

/**
 * Write `files` to a temp directory, build a real TypeScript program, and
 * return leak summaries for `entryFileName` with cross-module resolution on.
 * Using real files lets TypeScript's module resolver follow relative imports
 * without needing a custom host.
 */
function crossModuleLeaks(
  files: Record<string, string>,
  entryFileName: string,
): Map<string, boolean[]> {
  const dir = mkdtempSync(join(tmpdir(), "hylo-summaries-"));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text, "utf8");
  }

  const entryPath = join(dir, entryFileName);
  const host = ts.createCompilerHost(COMPILER_OPTIONS);
  const program = ts.createProgram({ rootNames: [entryPath], options: COMPILER_OPTIONS, host });
  const checker = program.getTypeChecker();
  const entrySf = program.getSourceFile(entryPath)!;
  const summaries = computeSummaries(entrySf, checker, program);

  const byName = new Map<string, boolean[]>();
  const visit = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name) {
      const symbol = checker.getSymbolAtLocation(n.name);
      const summary = symbol ? summaries.get(symbol) : undefined;
      if (summary) byName.set(n.name.text, [...summary.paramLeaks]);
    }
    n.forEachChild(visit);
  };
  visit(entrySf);
  return byName;
}

describe("interprocedural escape summaries", () => {
  it("a read-only parameter does not leak", () => {
    expect(
      leaksByFunction("function readOnly(o: { x: number }) { return o.x; }").get("readOnly"),
    ).toEqual([false]);
  });

  it("returning the parameter leaks", () => {
    expect(leaksByFunction("function ret(o: object) { return o; }").get("ret")).toEqual([true]);
  });

  it("storing the parameter to a field leaks", () => {
    expect(
      leaksByFunction(
        "const box: { v: unknown } = { v: 0 };\nfunction store(o: object) { box.v = o; }",
      ).get("store"),
    ).toEqual([true]);
  });

  it("reflective observation leaks", () => {
    expect(
      leaksByFunction("function reflect(o: object) { return Object.keys(o).length; }").get(
        "reflect",
      ),
    ).toEqual([true]);
  });

  it("reflective observation is recorded separately from retention", () => {
    expect(
      reflectsByFunction("function reflect(o: object) { return Object.keys(o).length; }").get(
        "reflect",
      ),
    ).toEqual([true]);
  });

  it("a method-receiver use leaks (this = param)", () => {
    expect(leaksByFunction("function recv(o: { m(): void }) { o.m(); }").get("recv")).toEqual([
      true,
    ]);
  });

  it("truthiness checks do not leak the parameter", () => {
    expect(
      leaksByFunction("function truthy(o: object | null) { if (o) return 1; return 0; }").get(
        "truthy",
      ),
    ).toEqual([false]);
  });

  it("equality checks do not leak the parameter", () => {
    expect(
      leaksByFunction(
        "function eq(o: object | null, other: object | null) { return o === other; }",
      ).get("eq"),
    ).toEqual([false, false]);
  });

  it("short-circuit guard reads do not hide leaking uses later in the expression", () => {
    expect(
      leaksByFunction(
        "declare function keep(o: object): void;\nfunction guarded(o: object | null) { o && keep(o); }",
      ).get("guarded"),
    ).toEqual([true]);
  });

  it("passing to an unknown callee leaks", () => {
    expect(
      leaksByFunction(
        "declare function unknownFn(x: object): void;\nfunction passOpaque(o: object) { unknownFn(o); }",
      ).get("passOpaque"),
    ).toEqual([true]);
  });

  it("INTERPROCEDURAL: passing to a non-leaking same-module callee does not leak", () => {
    const leaks = leaksByFunction(
      "function readOnly(o: { x: number }) { return o.x; }\n" +
        "function chain(o: { x: number }) { return readOnly(o); }",
    );
    expect(leaks.get("readOnly")).toEqual([false]);
    // The win: chain does not leak its parameter because readOnly does not.
    expect(leaks.get("chain")).toEqual([false]);
  });

  it("INTERPROCEDURAL: passing to a leaking same-module callee leaks", () => {
    const leaks = leaksByFunction(
      "let sink: unknown;\n" +
        "function keep(o: object) { sink = o; }\n" +
        "function via(o: object) { keep(o); }",
    );
    expect(leaks.get("keep")).toEqual([true]);
    expect(leaks.get("via")).toEqual([true]);
  });

  it("INTERPROCEDURAL: reflective sink facts propagate through same-module callees", () => {
    const reflects = reflectsByFunction(
      "function reflect(o: object) { return Object.keys(o).length; }\n" +
        "function via(o: object) { return reflect(o); }",
    );
    expect(reflects.get("reflect")).toEqual([true]);
    expect(reflects.get("via")).toEqual([true]);
  });

  it("recursion is treated pessimistically (cycle leaks)", () => {
    const leaks = leaksByFunction("function rec(o: object): void { rec(o); }");
    expect(leaks.get("rec")).toEqual([true]);
  });
});

describe("cross-module interprocedural summaries (Unit 18)", () => {
  it("passing to a non-leaking exported callee across module boundary does not leak", () => {
    // utils.ts exports a read-only accessor; entry.ts passes a local to it.
    const leaks = crossModuleLeaks(
      {
        "utils.ts": `export function readProp(o: { x: number }): number { return o.x; }`,
        "entry.ts": `import { readProp } from "./utils.ts";\nexport function caller(o: { x: number }) { readProp(o); }`,
      },
      "entry.ts",
    );
    // Without cross-module summaries `caller` would show [true] (opaque callee).
    // With them, `readProp` is provably non-retaining so `caller` shows [false].
    expect(leaks.get("caller")).toEqual([false]);
  });

  it("passing to a leaking exported callee across module boundary leaks", () => {
    const leaks = crossModuleLeaks(
      {
        "sink.ts": `let held: unknown;\nexport function keep(o: object): void { held = o; }`,
        "entry.ts": `import { keep } from "./sink.ts";\nexport function via(o: object) { keep(o); }`,
      },
      "entry.ts",
    );
    expect(leaks.get("via")).toEqual([true]);
  });

  it("cross-module chain: non-leak propagates through two hops", () => {
    const leaks = crossModuleLeaks(
      {
        "base.ts": `export function readOnly(o: { x: number }): number { return o.x; }`,
        "mid.ts": `import { readOnly } from "./base.ts";\nexport function wrap(o: { x: number }) { readOnly(o); }`,
        "entry.ts": `import { wrap } from "./mid.ts";\nexport function top(o: { x: number }) { wrap(o); }`,
      },
      "entry.ts",
    );
    expect(leaks.get("top")).toEqual([false]);
  });

  it("callee with no accessible body stays opaque", () => {
    // A function that only forwards to an external (declare) call leaks its
    // parameter. The caller inherits that leak through the summary.
    const leaks = crossModuleLeaks(
      {
        "utils.ts": `declare const ext: (o: object) => void;\nexport function opaque(o: object): void { ext(o); }`,
        "entry.ts": `import { opaque } from "./utils.ts";\nexport function caller(o: object) { opaque(o); }`,
      },
      "entry.ts",
    );
    expect(leaks.get("caller")).toEqual([true]);
  });

  it("without program argument, cross-module callee stays opaque (same as Unit 11)", () => {
    // When computeSummaries is called without a program, cross-module calls
    // are proof-blocked as leaks — same behavior as the Unit 11 baseline.
    const oracle = createStradaOracle({
      code: `import { readProp } from "./utils.ts";\nexport function caller(o: { x: number }) { readProp(o); }`,
      fileName: "entry.ts",
    });
    const sf = oracle.getSourceFile();
    const checker = oracle.checker;
    // No program passed — cross-module callee is opaque.
    const summaries = computeSummaries(sf, checker);
    const byName = new Map<string, boolean[]>();
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name) {
        const sym = checker.getSymbolAtLocation(n.name);
        const s = sym ? summaries.get(sym) : undefined;
        if (s) byName.set(n.name.text, [...s.paramLeaks]);
      }
      n.forEachChild(visit);
    };
    visit(sf);
    expect(byName.get("caller")).toEqual([true]);
  });
});
