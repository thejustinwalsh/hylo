// Bun owns the build. Execute the resulting bundle and the original fixture in Node.
import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { simplifyPass, targetPasses, type DecisionRecord, type P2FactExport } from "@hylo/core";
import { hyloBun, hyloBunPlugin } from "../src/index.ts";

const fixture = fileURLToPath(new URL("./fixture.ts", import.meta.url));

function run(code: string) {
  return execFileSync("node", ["--input-type=module", "-"], {
    input: code,
    encoding: "utf8",
    timeout: 5000,
  });
}

describe("Bun adapter", () => {
  it("runs the default optimization pipeline and permits opting out of its passes", async () => {
    const source = "const answer: number = 6 * 7; console.log(answer);";
    for (const enabled of [true, false]) {
      const decisions: DecisionRecord[] = [];
      const result = await Bun.build({
        entrypoints: [fixture],
        files: { [fixture]: source },
        target: "node",
        plugins: [
          hyloBun({
            ...(enabled ? {} : { passes: [] }),
            onDecisions: (_, rows) => decisions.push(...rows),
          }),
        ],
      });
      expect(result.success).toBe(true);
      expect(run(await result.outputs[0]!.text())).toBe("42\n");
      expect(
        decisions.some((row) => row.optimization === "constant-fold" && row.status === "applied"),
      ).toBe(enabled);
    }
  });

  it("preserves the typed fixture through the default pipeline", async () => {
    const result = await Bun.build({
      entrypoints: [fixture],
      plugins: [hyloBunPlugin],
      target: "bun",
    });
    expect(result.success).toBe(true);
    const print = "\nconsole.log(globalThis.__r);";
    const original = run(`import ${JSON.stringify(fixture)};` + print);
    expect(original).toBe("42\n");
    expect(run((await result.outputs[0]!.text()) + print)).toBe(original);
  });

  it("optimizes the in-memory override, reports its original span and honors the round bound", async () => {
    const source = "const value: number = 6 * 7;\nconsole.log(value);";
    const decisions: DecisionRecord[] = [];
    const facts: P2FactExport[] = [];
    const timings: string[] = [];
    const result = await Bun.build({
      entrypoints: [fixture],
      files: { [fixture]: source },
      target: "node",
      plugins: [
        hyloBun({
          passes: [simplifyPass],
          strategy: "fixpoint",
          maxRounds: 0,
          onDecisions: (_, rows) => decisions.push(...rows),
          onP2Facts: (_, packet) => facts.push(packet),
          onTimings: (file) => timings.push(file),
        }),
      ],
    });
    expect(run(await result.outputs[0]!.text())).toBe("42\n");
    expect(timings).toEqual([fixture]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      optimization: "constant-fold",
      status: "applied",
      site: { fileName: fixture, line: 1 },
    });
    const { pos, end } = decisions[0]!.site;
    expect(source.slice(pos, end)).toBe("6 * 7");
    expect(facts).toHaveLength(1);
    expect(facts[0]!.rounds).toHaveLength(1);
    expect(facts[0]!.totals).toEqual({ candidates: 1, applied: 1, skipped: 0 });
  });

  it("lets Bun load excluded TypeScript and retains original text in the map", async () => {
    const transformed: string[] = [];
    const result = await Bun.build({
      entrypoints: [fixture],
      plugins: [
        hyloBun({
          config: { exclude: ["**/fixture.ts"] },
          onTimings: (id) => transformed.push(id),
        }),
      ],
      target: "node",
      sourcemap: "external",
    });
    expect(transformed).toEqual([]);
    expect(run((await result.outputs[0]!.text()) + "\nconsole.log(globalThis.__r);")).toBe("42\n");
    const map = result.outputs.find((o) => o.kind === "sourcemap")!;
    expect((await map.json()).sourcesContent).toEqual([await Bun.file(fixture).text()]);
  });

  it("delegates ignored files and TSX while transforming a virtual byte buffer", async () => {
    const transformed: string[] = [];
    const result = await Bun.build({
      entrypoints: ["ignored.ts", "widget.tsx", "message.ts"],
      files: {
        "ignored.ts": "// @hylo-ignore\nconst n: number = 7; console.log(n);",
        "widget.tsx":
          "/** @jsxRuntime classic */\n/** @jsx h */\nfunction h(tag: string) {return tag;} console.log(<section />);",
        "message.ts": new TextEncoder().encode("console.log(21 * 2);"),
      },
      plugins: [hyloBun({ onTimings: (id) => transformed.push(id) })],
      target: "node",
    });
    expect(transformed).toEqual(["message.ts"]);
    const outputs = await Promise.all(result.outputs.map(async (o) => run(await o.text())));
    expect(outputs.sort()).toEqual(["42\n", "7\n", "section\n"]);
  });

  it("leaves a custom text loader in control of its TypeScript extension", async () => {
    const reader = fileURLToPath(new URL("./reader.js", import.meta.url));
    const transformed: string[] = [];
    const result = await Bun.build({
      entrypoints: [reader],
      files: {
        [reader]: "import text from './fixture.ts'; console.log(text);",
        [fixture]: "plain text",
      },
      loader: { ".ts": "text" },
      plugins: [hyloBun({ onTimings: (id) => transformed.push(id) })],
      target: "node",
    });
    expect(transformed).toEqual([reader]);
    expect(run(await result.outputs[0]!.text())).toBe("plain text\n");
  });

  it("collects a typed sidecar and bundles guarded dispatch with its JavaScript fallback", async () => {
    const kernel = "scale.hermes.ts";
    const typedScripts: string[] = [];
    const bundle = await Bun.build({
      entrypoints: [kernel],
      files: {
        [kernel]: [
          "export function scale(value: number, by: number): number { return value * by; }",
          'console.log(scale(6, 7), scale("6" as unknown as number, 7));',
        ].join("\n"),
      },
      target: "node",
      plugins: [
        hyloBun({
          passes: [],
          preserveUnchanged: true,
          onTypedScript: (code) => typedScripts.push(code),
        }),
      ],
    });
    expect(bundle.success).toBe(true);
    expect(typedScripts).toHaveLength(1);
    expect(typedScripts[0]).toContain("let value: number");
    const slot = /globalThis\["([^"\n]+)"\]/.exec(typedScripts[0]!)?.[1];
    expect(slot).toBeDefined();

    const code = await bundle.outputs[0]!.text();
    expect(run(code)).toBe("42 42\n");
    const register = `globalThis[${JSON.stringify(slot)}] = (value, by) => { console.log("typed"); return value * by; };\n`;
    expect(run(register + code)).toBe("typed\n42 42\n");
  });

  it("keeps ignored, excluded and unmarked modules out of typed sidecars", async () => {
    const valid = "export function square(n: number): number { return n * n; }";
    const typedScripts: string[] = [];
    const bundle = await Bun.build({
      entrypoints: ["ignored.hermes.ts", "excluded.hermes.ts", "unmarked.ts"],
      files: {
        "ignored.hermes.ts": "// @hylo-ignore\n" + valid,
        "excluded.hermes.ts": valid,
        "unmarked.ts": valid,
      },
      target: "node",
      plugins: [
        hyloBun({
          config: { exclude: ["**/excluded.hermes.ts"] },
          passes: [],
          preserveUnchanged: true,
          onTypedScript: (code) => typedScripts.push(code),
        }),
      ],
    });
    expect(bundle.success).toBe(true);
    expect(typedScripts).toEqual([]);
    for (const output of bundle.outputs) {
      expect(run((await output.text()) + "\nconsole.log(square(3));")).toBe("9\n");
    }
  });
});

