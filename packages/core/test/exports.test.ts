import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { defaultOptimizationPasses } from "../src/default-passes.ts";
import { transform } from "../src/transform.ts";

const run = (code: string) =>
  transform(
    { code, fileName: "s.ts" },
    { createOracle: createStradaOracle, passes: defaultOptimizationPasses },
  ).code;

const use = "globalThis.r = board.cols + board.rows;\n";

describe("exported bindings", () => {
  it.each([
    ["a declaration", `export const board = { cols: 6, rows: 13 };\n${use}`],
    ["a specifier", `const board = { cols: 6, rows: 13 };\n${use}export { board };\n`],
    ["a renamed specifier", `const board = { cols: 6, rows: 13 };\n${use}export { board as b };\n`],
    ["the default export", `const board = { cols: 6, rows: 13 };\n${use}export default board;\n`],
  ])("keeps an object exported as %s", (_, code) => {
    const out = run(code);
    expect(out).toContain("board = { cols: 6, rows: 13 }");
    expect(out).toMatch(/export (const|default|\{) ?board/);
  });

  it("keeps an exported tuple and command buffer", () => {
    const out = run(
      "export const pair = [1, 2];\nglobalThis.r = pair[0] + pair[1];\n" +
        "export const commands: { kind: number }[] = [];\n" +
        "for (let i = 0; i < 3; i++) commands.push({ kind: i });\n" +
        "for (const command of commands) globalThis.r += command.kind;\n",
    );
    expect(out).toContain("export const pair = [1, 2]");
    expect(out).toContain("export const commands = []");
  });

  it("still replaces an object that stays in the module", () => {
    expect(run(`const board = { cols: 6, rows: 13 };\n${use}export {};\n`)).not.toContain("{ cols");
  });
});
