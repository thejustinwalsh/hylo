import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { rollup } from "rollup";
import { build } from "vite";
import { simplifyPass } from "@hylo/core";
import { hylo } from "../src/index.ts";

/** Bundle a single in-memory entry through the plugin to an iife, then run it. */
async function buildAndRun(entryCode: string): Promise<unknown> {
  const virtualId = "\0hylo-entry.ts";
  const bundle = await rollup({
    input: "entry.ts",
    plugins: [
      {
        name: "virtual-entry",
        resolveId: (id) => (id === "entry.ts" ? virtualId : null),
        load: (id) => (id === virtualId ? entryCode : null),
      },
      hylo(),
    ],
  });
  try {
    const { output } = await bundle.generate({ format: "iife" });
    const scope: Record<string, unknown> = {};
    new Function("globalThis", output[0].code)(scope);
    return scope.__r;
  } finally {
    await bundle.close();
  }
}

describe("hylo() vite/rollup plugin", () => {
  it("optimizes the default Vite transform and accepts an empty pass override", () => {
    const source = "export const answer: number = 6 * 7;";
    const decisions: string[] = [];
    const plugin = hylo({
      onDecisions: (_, rows) =>
        decisions.push(
          ...rows.filter((row) => row.status === "applied").map((row) => row.optimization),
        ),
    });
    const hook = plugin.transform as (
      code: string,
      id: string,
    ) => { code: string; map: string | null };
    const optimized = hook(source, resolve("src/entry.ts"));
    expect(optimized.code).toContain("answer = 42");
    expect(decisions).toContain("constant-fold");
    const disabled = hylo({ passes: [] }).transform as typeof hook;
    expect(disabled(source, resolve("src/entry.ts")).code).toContain("6 * 7");
  });

  it("transforms a typed entry and preserves its behavior", async () => {
    const result = await buildAndRun(`
      function mul(a: number, b: number): number { return a * b; }
      (globalThis as any).__r = mul(6, 7);
    `);
    expect(result).toBe(42);
  });

  it("lets Vite compile TSX while optimizing its imported TypeScript module", async () => {
    const view = resolve("entry.tsx");
    const value = resolve("value.ts") + "?t=97";
    const transformed: string[] = [];
    const bundle = await build({
      configFile: false,
      envFile: false,
      logLevel: "silent",
      plugins: [
        {
          name: "components",
          resolveId(id) {
            if (id === "entry.tsx") return view;
            if (id === "./value.ts?t=97") return value;
          },
          load(id) {
            if (id === view)
              return [
                "/** @jsx h */",
                "import { n } from './value.ts?t=97';",
                "function h(tag: string) { return tag + n; }",
                "(globalThis as any).__r = <section />;",
              ].join("\n");
            if (id === value) return "export const n: number = 6 * 7;";
          },
        },
        hylo({ passes: [simplifyPass], onTimings: (id) => transformed.push(id) }),
      ],
      build: {
        write: false,
        emptyOutDir: false,
        minify: false,
        rollupOptions: { input: "entry.tsx", output: { format: "iife" } },
      },
    });
    if (!("output" in bundle)) throw new Error("expected a single Vite build");
    const scope: Record<string, unknown> = {};
    new Function("globalThis", bundle.output[0].code)(scope);
    expect(scope.__r).toBe("section42");
    expect(transformed).toEqual([value]);
  });
});
