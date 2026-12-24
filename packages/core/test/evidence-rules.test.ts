/**
 * Rules that every pass must keep, checked in one place.
 *
 * A declared type is a hint. It says what the author meant, and a `.d.ts`, an
 * `any` or a cast can make it wrong. So a pass may not ask the checker for a
 * type, and it may not read the flags of a declaration list itself: `using`
 * shares a flag with `const`. Both questions go through analysis/evidence.ts,
 * which answers from the code.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createStradaOracle } from "@hylo/oracle-strada";
import { describe, expect, it } from "vitest";
import type { Pass } from "../src/pass.ts";
import { defaultOptimizationPasses, optimizationPassesAssuming } from "../src/default-passes.ts";
import { transform } from "../src/transform.ts";

const root = join(import.meta.dirname, "..", "src");

// The files that decide whether a rewrite is safe.
const files = [
  ...readdirSync(join(root, "passes")).map((name) => join("passes", name)),
  ...readdirSync(join(root, "ast")).map((name) => join("ast", name)),
  ...["purity", "constant", "summaries", "escape", "references", "evidence"].map((name) =>
    join("analysis", `${name}.ts`),
  ),
].filter((name) => name.endsWith(".ts"));

const TYPE_QUESTIONS =
  /\b(getTypeAtLocation|getTypeOfSymbolAtLocation|getTypeOfSymbol|getContextualType|getApparentType|getDeclaredTypeOfSymbol|getBaseTypeOfLiteralType|getSignaturesOfType|getResolvedSignature|getReturnTypeOfSignature|getPropertiesOfType|getPropertyOfType|isTypeAssignableTo|typeToString|TypeFlags)\b/;
const FLAG_TESTS = /&\s*ts\.NodeFlags\.(Const|Let|Using|AwaitUsing|BlockScoped)\b/;

describe("a rewrite rests on code, not on declared types", () => {
  it("covers the files of every pass", () => {
    expect(files.length).toBeGreaterThan(12);
    expect(files).toContain(join("passes", "inline.ts"));
    expect(files).toContain(join("analysis", "evidence.ts"));
  });

  it.each(files)("%s asks the checker for no type", (name) => {
    const text = readFileSync(join(root, name), "utf8");
    const lines = text.split("\n").filter((line) => TYPE_QUESTIONS.test(line));
    expect(lines).toEqual([]);
  });

  it.each(files.filter((name) => name !== join("analysis", "evidence.ts")))(
    "%s reads no declaration-list flag itself",
    (name) => {
      const text = readFileSync(join(root, name), "utf8");
      const lines = text.split("\n").filter((line) => FLAG_TESTS.test(line));
      expect(lines).toEqual([]);
    },
  );
});

describe("the gate in emit applies to every pass", () => {
  const calls: string[] = [];
  const spy: Pass = {
    name: "spy",
    transformer: () => () => (sourceFile) => {
      calls.push(sourceFile.fileName);
      return sourceFile;
    },
  };

  it("has every pass that plans from the parsed file ask what an earlier pass rewrote", () => {
    // The checker and the parent pointers describe the file as parsed. A pass
    // that plans from them must skip what an earlier pass has replaced.
    // simplify is exempt: it rewrites the node it is visiting and nothing else.
    // shader-aot-gate is exempt: it records a decision and rewrites nothing.
    const directory = join(root, "passes");
    const exempt = new Set(["simplify.ts", "shader-aot-gate.ts"]);
    const missing = readdirSync(directory)
      .filter((name) => name.endsWith(".ts") && !exempt.has(name))
      .filter((name) => !readFileSync(join(directory, name), "utf8").includes("unchangedSince("));
    expect(missing).toEqual([]);
  });

  it("never runs a pass, even a new one, on a file with direct eval or `with`", () => {
    for (const code of [
      "function f(o) { const a = { x: 1 }; return eval('a.x') + o; }",
      "function f(o) { with (o) { return x; } }",
    ]) {
      const out = transform(
        { code, fileName: "gate.js" },
        { createOracle: createStradaOracle, passes: [spy] },
      );
      expect(out.decisions.map((row) => row.optimization)).toEqual(["safety-gate"]);
    }
    expect(calls).toEqual([]);
  });

  it("runs the pass on an ordinary file", () => {
    transform(
      { code: "function f(o) { return o; }", fileName: "plain.js" },
      { createOracle: createStradaOracle, passes: [spy] },
    );
    expect(calls).toHaveLength(1);
  });
});

describe("the default passes assume nothing about built-in prototypes", () => {
  it("is the list built with no assumption, in the same order as the trusting list", () => {
    const names = (passes: readonly Pass[]) => passes.map((pass) => pass.name);
    expect(names(defaultOptimizationPasses)).toEqual(names(optimizationPassesAssuming({})));
    expect(names(defaultOptimizationPasses)).toEqual(
      names(optimizationPassesAssuming({ builtinPrototypes: true })),
    );
  });

  it("differs from the trusting list in what it will rewrite", () => {
    const code = "export function f(a) { const o = {}; o.x = a; o.y = 2; return o; }";
    const applied = (passes: readonly Pass[]) =>
      transform({ code, fileName: "built.js" }, { createOracle: createStradaOracle, passes })
        .decisions.filter((row) => row.status === "applied")
        .map((row) => row.optimization);
    expect(applied(defaultOptimizationPasses)).toEqual([]);
    expect(applied(optimizationPassesAssuming({ builtinPrototypes: true }))).toEqual([
      "shape-stabilization",
    ]);
  });
});
