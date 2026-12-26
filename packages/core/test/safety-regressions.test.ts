/**
 * One small program for every miscompile the safety review found. Each bug
 * has a test of the hostile program, which must keep its behaviour, and a
 * test of a harmless neighbour, which must still be optimized.
 *
 * A declared type is never the evidence: most programs here are JavaScript,
 * and the TypeScript ones declare types that are wrong on purpose.
 */
import { createStradaOracle } from "@hylo/oracle-strada";
import { describe, expect, it, vi } from "vitest";
import { defaultOptimizationPasses, optimizationPassesAssuming } from "../src/default-passes.ts";
import type { Pass } from "../src/pass.ts";
import { createCommandBufferSroaPass } from "../src/passes/command-buffer-sroa.ts";
import { hoistReusePass } from "../src/passes/hoist-reuse.ts";
import { inlinePass } from "../src/passes/inline.ts";
import { createLoopBoundCachePass, loopBoundCachePass } from "../src/passes/loop-bound-cache.ts";
import { loopUnrollPass } from "../src/passes/loop-unroll.ts";
import { createScratchElisionPass, scratchElisionPass } from "../src/passes/scratch-elision.ts";
import {
  createShapeStabilizationPass,
  shapeStabilizationPass,
} from "../src/passes/shape-stabilization.ts";
import { simplifyPass } from "../src/passes/simplify.ts";
import { transform, type TransformOptions } from "../src/transform.ts";
import { run } from "./fuzz/harness.ts";

const TRUSTING = { builtinPrototypes: true } as const;

interface Outcome {
  /** The optimizations that were applied. */
  readonly applied: string[];
  readonly code: string;
  readonly skipped: string[];
}

/**
 * Optimize a program that defines `probe(H)` and require the same trace as
 * the program as written, with no fuse and with a fuse at each point of the
 * run. See fuzz/harness.ts for what a trace records.
 */
function same(
  source: string,
  passes: readonly Pass[],
  options: { fileName?: string; strategy?: TransformOptions["strategy"] } = {},
): Outcome {
  const fileName = options.fileName ?? "probe.js";
  const plain = fileName.endsWith(".ts")
    ? transform({ code: source, fileName }, { createOracle: createStradaOracle }).code
    : source;
  const result = transform(
    { code: source, fileName },
    {
      createOracle: createStradaOracle,
      passes,
      ...(options.strategy ? { strategy: options.strategy } : {}),
    },
  );
  const reference = run(plain);
  expect(reference.trace, "the program as written must run").not.toMatch(/did not run|timeout/);
  for (let fuse = 0; fuse <= Math.min(reference.ticks, 16); fuse++) {
    expect(run(result.code, { fuse }).trace, `fuse ${fuse}\n${result.code}`).toBe(
      run(plain, { fuse }).trace,
    );
  }
  return {
    applied: result.decisions.filter((d) => d.status === "applied").map((d) => d.optimization),
    skipped: result.decisions
      .filter((d) => d.status === "skipped")
      .map((d) => d.proof?.blockingPredicate ?? d.reason),
    code: result.code,
  };
}

// The first test builds a compiler program, which is slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

