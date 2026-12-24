import { describe, expect, it } from "vitest";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { createStradaOracle } from "@hylo/oracle-strada";
import { defaultOptimizationPasses } from "../src/default-passes.ts";
import { transform } from "../src/transform.ts";
import { scratchElisionPass } from "../src/passes/scratch-elision.ts";
import { createShapeStabilizationPass } from "../src/passes/shape-stabilization.ts";

const shapeStabilizationPass = createShapeStabilizationPass({ builtinPrototypes: true });

// The fidelity gate. Once passes start rewriting code (Unit 4+), the emitted map
// must still point each generated token back at its original source position. We
// prove it for the identity pipeline now, so a later pass that breaks mapping is
// caught here rather than surfacing as a wrong linter location in project 3.
describe("source-map fidelity", () => {
  const source = [
    "const value: number = 42;",
    "function getValue(): number {",
    "  return value;",
    "}",
    "globalThis.x = getValue();",
  ].join("\n");

  it("maps a generated identifier back to its original line", () => {
    const out = transform({ code: source, fileName: "m.ts" }, { createOracle: createStradaOracle });
    expect(out.map).toBeTypeOf("string");

    const tracer = new TraceMap(out.map as string);

    // Find the first `getValue` in the emitted JS (its declaration).
    const lines = out.code.split("\n");
    let genLine = -1;
    let genColumn = -1;
    for (let i = 0; i < lines.length; i++) {
      const col = lines[i]!.indexOf("getValue");
      if (col >= 0) {
        genLine = i + 1; // trace-mapping lines are 1-based
        genColumn = col; // columns are 0-based
        break;
      }
    }
    expect(genLine).toBeGreaterThan(0);

    const original = originalPositionFor(tracer, {
      line: genLine,
      column: genColumn,
    });
    // The declaration of getValue is on original line 2.
    expect(original.line).toBe(2);
    expect(original.source).toContain("m.ts");
  });

  it("embeds the original source text in the map (for the linter)", () => {
    const out = transform({ code: source, fileName: "m.ts" }, { createOracle: createStradaOracle });
    const map = JSON.parse(out.map as string) as {
      sourcesContent?: (string | null)[];
    };
    expect(map.sourcesContent?.[0]).toContain("getValue");
  });
});

