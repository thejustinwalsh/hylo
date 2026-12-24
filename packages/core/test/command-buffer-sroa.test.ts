import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import type { DecisionRecord } from "../src/decision.ts";
import { transform } from "../src/transform.ts";
import { createCommandBufferSroaPass } from "../src/passes/command-buffer-sroa.ts";

// The rewrite stands on Array.prototype.push being the built-in. These tests
// state that, and check the rest of the proof.
const commandBufferSroaPass = createCommandBufferSroaPass({ builtinPrototypes: true });
import { differential } from "./differential.ts";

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

  const fill = "const b = []; for (let i = 0; i < 3; i++) { b.push({ x: i, y: i * 2 }); }";
  it.each([
    [
      "destructuring",
      `${fill} let r = 0; for (let i = 0; i < b.length; i++) { const { x, y } = b[i]; r += x + y; } return r;`,
    ],
    ["a direct field read", `${fill} return b[1].y;`],
    ["a returned command", `${fill} return b[2];`],
    ["a command passed to a function", `${fill} const c = b[1]; return JSON.stringify(c);`],
    ["a field write", `${fill} const c = b[1]; c.x = 9; return b[1].x;`],
    ["an element write", `${fill} b[0] = { x: 5, y: 5 }; const c = b[0]; return c.x;`],
    ["a changing index", `${fill} let i = 0; { const c = b[i]; i++; return c.x; }`],
    ["a computed index", `${fill} let i = 0; { const c = b[i++]; return c.x + c.y + i; }`],
    [
      "different fields",
      "const b = []; { b.push({ x: 1 }); b.push({ y: 2 }); } const c = b[1]; return [c.x, c.y];",
    ],
    ["a missing field", `${fill} const c = b[1]; return c.toString();`],
    ["the result of push", "const b = []; const n = b.push({ x: 1 }); return n;"],
    [
      "push in an arrow body",
      "const b = []; [1, 2].forEach((x) => b.push({ x })); const c = b[1]; return c.x;",
    ],
    ["a length update", `${fill} b.length--; return b.length;`],
    ["a reset while in use", `${fill} { const c = b[1]; b.length = 0; return c.y; }`],
    [
      "a reset in a closure",
      `${fill} const clear = () => { b.length = 0; }; const c = b[1]; clear(); return c.y;`,
    ],
  ])("keeps the result of %s", (_, body) => {
    const code = `function f() { ${body} }\nglobalThis.__r = f();`;
    const out = run(code);
    expect(evalResult(out.code)).toEqual(evalResult(code));
    expect(decisions(out).map((d) => d.status)).toEqual(["skipped"]);
  });

  it("leaves a module-level command buffer alone", () => {
    const code =
      "const b = [];\nfor (let i = 0; i < 3; i++) { b.push({ x: i }); }\n" +
      "globalThis.__r = 0;\nfor (let i = 0; i < b.length; i++) { const c = b[i]; globalThis.__r += c.x; }\n";
    expect(evalResult(run(code).code)).toBe(3);
  });
});

describe("field arrays hold what the objects held", () => {
  const read =
    "const out: unknown[] = []; for (let i = 0; i < buf.length; i++) { const c = buf[i]; out.push(c.a, c.b); } return out;";
  const cases: readonly [name: string, code: string, applied: number, fileName?: string][] = [
    [
      "a field value pushes to the same buffer",
      `function probe() { const buf: any[] = []; const inner = () => { buf.push({ a: 1, b: 2 }); return 20; }; { buf.push({ a: 10, b: inner() }); } ${read} }`,
      1,
    ],
    [
      "a helper computes a field from its parameters",
      `function mk(x: number, y: number) { return { a: x, b: x * y }; }\nfunction probe() { const buf: any[] = []; { buf.push(mk(2, 3)); } ${read} }`,
      0,
    ],
    [
      "a helper lists its fields in another order than its parameters",
      `function mk(x: number, y: number) { return { b: y, a: x }; }\nfunction probe() { const log: unknown[] = []; const f = (v: number) => { log.push(v); return v; }; const buf: any[] = []; { buf.push(mk(f(1), f(2))); } for (let i = 0; i < buf.length; i++) { const c = buf[i]; log.push(c.a, c.b); } return log; }`,
      1,
    ],
    [
      "a helper ignores an argument that still has to run",
      `function mk(x: number, y: number) { return { a: x }; }\nfunction probe() { const log: unknown[] = []; const f = (v: number) => { log.push(v); return v; }; const buf: any[] = []; { buf.push(mk(f(1), f(2))); } for (let i = 0; i < buf.length; i++) { const c = buf[i]; log.push(c.a); } return log; }`,
      1,
    ],
    [
      "a helper stores one argument in two fields",
      `function mk(x: number) { return { a: x, b: x }; }\nfunction probe() { let n = 0; const buf: any[] = []; { buf.push(mk(n++)); } let r = 0; for (let i = 0; i < buf.length; i++) { const c = buf[i]; r += c.a + c.b; } return [n, r]; }`,
      1,
    ],
    [
      "a closure keeps a command after the index has moved",
      "function probe() { const buf: any[] = []; { buf.push({ a: 1 }); buf.push({ a: 2 }); } const fns: any[] = []; for (var i = 0; i < buf.length; i++) { const c = buf[i]; fns.push(() => c.a); } return fns.map((f) => f()); }",
      0,
    ],
    [
      "a closure keeps a command after the buffer is emptied",
      "function probe() { const buf: any[] = []; { buf.push({ a: 1 }); } let later: any; { const c = buf[0]; later = () => c.a; } { buf.length = 0; } return later(); }",
      0,
    ],
    [
      "a repeated key still evaluates both values",
      "function probe() { let n = 0; const buf = []; { buf.push({ a: n++, a: 5 }); } let r = 0; for (let i = 0; i < buf.length; i++) { const c = buf[i]; r += c.a; } return [n, r]; }",
      0,
      "probe.js",
    ],
    [
      "a field value that throws stores nothing",
      "function probe() { const buf: any[] = []; const bad = (): number => { throw 1; }; try { buf.push({ a: 1, b: bad() }); } catch (e) {} return buf.length; }",
      1,
    ],
    [
      "the index name is declared again inside the block",
      "function probe() { const buf: any[] = []; { buf.push({ a: 1 }); buf.push({ a: 2 }); } const i = 0; let r = 0; { const c = buf[i]; { const i = 1; r += c.a + i; } } return r; }",
      0,
    ],
    [
      "a function field is named after its key",
      'function probe() { const buf = []; { buf.push({ f: () => 1 }); } let s = ""; for (let i = 0; i < buf.length; i++) { const c = buf[i]; s += c.f.name; } return s; }',
      0,
      "probe.js",
    ],
  ];
  it.each(cases)("%s", (_name, code, count, fileName) => {
    const { applied } = differential(code, [commandBufferSroaPass], fileName ? { fileName } : {});
    expect(applied.length).toBe(count);
  });
});