describe("inline: an argument keeps its place in the order of evaluation", () => {
  const pick = "function pick(c, v) { return c ? v : 0; }\n";

  it("does not drop a getter the callee would skip", () => {
    const { code } = same(
      pick + "function probe(H) { const p = H.go(1, 5, 6); return pick(false, p.x); }",
      [inlinePass],
    );
    // The argument is evaluated once, before the body, whatever the condition.
    expect(code).not.toMatch(/false \? p\.x/);
  });

  it("keeps the throw of a read on null, whatever the declared type says", () => {
    same(
      "interface P { x: number }\n" +
        "function pick(c: boolean, v: number) { return c ? v : 0; }\n" +
        "function probe(H: any) { const p = null as unknown as P; try { return pick(false, p.x); } catch (e) { return H.caught(e); } }",
      [inlinePass],
      { fileName: "probe.ts" },
    );
  });

  it("does not drop a `valueOf` call in an argument the callee would skip", () => {
    same(pick + "function probe(H) { const o = H.vo(1, 2); return pick(false, o + 1); }", [
      inlinePass,
    ]);
  });

  it("keeps the order of a name read too early and a call", () => {
    same(
      "function second(a, b) { return b; }\n" +
        "function probe(H) { try { return second(late, H.v(1, 1)); } catch (e) { H.caught(e); } let late = 1; return late; }",
      [inlinePass],
    );
  });

  it("does not move a read past a call that changes what it reads", () => {
    same(
      "function sub(a, b) { return b - a; }\n" +
        "function probe(H) { let n = 1; const bump = () => { n += 10; return 1; }; return sub(n, bump()); }",
      [inlinePass],
    );
  });

  it("does not copy an argument that converts with an effect", () => {
    same("function twice(a) { return a + a; }\nfunction probe(H) { return twice(H.vo(1, 2)); }", [
      inlinePass,
    ]);
  });

  it("still inlines a call with literal arguments", () => {
    const { applied } = same(pick + "function probe(H) { return pick(true, 5); }", [inlinePass]);
    expect(applied).toEqual(["inline"]);
  });

  it("still inlines a call whose argument is used once, first and always", () => {
    const { applied, code } = same(
      "function half(a) { return a / 2; }\nfunction probe(H) { return half(H.v(1, 8)); }",
      [inlinePass],
    );
    expect(applied).toEqual(["inline"]);
    expect(code.replace(/\s+/g, " ")).toContain("(H.v(1, 8) / 2)");
  });
});

describe("inline: an argument is one operand, whatever surrounds its parameter", () => {
  it("keeps a negative argument whole under `**`, which rejects a bare `-1 ** 2`", () => {
    const { applied, code } = same(
      "function sq(a) { return a ** 2; }\nfunction probe(H) { return [sq(-3), sq(-H.v(1, 2)), sq(2 + 1)]; }",
      [inlinePass],
    );
    expect(applied).toContain("inline");
    expect(code.replace(/\s+/g, " ")).toContain("(-3) ** 2");
  });

  it("keeps the throw of a read on the result of an optional chain", () => {
    same(
      "function c(p) { return p.c; }\nfunction probe(H) { const o = H.v(1, undefined); try { return c(o?.b); } catch (e) { return H.caught(e); } }",
      [inlinePass],
    );
  });

  it("keeps a compound argument whole under a tighter operator", () => {
    const { applied } = same(
      "function twice(a, b) { return a * b; }\nfunction neg(a) { return -a; }\nfunction probe(H) { const n = H.v(1, 4); return [twice(n + 1, n - 1), neg(n - 7), twice(n ? 2 : 3, 5)]; }",
      [inlinePass],
    );
    expect(applied).toContain("inline");
  });
});

describe("inline: a helper with locals needs plain primitive arguments", () => {
  const affine =
    "function affine(x, scale) { const doubled = x * scale; const shifted = doubled + 3; return shifted * shifted; }\n";

  it("leaves the call alone when an argument converts with an effect", () => {
    const { applied } = same(affine + "function probe(H) { return affine(H.vo(1, 2), 5); }", [
      inlinePass,
    ]);
    expect(applied).toEqual([]);
  });

  it("leaves the call alone when a parameter is only declared to be a number", () => {
    const { applied } = same(
      "function affine(x: number, scale: number) { const doubled = x * scale; return doubled + doubled; }\n" +
        "function probe(H: any) { const v: number = H.vo(1, 2); return affine(v, 5); }",
      [inlinePass],
      { fileName: "probe.ts" },
    );
    expect(applied).toEqual([]);
  });

  it("still inlines for literal arguments and for locals that hold numbers", () => {
    const { applied } = same(
      affine + "function probe(H) { let n = 2; n += 1; return affine(2, 5) + affine(n, n * 2); }",
      [inlinePass],
    );
    expect(applied).toEqual(["inline", "inline"]);
  });
});

describe("inline: a body moves only between code of the same strictness", () => {
  it("keeps the throw of a strict helper called from sloppy code", () => {
    const { applied } = same(
      'function set(o, a) { "use strict"; o.x = a; }\n' +
        "function probe(H) { const o = Object.freeze({ x: 0 }); try { set(o, 1); } catch (e) { H.caught(e); } return o.x; }",
      [inlinePass],
    );
    expect(applied).toEqual([]);
  });

  it("still inlines when both sides are sloppy", () => {
    const { applied } = same(
      "function set(o, a) { o.x = a; }\nfunction probe(H) { const o = { x: 0 }; set(o, 1); return o.x; }",
      [inlinePass],
    );
    expect(applied).toEqual(["inline"]);
  });
});

