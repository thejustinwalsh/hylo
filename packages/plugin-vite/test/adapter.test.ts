import { describe, expect, it } from "vitest";
import { stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { rollup } from "rollup";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import fc from "fast-check";
import { simplifyPass, targetPasses, type DecisionRecord, type TransformTiming } from "@hylo/core";
import { hylo } from "../src/index.ts";

function execute(code: string) {
  const scope: { fn?: (v: unknown) => unknown } = {};
  new Function("globalThis", code)(scope);
  if (!scope.fn) throw new Error("missing entry function");
  return scope.fn;
}

describe("Vite module IDs", () => {
  it("retains the host ID for callbacks and maps transformed code back to the typed input", async () => {
    const file = resolve("src/entry.ts");
    const id = file + "?t=42";
    const source = [
      "function add(value: number) {",
      "  return value + (6 * 7);",
      "}",
      "(globalThis as any).fn = add;",
    ].join("\n");
    const decisions: DecisionRecord[] = [];
    const timings: TransformTiming[] = [];
    const ids: string[] = [];
    const bundle = await rollup({
      input: "entry.ts",
      plugins: [
        { name: "entry", resolveId: () => id, load: () => source },
        hylo({
          passes: [simplifyPass],
          strategy: "fixpoint",
          maxRounds: 0,
          onDecisions: (name, rows) => {
            ids.push(name);
            decisions.push(...rows);
          },
          onTimings: (name, timing) => {
            ids.push(name);
            timings.push(timing);
          },
          onP2Facts: (name) => ids.push(name),
        }),
      ],
    });
    try {
      const {
        output: [chunk],
      } = await bundle.generate({ format: "iife", sourcemap: true });
      expect(ids).toEqual([id, id, id]);
      expect(timings[0]!.rounds).toHaveLength(1);
      expect(decisions).toMatchObject([
        {
          optimization: "constant-fold",
          status: "applied",
          site: { fileName: file, line: 2, column: 19 },
        },
      ]);
      expect(chunk.code).toMatch(/return value \+ \(?42\b/);
      const lines = chunk.code.split("\n");
      const line = lines.findIndex((l) => l.includes("return value"));
      expect(line).toBeGreaterThanOrEqual(0);
      expect(chunk.map?.sourcesContent).toEqual([source]);
      const original = originalPositionFor(new TraceMap(chunk.map!.toString()), {
        line: line + 1,
        column: lines[line]!.indexOf("value"),
      });
      expect(original).toMatchObject({ line: 2, column: 9 });

      const before = execute(stripTypeScriptTypes(source));
      const after = execute(chunk.code);
      fc.assert(
        fc.property(
          fc.oneof(
            fc.double(),
            fc.string(),
            fc.boolean(),
            fc.constant(null),
            fc.constant(undefined),
          ),
          (value) => {
            expect(after(value)).toBe(before(value));
          },
        ),
        { numRuns: 100, seed: 42 },
      );
    } finally {
      await bundle.close();
    }
  });

  it.each([
    "entry.tsx",
    "entry.jsx",
    "entry.ts?raw",
    "entry.ts?v=1&url",
    "entry.ts?worker",
    "entry.mts?sharedworker&inline",
    "theme.css?source=demo.ts",
    "entry.d.ts",
    "entry.d.mts",
    "types.d.ts.generated.ts",
    "style.d.css.ts",
  ])("leaves %s to the host loader", (id) => {
    const hook = hylo().transform as (code: string, id: string) => unknown;
    expect(hook("const value = <section />;", id)).toBeNull();
  });
});

describe("module selection", () => {
  it("respects ignore directives and dependency scope before invoking the compiler", () => {
    const hook = hylo().transform as (code: string, id: string) => unknown;
    expect(hook("// @hylo-ignore\nexport const x = 1;", "file.ts")).toBeNull();
    expect(hook("export const x = 1;", "node_modules/ignored/index.ts")).toBeNull();
  });

  it.each([
    "module.ts#v1",
    "types.d.ts.generated.tsxdir/source.ts",
    "types.d.ts.js",
    "nested.mts?query=one\ntwo",
    "module.mts?rawData=1",
    "module.mjs?time=raw",
    "module.js?workerData=1",
  ])("uses the source extension for %s", (id) => {
    const hook = hylo({ passes: [simplifyPass] }).transform as (
      code: string,
      id: string,
    ) => { code: string };
    expect(hook("export const answer = 6 * 7;", id).code).toContain("42");
  });
});

it("preserves unmatched Static Hermes modules byte-for-byte and maps matched edits", async () => {
  const id = resolve("src/static.ts");
  for (const loop of [false, true]) {
    const source = loop
      ? "function sum(n: number, x: number) { let s = 0; for (let i = 0; i < n; i++) s += i * x; return s; }\nconsole.log(sum(5, 2));"
      : "const value: number = 6 * 7;\n// preserve this line\nconsole.log(value);";
    const build = async (enabled: boolean) => {
      const bundle = await rollup({
        input: id,
        plugins: [
          { name: "source", resolveId: () => id, load: () => source },
          ...(enabled
            ? [hylo({ passes: targetPasses["hermes-static"].passes, preserveUnchanged: true })]
            : []),
          ...(!loop
            ? [
                {
                  name: "strip-types",
                  transform(code: string) {
                    return stripTypeScriptTypes(code);
                  },
                },
              ]
            : []),
        ],
      });
      try {
        return (await bundle.generate({ format: "es", sourcemap: true })).output[0];
      } finally {
        await bundle.close();
      }
    };
    if (loop) {
      const chunk = await build(true);
      expect(chunk.code).toContain('typeof n === "number"');
      expect(chunk.map?.sourcesContent).toEqual([source]);
    } else {
      const baseline = await build(false);
      const optimized = await build(true);
      expect(optimized.code).toBe(baseline.code);
      expect(optimized.map?.sourcesContent).toEqual(baseline.map?.sourcesContent);
    }
  }
});