describe("source-map fidelity — rewritten output", () => {
  it("scratch-elision: scalar declaration maps to the original property name", () => {
    // Line 1 declares the scratch object; line 2 uses it.
    const src = ["const obj = { x: 42, y: 0 };", "globalThis.r = obj.x + obj.y;"].join("\n");

    const out = transform(
      { code: src, fileName: "s.ts" },
      { createOracle: createStradaOracle, passes: [scratchElisionPass] },
    );
    expect(out.map).toBeTypeOf("string");

    const tracer = new TraceMap(out.map as string);
    const lines = out.code.split("\n");

    // Find the first `__hylo_s0_x` in the emitted code (the `let` declaration).
    let genLine = -1;
    let genCol = -1;
    for (let i = 0; i < lines.length; i++) {
      const col = lines[i]!.indexOf("__hylo_s0_x");
      if (col >= 0) {
        genLine = i + 1;
        genCol = col;
        break;
      }
    }
    expect(genLine).toBeGreaterThan(0);

    const orig = originalPositionFor(tracer, { line: genLine, column: genCol });
    // The scalar identifier must map back to the line where the object was declared.
    expect(orig.line).toBe(1);
    expect(orig.source).toContain("s.ts");
  });

  it("scratch-elision: scalar usage maps to the original property access", () => {
    const src = ["const obj = { x: 42, y: 0 };", "globalThis.r = obj.x + obj.y;"].join("\n");

    const out = transform(
      { code: src, fileName: "s.ts" },
      { createOracle: createStradaOracle, passes: [scratchElisionPass] },
    );
    const tracer = new TraceMap(out.map as string);
    const lines = out.code.split("\n");

    // Find the SECOND occurrence of `__hylo_s0_x` (the usage after the declaration).
    let count = 0;
    let genLine = -1;
    let genCol = -1;
    for (let i = 0; i < lines.length; i++) {
      let col = -1;
      let search = 0;
      while ((col = lines[i]!.indexOf("__hylo_s0_x", search)) >= 0) {
        count++;
        if (count === 2) {
          genLine = i + 1;
          genCol = col;
          break;
        }
        search = col + 1;
      }
      if (genLine > 0) break;
    }
    expect(genLine).toBeGreaterThan(0);

    const orig = originalPositionFor(tracer, { line: genLine, column: genCol });
    // The scalar usage must map back to the line where obj.x was used.
    expect(orig.line).toBe(2);
    expect(orig.source).toContain("s.ts");
  });

  it("shape-stabilization: folded key maps to the original assignment property name", () => {
    // Use an optional-typed variable so TypeScript accepts incremental assignments
    // without needing a cast (a cast wraps obj in a non-member position and makes
    // localEscapes bail to true, preventing stabilization).
    const src = [
      "const obj: { x?: number; y?: number } = {};",
      "obj.x = 1;",
      "obj.y = 2;",
      "globalThis.r = obj.x;",
    ].join("\n");

    const out = transform(
      { code: src, fileName: "sh.ts" },
      { createOracle: createStradaOracle, passes: [shapeStabilizationPass] },
    );
    expect(out.map).toBeTypeOf("string");

    const tracer = new TraceMap(out.map as string);
    const lines = out.code.split("\n");

    // Find the `x:` key inside the folded literal `{ x: 1, y: 2 }`.
    // Shape stabilization folds incremental assignments into the declaration.
    let genLine = -1;
    let genCol = -1;
    for (let i = 0; i < lines.length; i++) {
      const match = /\bx\s*:/.exec(lines[i]!);
      if (match) {
        genLine = i + 1;
        genCol = match.index;
        break;
      }
    }
    expect(genLine).toBeGreaterThan(0);

    const orig = originalPositionFor(tracer, { line: genLine, column: genCol });
    // The folded `x` key must map back to the line of `obj.x = 1;`.
    expect(orig.line).toBe(2);
    expect(orig.source).toContain("sh.ts");
  });
});

describe("source-map fidelity — several rounds", () => {
  // The first round inlines `scale`, which leaves `v.x * 2` on line 5. Only
  // then can a second round replace `v` by scalars. Round two reads the code
  // round one printed, so its map alone points into that code.
  const source = [
    "function scale(p: { x: number; y: number }, k: number): number {",
    "  return p.x * k + p.y;",
    "}",
    "export function run(a: number, b: number): number {",
    "  const v = { x: a, y: b };",
    "  const first = scale(v, 2);",
    "",
    "",
    "  return first + 1;",
    "}",
  ].join("\n");

  it("maps the output of a later round back to the caller's source", () => {
    const out = transform(
      { code: source, fileName: "rounds.ts" },
      {
        createOracle: createStradaOracle,
        passes: defaultOptimizationPasses,
        strategy: "fixpoint",
      },
    );
    expect(out.rounds).toBeGreaterThan(1);
    expect(out.code).not.toContain("scale(v");
    const tracer = new TraceMap(out.map as string);
    const lines = out.code.split("\n");
    const find = (pattern: RegExp) => {
      for (let index = 0; index < lines.length; index++) {
        const match = pattern.exec(lines[index]!);
        if (match) return { line: index + 1, column: match.index };
      }
      throw new Error(`no ${pattern} in:\n${out.code}`);
    };

    // The source has two blank lines that the printed code lacks. A map that
    // pointed into the first round's output would be off by them.
    const last = originalPositionFor(tracer, find(/return first/));
    expect(last.line).toBe(9);
    expect(last.source).toContain("rounds.ts");
    const declared = originalPositionFor(tracer, find(/\bfirst =/));
    expect(declared.line).toBe(6);
    expect(tracer.sources).toHaveLength(1);
    expect(tracer.sourcesContent?.[0]).toBe(source);
  });
});