describe("inline: the helper's name must always mean the same function", () => {
  it("does not inline a helper that is assigned", () => {
    const { applied } = same(
      "function h(a, b) { return a + b; }\n" +
        "function probe(H) { h = function () { H.t(1); return 9; }; return h(1, 2); }",
      [inlinePass],
    );
    expect(applied).toEqual([]);
  });

  it("does not inline a helper that is declared twice", () => {
    const { applied } = same(
      "function h(a, b) { return a + b; }\nfunction probe(H) { return h(1, 2); }\nfunction h(a, b) { return a - b; }",
      [inlinePass],
    );
    expect(applied).toEqual([]);
  });
});

describe("shape-stabilization: an assignment consults Object.prototype", () => {
  const built = "const o = {}; o.zz = 1; o.b = 2; return [Object.keys(o), o.zz];";

  it("keeps the call of an inherited setter", () => {
    const { applied } = same(
      `function probe(H) { Object.defineProperty(Object.prototype, "zz", { set(v) { H.log("set", v); }, configurable: true }); ${built} }`,
      [shapeStabilizationPass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps the refusal of an inherited read-only property", () => {
    same(
      `function probe(H) { Object.defineProperty(Object.prototype, "zz", { value: 7, writable: false, configurable: true }); ${built} }`,
      [shapeStabilizationPass],
    );
  });

  it("folds nothing unless the caller vouches for the prototypes", () => {
    expect(same(`function probe(H) { ${built} }`, [shapeStabilizationPass]).applied).toEqual([]);
    expect(
      same(`function probe(H) { ${built} }`, [createShapeStabilizationPass(TRUSTING)]).applied,
    ).toEqual(["shape-stabilization"]);
  });

  it("does not fold an assignment to `__proto__` even then", () => {
    const { applied } = same(
      "function probe(H) { const o = {}; o.__proto__ = { zz: 1 }; o.b = 2; return [Object.keys(o), o.zz]; }",
      [createShapeStabilizationPass(TRUSTING)],
    );
    expect(applied).toEqual([]);
  });
});

describe("shape-stabilization: a statement an earlier pass rewrote is not folded", () => {
  const program =
    "function u(p) { return p.zz; }\nfunction probe(H) { const o = {}; o.w = H.v(1, 1) & u(H.go(2, 0.5, 3)); return o.w; }";

  it("does not evaluate the value twice when inline ran first", () => {
    // Found by fuzz seed 6151: the fold copied the statement as parsed into
    // the literal, and the copy that inline had made stayed where it was.
    const { applied } = same(program, [inlinePass, createShapeStabilizationPass(TRUSTING)]);
    expect(applied).toEqual(["inline"]);
  });

  it("still folds when it runs first", () => {
    const { applied } = same(program, [createShapeStabilizationPass(TRUSTING), inlinePass]);
    expect(applied).toContain("shape-stabilization");
  });
});

describe("scratch-elision: a field the literal lacks belongs to Object.prototype", () => {
  it("keeps the call of an inherited setter and getter", () => {
    const { applied } = same(
      'function probe(H) { Object.defineProperty(Object.prototype, "zz", { set(v) { H.log("set", v); }, get() { H.t(1); return 7; }, configurable: true }); const o = { a: 1 }; o.zz = 5; return o.zz + o.a; }',
      [scratchElisionPass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps the read of a property added to the prototype", () => {
    same(
      "function probe(H) { Object.prototype.zz = 9; const o = { a: 1 }; const r = o.zz; o.zz = 2; return [r, o.zz, o.a]; }",
      [scratchElisionPass],
    );
  });

  it.each(["o.zz", 'o["zz"]'])("keeps a delete through the wrapped reference %s", (field) => {
    same(
      `function probe(H) { let reads = 0; Object.defineProperty(Object.prototype, "zz", { get() { reads++; return 7; }, configurable: true }); const o = { zz: 1 }; delete ((${field})); const unused = ${field}; return reads; }`,
      defaultOptimizationPasses,
    );
  });

  it("still replaces an object whose literal defines every field used", () => {
    const { applied } = same(
      "function probe(H) { Object.prototype.zz = 9; const o = { a: 1, b: H.v(1, 2) }; o.a = o.b + 1; return o.a + o.b; }",
      [scratchElisionPass],
    );
    expect(applied).toEqual(["scratch-elision"]);
  });

  it("replaces an object built field by field only when the caller vouches", () => {
    const source = "function probe(H) { const o = {}; o.a = 1; o.b = o.a + 2; return o.a + o.b; }";
    expect(same(source, [scratchElisionPass]).applied).toEqual([]);
    expect(same(source, [createScratchElisionPass(TRUSTING)]).applied).toEqual(["scratch-elision"]);
  });

  it("keeps the throw when a hoisted function reads the object before it exists", () => {
    const { applied } = same(
      "function probe(H) { try { return g(); } catch (e) { return H.caught(e); } function g() { function f() { return o.y; } const o = { x: f(), y: 1 }; return o.x + o.y; } }",
      [scratchElisionPass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps an object that `using` must dispose", () => {
    const { applied } = same(
      'function probe(H) { { using d = { x: 1, [Symbol.dispose]() { H.t(1); } }; H.log("x", d.x); } return 0; }',
      [scratchElisionPass],
    );
    expect(applied).toEqual([]);
  });
});

describe("tuple-sroa: an element the literal lacks belongs to Array.prototype", () => {
  it("keeps the tuple as the receiver of a wrapped template tag", () => {
    same("function probe(H) { const t = [function() { return this[1]; }, 7]; return (t[0])``; }", [
      scratchElisionPass,
    ]);
  });

  it.each(["++(t.length);", "(t.length)--;", "[(t.length)] = [1];", "for ((t.length) of [1]) {}"])(
    "keeps length mutations through %s",
    (mutation) => {
      same(`function probe(H) { const t = [1, 2]; ${mutation} return [t.length, t[0]]; }`, [
        scratchElisionPass,
      ]);
    },
  );

  it("still replaces a tuple when its wrapped length is only read", () => {
    const { applied } = same("function probe(H) { const t = [1, 2]; return (t.length) + t[0]; }", [
      scratchElisionPass,
    ]);
    expect(applied).toContain("tuple-sroa");
  });

  it("keeps a read past the end and a read of a hole", () => {
    same("function probe(H) { Array.prototype[2] = 7; const t = [1, 2]; return t[0] + t[2]; }", [
      scratchElisionPass,
    ]);
    same("function probe(H) { Array.prototype[1] = 7; const t = [1, , 3]; return t[0] + t[1]; }", [
      scratchElisionPass,
    ]);
  });

  it("still replaces a tuple read inside its bounds", () => {
    const { applied } = same(
      "function probe(H) { Array.prototype[2] = 7; const t = [H.v(1, 1), 2]; return t[0] + t[1]; }",
      [scratchElisionPass],
    );
    expect(applied).toEqual(["tuple-sroa"]);
  });
});

describe("command-buffer-sroa: every command read must exist", () => {
  const pass = createCommandBufferSroaPass(TRUSTING);
  const fill = "const buf = []; buf.push({ a: 1, b: 2 }); buf.push({ a: 3, b: 4 });";

  it("keeps the throw of a read past the end", () => {
    const { applied } = same(
      `function probe(H) { ${fill} try { const c = buf[3]; H.log("a", c.a); } catch (e) { H.caught(e); } buf.length = 0; return 0; }`,
      [pass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps the throw after the buffer grows with holes", () => {
    const { applied } = same(
      `function probe(H) { ${fill} buf.length = 3; try { for (let i = 0; i < buf.length; i++) { const c = buf[i]; H.log("a", c.a); } } catch (e) { H.caught(e); } return 0; }`,
      [pass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps the throw of a loop that runs one past the end", () => {
    const { applied } = same(
      `function probe(H) { ${fill} try { for (let i = 0; i <= buf.length; i++) { const c = buf[i]; H.log("a", c.a); } } catch (e) { H.caught(e); } buf.length = 0; return 0; }`,
      [pass],
    );
    expect(applied).toEqual([]);
  });

  it("splits the buffer when a loop bound shows each command exists", () => {
    const { applied } = same(
      `function probe(H) { ${fill} for (let i = 0; i < buf.length; i++) { const c = buf[i]; H.log("a", c.a + c.b); } buf.length = 0; return 0; }`,
      [pass],
    );
    expect(applied).toEqual(["command-buffer-sroa"]);
  });

  it("splits nothing unless the caller vouches for Array.prototype.push", () => {
    const source = `function probe(H) { const push = Array.prototype.push; Array.prototype.push = function (...items) { H.log("push", items.length); return push.apply(this, items); }; ${fill} for (let i = 0; i < buf.length; i++) { const c = buf[i]; H.log("a", c.a + c.b); } buf.length = 0; return 0; }`;
    expect(same(source, [createCommandBufferSroaPass()]).applied).toEqual([]);
  });
});

describe("loop-bound-cache: a use that Array.prototype answers may change the length", () => {
  const body = (use: string) =>
    `const a = [1, 2, 3, 4]; let c = 0; for (let i = 0; i < a.length; i++) { ${use} c++; } return c;`;

  it("keeps the bound when an inherited index getter shrinks the array", () => {
    const { applied } = same(
      `function probe(H) { let a; Object.defineProperty(Array.prototype, "9", { get() { H.t(1); this.length = 2; return 0; }, configurable: true }); { ${body('H.log("e", a[9]);').replace("const a = ", "a = ")} } }`,
      [loopBoundCachePass],
    );
    expect(applied).toEqual([]);
  });

  it("keeps the bound when the array is spread, which calls the iterator", () => {
    const source = `function probe(H) { ${body('H.log("n", [...a].length);')} }`;
    expect(same(source, [loopBoundCachePass]).applied).toEqual([]);
    expect(same(source, [createLoopBoundCachePass(TRUSTING)]).applied).toEqual([
      "loop-bound-cache",
    ]);
  });

  it("still caches when the loop reads only `a[i]` and `a.length`", () => {
    const { applied } = same(`function probe(H) { ${body('H.log("e", a[i]);')} }`, [
      loopBoundCachePass,
    ]);
    expect(applied).toEqual(["loop-bound-cache"]);
  });
});

describe("dead-code-elimination: a discarded value may not do anything", () => {
  it("keeps `using` and `await using`, which dispose at the end of the block", () => {
    const sync = same(
      'function probe(H) { const res = { [Symbol.dispose]() { H.t(1); } }; { using d = res; H.log("body"); } return 0; }',
      [simplifyPass],
    );
    expect(sync.code).toContain("using d = res");
    const asynchronous = same(
      "function probe(H) { return 0; }\n" +
        'async function probeAsync(H) { const res = { [Symbol.asyncDispose]() { H.t(1); } }; await using d = res; H.log("body"); return 1; }',
      [simplifyPass],
    );
    expect(asynchronous.code).toContain("await using d = res");
  });

  it("keeps an unused read that runs a getter or a proxy trap", () => {
    same("function probe(H) { const p = H.go(1, 2, 3); const unused = p.x; return 0; }", [
      simplifyPass,
    ]);
    same(
      "interface P { x: number }\nfunction probe(H: any) { const p: P = H.px(1, { x: 1 }); const unused = p.x; return 0; }",
      [simplifyPass],
      { fileName: "probe.ts" },
    );
  });

  it.each(["(o.install)()", "(o.install)``"])(
    "keeps a getter installed through the wrapped reference %s",
    (call) => {
      same(
        `function probe(H) { let reads = 0; const o = { x: 1, install: function() { Object.defineProperty(this, "x", { get() { reads++; return 2; } }); } }; ${call}; const unused = o.x; return reads; }`,
        defaultOptimizationPasses,
      );
    },
  );

  it("keeps a getter installed through a type-asserted method", () => {
    same(
      'function probe(H: unknown) { let reads = 0; const o = { x: 1, install: function() { Object.defineProperty(this, "x", { get() { reads++; return 2; } }); } }; (o.install as () => void)(); const unused = o.x; return reads; }',
      defaultOptimizationPasses,
      { fileName: "probe.ts" },
    );
  });

  it("keeps an unused value that converts with an effect or can throw", () => {
    same("function probe(H) { const v = H.vo(1, 2); const unused = v + 1; return 0; }", [
      simplifyPass,
    ]);
    same(
      "function probe(H) { try { const unused = 1n + 1; } catch (e) { return H.caught(e); } return 0; }",
      [simplifyPass],
    );
  });

  it("keeps an unused read of a name that is not set yet", () => {
    same(
      "function probe(H) { try { const unused = late; } catch (e) { return H.caught(e); } let late = 1; return late; }",
      [simplifyPass],
    );
  });

  it("still removes an unused value that is plain arithmetic on numbers", () => {
    const { applied, code } = same(
      "function probe(H) { const a = 2; const unused = a * 3 + 1; return a; }",
      [simplifyPass],
    );
    expect(applied).toContain("dead-code-elimination");
    expect(code).not.toContain("unused");
  });

  it("still removes an unused read of a local literal's own field", () => {
    const { code } = same(
      "function probe(H) { const o = { x: 1 }; const unused = (o.x); return o.x; }",
      [simplifyPass],
    );
    expect(code).not.toContain("unused");
  });
});

describe("loop-unroll: a named constant counts only where its declaration has run", () => {
  it("keeps the throw of a function called before the constant is set", () => {
    const { applied } = same(
      "function probe(H) { function f() { let s = 0; for (let i = 0; i < K; i++) s += H.v(i, i); return s; } let r; try { r = f(); } catch (e) { r = H.caught(e); } const K = 3; return [r, f()]; }",
      [loopUnrollPass],
    );
    expect(applied).toEqual([]);
  });

  it("still unrolls when every call comes after the declaration", () => {
    const { applied } = same(
      "function probe(H) { const K = 3; function f() { let s = 0; for (let i = 0; i < K; i++) s += H.v(i, i); return s; } return f(); }",
      [loopUnrollPass],
    );
    expect(applied).toEqual(["loop-unroll"]);
  });
});

describe("hoist-reuse: an object that can reach other code is not reused", () => {
  it("does not reuse an object that `==` hands to its own `valueOf`", () => {
    const { applied } = same(
      "function eq(p, q) { return p == q ? p.x : p.y; }\n" +
        "function grab() { K.keep(this); return 1; }\n" +
        "let K;\n" +
        'function probe(H) { K = H; for (let i = 0; i < 3; i++) { const v = { x: i, y: i * 2, valueOf: grab }; H.log("eq", eq(v, 1)); } return 0; }',
      [hoistReusePass],
    );
    expect(applied).toEqual([]);
  });

  it("still reuses an object that a helper only compares by identity and reads", () => {
    const { applied } = same(
      "function eq(p, q) { return p === q ? p.x : p.y; }\n" +
        'function probe(H) { for (let i = 0; i < 3; i++) { const v = { x: i, y: i * 2 }; H.log("eq", eq(v, 1)); } return 0; }',
      [hoistReusePass],
    );
    expect(applied).toEqual(["hoist-reuse"]);
  });

  it("gives a literal with a `toString` or `valueOf` function the same behaviour", () => {
    same(
      "function show(p) { return p.x + p.y; }\n" +
        'function probe(H) { for (let i = 0; i < 3; i++) { const v = { x: i, y: 1, toString: function named() { H.keep(this); return "s"; } }; H.log("s", show(v)); H.log("s", v + ""); } return 0; }',
      defaultOptimizationPasses,
    );
    same(
      "function add(p) { return p + 1; }\n" +
        'function probe(H) { for (let i = 0; i < 3; i++) { const v = { x: i, y: 1, valueOf: function named() { H.keep(this); return 2; } }; H.log("s", add(v)); } return 0; }',
      defaultOptimizationPasses,
    );
  });
});

describe("a helper that returns `this`", () => {
  it("behaves the same in sloppy and in strict JavaScript", () => {
    const body =
      "function self() { return this; }\n" +
      "function probe(H) { const o = { x: 1, self }; const r = []; for (let i = 0; i < 3; i++) { const p = { x: i, y: 1, self }; r.push(p.self().x); H.keep(p.self()); } return [o.self() === o, self.call(o) === o, typeof self(), r]; }";
    same(body, defaultOptimizationPasses);
    same('"use strict";\n' + body, defaultOptimizationPasses);
    same(body, optimizationPassesAssuming(TRUSTING), { strategy: "fixpoint" });
  });
});

describe("the gate in emit: a file with direct eval or `with` is emitted as written", () => {
  it("applies no pass to a file with a direct eval", () => {
    const { applied, skipped } = same(
      'function probe(H) { const o = { x: 1, y: 2 }; const v = 3; return [eval("typeof o + typeof v"), o.x + o.y]; }',
      defaultOptimizationPasses,
    );
    expect(applied).toEqual([]);
    expect(skipped).toEqual([
      "the file uses direct eval or with, which can reach any variable by name",
    ]);
  });

  it("applies no pass to a file with a `with` statement", () => {
    const { applied } = same(
      "function probe(H) { const o = { x: 1, y: 2 }; const s = { o: { x: 5, y: 5 } }; with (s) { return o.x + o.y; } }",
      defaultOptimizationPasses,
    );
    expect(applied).toEqual([]);
  });

  it("still optimizes a file that only calls eval indirectly", () => {
    const { applied } = same(
      'function probe(H) { const o = { x: 1, y: 2 }; return [(0, eval)("1 + 1"), o.x + o.y]; }',
      defaultOptimizationPasses,
    );
    expect(applied).toContain("scratch-elision");
  });
});

describe("emit: JavaScript comes out meaning what it meant going in", () => {
  const identity = (code: string, fileName: string) =>
    transform({ code, fileName }, { createOracle: createStradaOracle }).code;

  it("does not make sloppy JavaScript strict", () => {
    const source = "function probe(H) { undeclared = 1; return typeof this; }\n";
    expect(identity(source, "probe.js")).not.toContain("use strict");
    expect(run(identity(source, "probe.js")).trace).toBe(run(source).trace);
  });

  it("keeps a strict file strict", () => {
    const source = '"use strict";\nfunction probe(H) { return typeof this; }\n';
    expect(identity(source, "probe.js")).toContain('"use strict"');
  });

  it("keeps TypeScript strict, as the project's compiler settings ask", () => {
    expect(identity("function probe(H: any) { return 1; }\n", "probe.ts")).toContain("use strict");
  });

  it("adds no module marker to a CommonJS or module file", () => {
    const source = "var x = 1;\n";
    expect(identity(source, "dep.cjs")).toBe(source);
    expect(identity(source, "dep.mjs")).toBe(source);
  });

  it("does not lower `using` in JavaScript to helper calls", () => {
    const source =
      "function probe(H) { Array.prototype.pop = function () { H.t(3); }; { using d = { [Symbol.dispose]() { H.t(8); } }; } return 0; }\n";
    expect(identity(source, "probe.js")).toContain("using d =");
    expect(run(identity(source, "probe.js")).trace).toBe(run(source).trace);
  });
});

describe("loop-unroll keeps what the loop did", () => {
  it("gives each turn its own binding for a closure, and leaves a `var` loop alone", () => {
    same(
      "function probe(H) { const fs = []; for (let i = 0; i < 3; i++) { fs.push(() => i); } return fs.map((f) => f()); }",
      [loopUnrollPass],
    );
    same(
      "function probe(H) { const fs = []; for (var i = 0; i < 3; i++) { fs.push(() => i); } return fs.map((f) => f()); }",
      [loopUnrollPass],
    );
  });
});

describe("names that the module loader declares", () => {
  it("optimizes a CommonJS file that reads `module` and `exports` on their own", () => {
    // The checker gives `exports` the file as its declaration. A pass once
    // crashed asking where that declaration sits.
    for (const fileName of ["probe.cjs", "probe.js"]) {
      const out = transform(
        {
          code: "const before = [exports, module];\nexports.half = function (a) { return a / 2; };\nmodule.exports.two = 1 + 1;\n",
          fileName,
        },
        { createOracle: createStradaOracle, passes: defaultOptimizationPasses },
      );
      expect(out.code).toContain("const before = [exports, module]");
      expect(out.code).toContain("module.exports.two = 2");
    }
  });
});
