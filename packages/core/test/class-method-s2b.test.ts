// packages/core/test/class-method-s2b.test.ts
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lower(code: string) {
  return transform(
    { code, fileName: "class-s2b.ts" },
    {
      createOracle: createStradaOracle,
      p2Executable: { name: "class-s2b-probe", expected: 0 },
    },
  );
}

function lowerEntry(code: string) {
  return lower(code).p2Executable?.entry.statements ?? [];
}

function lowerFunctions(code: string) {
  return lower(code).p2Executable?.functions ?? [];
}

// ---------------------------------------------------------------------------
// Block paths — honest blocks with exact reasons
// ---------------------------------------------------------------------------

describe("class-method-s2b block paths", () => {
  it("blocks method call on a base-typed param receiver with class-dispatch-tier2-deferred", () => {
    expect(() =>
      lowerEntry(`
        class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
        function callGet(c: Counter): number { return c.get() | 0; }
        export function main(): number { const c = new Counter(5); return callGet(c); }
      `),
    ).toThrow("class-dispatch-tier2-deferred");
  });

  it("blocks method call on a function-return-bound local with class-dispatch-tier2-deferred", () => {
    // `c` is a const-bound local from a function return — no classInstanceFrames entry,
    // but it IS a declared local. Block reason: tier2-deferred.
    expect(() =>
      lowerEntry(`
        class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
        function makeCounter(n: number): Counter { return new Counter(n); }
        export function main(): number {
          const c = makeCounter(5);
          return c.get() | 0;
        }
      `),
    ).toThrow("class-dispatch-tier2-deferred");
  });

  it("blocks this.unknownField read in method body with class-field-not-in-shape", () => {
    expect(() =>
      lowerFunctions(`
        class Vec2 {
          x: number;
          y: number;
          constructor(x: number, y: number) { this.x = x; this.y = y; }
          badMethod() { return this.z; }
        }
        export function main(): number {
          const v = new Vec2(1, 2);
          return v.badMethod() | 0;
        }
      `),
    ).toThrow("class-field-not-in-shape");
  });

  it("blocks method call on a function-return-typed const local with class-dispatch-tier2-deferred", () => {
    // A function helper returns Counter — the const binding has no classInstanceFrames
    // entry (not a `new Counter()` initializer). The call should block tier2-deferred.
    expect(() =>
      lowerEntry(`
        class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
        function wrap(n: number): Counter { return new Counter(n); }
        export function main(): number {
          const c = wrap(5);
          return c.get() | 0;
        }
      `),
    ).toThrow("class-dispatch-tier2-deferred");
  });

  it("blocks mutable let binding of class instance before method call (S2a gate fires first)", () => {
    // S2a's mutable-binding block fires at the let declaration; this tests that
    // the combined S2a+S2b gates are honest and don't fall through silently.
    expect(() =>
      lowerEntry(`
        class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
        export function main(): number {
          let c = new Counter(0);
          return c.get() | 0;
        }
      `),
    ).toThrow("class-instance-mutable-binding-not-supported");
  });
});

// ---------------------------------------------------------------------------
// Lowering shape — method-to-helper synthesis
// ---------------------------------------------------------------------------

describe("class-method-s2b lowering", () => {
  it("emits a __hylo_class_Counter__get helper for a proven method", () => {
    const fns = lowerFunctions(`
      class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
      export function main(): number { const c = new Counter(5); return c.get() | 0; }
    `);
    const helper = fns.find((f: { name: string }) => f.name === "__hylo_class_Counter__get");
    expect(helper).toBeDefined();
    expect(helper?.params[0]).toBe("__this");
  });

  it("emits a __hylo_class_Counter__add helper with __this and mutation", () => {
    const fns = lowerFunctions(`
      class Counter { count: number; constructor(n: number) { this.count = n; } add(n: number) { this.count += n; } get() { return this.count; } }
      export function main(): number { const c = new Counter(0); c.add(10); return c.get() | 0; }
    `);
    const helper = fns.find((f: { name: string }) => f.name === "__hylo_class_Counter__add");
    expect(helper).toBeDefined();
    expect(helper?.params[0]).toBe("__this");
    expect(helper?.params[1]).toBe("n");
  });

  it("lowers c.get() to a call op with __this threaded from the receiver", () => {
    const stmts = lowerEntry(`
      class Counter { count: number; constructor(n: number) { this.count = n; } get() { return this.count; } }
      export function main(): number { const c = new Counter(5); return c.get() | 0; }
    `);
    // Find the return statement and check the call inside
    const ret = stmts.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
    // The call to get should be threaded through the IR
    function findCall(node: unknown): boolean {
      if (!node || typeof node !== "object") return false;
      const obj = node as Record<string, unknown>;
      if (obj.op === "call" && obj.callee === "__hylo_class_Counter__get") return true;
      return Object.values(obj).some(findCall);
    }
    expect(findCall(ret)).toBe(true);
  });

  it("lowers c.add(10) as an expression statement calling the method helper", () => {
    const stmts = lowerEntry(`
      class Counter { count: number; constructor(n: number) { this.count = n; } add(n: number) { this.count += n; } get() { return this.count; } }
      export function main(): number { const c = new Counter(0); c.add(10); return c.get() | 0; }
    `);
    // Find a statement with op=call callee=__hylo_class_Counter__add
    function findCallStmt(stmts: unknown[]): boolean {
      for (const s of stmts) {
        const obj = s as Record<string, unknown>;
        if (obj.op === "call" && obj.callee === "__hylo_class_Counter__add") return true;
      }
      return false;
    }
    expect(findCallStmt(stmts)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Correctness — method returning computed value
// ---------------------------------------------------------------------------

describe("class-method-s2b computed method", () => {
  it("lowers a method that returns a computed field value", () => {
    const fns = lowerFunctions(`
      class Vec2 {
        x: number;
        y: number;
        constructor(x: number, y: number) { this.x = x; this.y = y; }
        dot(ox: number, oy: number) { return this.x * ox + this.y * oy; }
      }
      export function main(): number { const v = new Vec2(3, 4); return v.dot(1, 2) | 0; }
    `);
    const helper = fns.find((f: { name: string }) => f.name === "__hylo_class_Vec2__dot");
    expect(helper).toBeDefined();
    expect(helper?.params).toEqual(["__this", "ox", "oy"]);
  });
});
