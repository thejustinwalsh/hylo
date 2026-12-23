import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { commandBufferSroaPass } from "../src/passes/command-buffer-sroa.ts";

function run(code: string) {
  return transform(
    { code, fileName: "command-buffer.ts" },
    { createOracle: createStradaOracle, passes: [commandBufferSroaPass] },
  );
}

function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

function decisions(out: { decisions: readonly DecisionRecord[] }): DecisionRecord[] {
  return out.decisions.filter((d) => d.optimization === "command-buffer-sroa");
}

describe("command-buffer SROA", () => {
  it("scalar-replaces an object command buffer with a helper-produced command", () => {
    const out = run(
      "interface Command { entity: number; kind: number; value: number; }\n" +
        "function command(entity: number, kind: number, value: number): Command { return { entity, kind, value }; }\n" +
        "function f() {\n" +
        "  const commands: Command[] = [];\n" +
        "  commands.length = 0;\n" +
        "  commands.push(command(3, 1, 7));\n" +
        "  let total = 0;\n" +
        "  for (let i = 0; i < commands.length; i++) {\n" +
        "    const item = commands[i]!;\n" +
        "    if (item.kind === 1) total += item.entity * item.value;\n" +
        "  }\n" +
        "  return total;\n" +
        "}\n" +
        "globalThis.__r = f();",
    );
    expect(evalResult(out.code)).toBe(21);
    expect(decisions(out).filter((d) => d.status === "applied").length).toBe(1);
    expect(out.code).toContain("__hylo_cmd");
    expect(out.code).not.toContain("commands.push");
    expect(out.code).not.toContain("const item");
  });

  it("does not scalar-replace a command buffer that escapes", () => {
    const out = run(
      "function f() {\n" +
        "  const commands = [] as { entity: number; kind: number; value: number }[];\n" +
        "  commands.push({ entity: 1, kind: 1, value: 2 });\n" +
        "  return commands;\n" +
        "}\n" +
        "globalThis.__r = f()[0].value;",
    );
    expect(evalResult(out.code)).toBe(2);
    expect(decisions(out).filter((d) => d.status === "applied").length).toBe(0);
    expect(decisions(out)[0]?.reason).toContain("escapes");
  });
});