it("lets Bun load arbitrary-extension declaration names instead of returning empty code", async () => {
  const transformed: string[] = [];
  const result = await Bun.build({
    entrypoints: ["types.d.css.ts"],
    files: { "types.d.css.ts": "const n: number = 42; console.log(n);" },
    target: "node",
    plugins: [hyloBun({ onTimings: (id) => transformed.push(id) })],
  });
  expect(result.success).toBe(true);
  expect(transformed).toEqual([]);
  expect(run(await result.outputs[0]!.text())).toBe("42\n");
});

it("keeps Static Hermes unmatched native loader output and original source maps", async () => {
  const build = async (source: string, enabled: boolean) => {
    const decisions: DecisionRecord[] = [];
    const bundle = await Bun.build({
      entrypoints: [fixture],
      files: { [fixture]: source },
      target: "node",
      sourcemap: "external",
      plugins: enabled
        ? [
            hyloBun({
              passes: targetPasses["hermes-static"].passes,
              preserveUnchanged: true,
              onDecisions: (_, rows) => decisions.push(...rows),
            }),
          ]
        : [],
    });
    expect(bundle.success).toBe(true);
    return {
      code: await bundle.outputs[0]!.text(),
      map: await bundle.outputs.find((output) => output.kind === "sourcemap")!.json(),
      decisions,
    };
  };
  const unmatched = "const value: number = 6 * 7;\n// preserve the host map\nconsole.log(value);";
  expect(await build(unmatched, true)).toEqual(await build(unmatched, false));
  const matched =
    "function sum(n: number, x: number) { let s = 0; for (let i = 0; i < n; i++) s += i * x; return s; }\nconsole.log(sum(5, 2));";
  const result = await build(matched, true);
  expect(run(result.code)).toBe("20\n");
  expect(result.code).toContain('typeof n === "number"');
  expect(result.decisions).toMatchObject([
    {
      optimization: "numeric-loop-versioning",
      status: "applied",
      site: { fileName: fixture, line: 1 },
    },
  ]);
});
