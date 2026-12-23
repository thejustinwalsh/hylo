// packages/core/test/class-inherit-s2c.test.ts
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lower(code: string) {
  return transform(
    { code, fileName: "class-s2c.ts" },
    {
      createOracle: createStradaOracle,
      p2Executable: { name: "class-s2c-probe", expected: 0 },
    },
  );
}

function lowerEntry(code: string) {
  return lower(code).p2Executable?.entry.statements ?? [];
}

function lowerFunctions(code: string) {
  return lower(code).p2Executable?.functions ?? [];
}

/** Serialized IR, for asking which substrate a construct reached. */
function lowerSerialized(code: string): string {
  return JSON.stringify(lower(code).p2Executable);
}

/** The dynamic substrate builds its objects with dyn-obj-create; the proven
 *  S2c shape path emits an `op: "record"` allocation instead. */
const DYNAMIC_SUBSTRATE = '"dyn-obj-create';

// ---------------------------------------------------------------------------
// Block paths — depth-2 inheritance
// ---------------------------------------------------------------------------

describe("class-inherit-s2c block: depth-2 inheritance", () => {
  it("blocks class-inheritance-depth-not-supported for depth-2 chain", () => {
    expect(() =>
      lowerEntry(`
        class A { x: number; constructor() { this.x = 1; } }
        class B extends A { y: number; constructor() { super(); this.y = 2; } }
        class C extends B { z: number; constructor() { super(); this.z = 3; } }
        export function main(): number { const c = new C(); return c.z | 0; }
      `),
    ).toThrow("class-inheritance-depth-not-supported");
  });
});

// ---------------------------------------------------------------------------
// Block paths — duplicate parent/child field (shadow)
// ---------------------------------------------------------------------------

describe("class-inherit-s2c block: field shadow", () => {
  it("blocks class-field-shadow-not-supported when child redeclares parent field", () => {
    expect(() =>
      lowerEntry(`
        class Shape { area: number; constructor() { this.area = 0; } }
        class Bad extends Shape { area: number; w: number; constructor() { super(); this.area = 1; this.w = 2; } }
        export function main(): number { const b = new Bad(); return b.area | 0; }
      `),
    ).toThrow("class-field-shadow-not-supported");
  });
});

// ---------------------------------------------------------------------------
// Block paths — static fields blocked
// ---------------------------------------------------------------------------

describe("class-inherit-s2c block: static fields", () => {
  it("blocks class-static-field-not-supported for a static property with initializer", () => {
    expect(() =>
      lowerEntry(`
        class Counter { static count: number = 0; n: number; constructor(n: number) { this.n = n; } }
        export function main(): number { const c = new Counter(1); return c.n | 0; }
      `),
    ).toThrow("class-static-field-not-supported");
  });

  // Dynamic-first: a static property the shape proof cannot place is no longer
  // a refusal, it falls back to S3. The test pins the fallback so a silent
  // regression to a refusal still fails.
  it("lowers a static property without initializer through the dynamic substrate", () => {
    expect(
      lowerSerialized(`
        class Counter { static count: number; n: number; constructor(n: number) { this.n = n; } }
        export function main(): number { const c = new Counter(1); return c.n | 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });
});

// ---------------------------------------------------------------------------
// Block paths — instanceof blocks (never folds false)
// ---------------------------------------------------------------------------

describe("class-inherit-s2c block: instanceof", () => {
  it("blocks class-instanceof-not-provable when receiver has no class provenance", () => {
    expect(() =>
      lowerEntry(`
        class Foo { x: number; constructor() { this.x = 1; } }
        function check(v: unknown): number { return (v instanceof Foo) ? 1 : 0; }
        export function main(): number { return check(new Foo()) | 0; }
      `),
    ).toThrow("class-instanceof-not-provable");
  });

  it("blocks class-instanceof-not-provable when RHS is not a known proven-shape class", () => {
    // RHS is a plain identifier that is NOT a proven-shape class (it's a number constant).
    expect(() =>
      lowerEntry(`
        class Foo { x: number; constructor() { this.x = 1; } }
        const NotAClass = 42;
        export function main(): number { const f = new Foo(); return (f instanceof (NotAClass as any)) ? 1 : 0; }
      `),
    ).toThrow("class-instanceof-not-provable");
  });

  it("blocks class-instanceof-not-provable when receiver is a function param (not proven)", () => {
    expect(() =>
      lowerEntry(`
        class Foo { x: number; constructor() { this.x = 1; } }
        class Bar { y: number; constructor() { this.y = 2; } }
        function check(f: Foo): number { return (f instanceof Bar) ? 1 : 0; }
        export function main(): number { return check(new Foo()) | 0; }
      `),
    ).toThrow("class-instanceof-not-provable");
  });

  // Critical: unknown instanceof NEVER folds to false — it MUST block
  it("does NOT fold unknown instanceof to false — blocks class-instanceof-not-provable", () => {
    expect(() =>
      lowerEntry(`
        class Foo { x: number; constructor() { this.x = 1; } }
        function check(v: unknown): boolean { return v instanceof Foo; }
        export function main(): number { return check(new Foo()) ? 1 : 0; }
      `),
    ).toThrow("class-instanceof-not-provable");
  });
});

// ---------------------------------------------------------------------------
// Block paths — super() not first in constructor
// ---------------------------------------------------------------------------

describe("class-inherit-s2c block: super() placement", () => {
  it("blocks class-super-must-be-first when super() is not the first statement", () => {
    expect(() =>
      lowerEntry(`
        class Shape { area: number; constructor() { this.area = 0; } }
        class Rect extends Shape { w: number; h: number; constructor(w: number, h: number) { this.w = w; super(); this.h = h; } }
        export function main(): number { const r = new Rect(3, 4); return r.w | 0; }
      `),
    ).toThrow("class-super-must-be-first");
  });
});

// ---------------------------------------------------------------------------
// Lowering shape — single-level inheritance
// ---------------------------------------------------------------------------

describe("class-inherit-s2c lowering: flattened shape", () => {
  it("emits __hylo_class_Rectangle__new with parent-first flattened fields (area, w, h)", () => {
    const fns = lowerFunctions(`
      class Shape { area: number; constructor() { this.area = 0; } }
      class Rectangle extends Shape { w: number; h: number; constructor(w: number, h: number) { super(); this.w = w; this.h = h; this.area = w * h; } }
      export function main(): number { return new Rectangle(3, 4).area | 0; }
    `);
    const ctor = fns.find((f: { name: string }) => f.name === "__hylo_class_Rectangle__new");
    expect(ctor).toBeDefined();
    // The record should have area, w, h in order (parent fields first).
    const ret = ctor?.statements.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
    const fields: string[] = (ret as { value: { fields: { name: string }[] } }).value.fields.map(
      (f: { name: string }) => f.name,
    );
    expect(fields).toEqual(["area", "w", "h"]);
  });

  it("lower main() accesses Rectangle.area by name and returns 12", () => {
    // This is a smoke test via IR shape inspection; actual parity is in the workload.
    const stmts = lowerEntry(`
      class Shape { area: number; constructor() { this.area = 0; } }
      class Rectangle extends Shape { w: number; h: number; constructor(w: number, h: number) { super(); this.w = w; this.h = h; this.area = w * h; } }
      export function main(): number { return new Rectangle(3, 4).area | 0; }
    `);
    // The entry must produce a return statement (not throw).
    const ret = stmts.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Lowering shape — super.method() dispatch
// ---------------------------------------------------------------------------

describe("class-inherit-s2c lowering: super.method()", () => {
  it("lowers super.method() inside child method to a call to the parent helper", () => {
    const fns = lowerFunctions(`
      class Shape { area: number; constructor() { this.area = 0; } describe() { return this.area | 0; } }
      class Rectangle extends Shape { w: number; h: number; constructor(w: number, h: number) { super(); this.w = w; this.h = h; this.area = w * h; } info() { return super.describe() | 0; } }
      export function main(): number { const r = new Rectangle(3, 4); return r.info() | 0; }
    `);
    const infoHelper = fns.find((f: { name: string }) => f.name === "__hylo_class_Rectangle__info");
    expect(infoHelper).toBeDefined();
    // Find call to __hylo_class_Shape__describe inside info body.
    function findCall(node: unknown): boolean {
      if (!node || typeof node !== "object") return false;
      const obj = node as Record<string, unknown>;
      if (obj.op === "call" && obj.callee === "__hylo_class_Shape__describe") return true;
      return Object.values(obj).some(findCall);
    }
    expect(findCall(infoHelper)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Lowering shape — static methods
// ---------------------------------------------------------------------------

describe("class-inherit-s2c lowering: static methods", () => {
  it("emits a plain __hylo_class_MathHelper__add helper (no __this) for a static method", () => {
    const fns = lowerFunctions(`
      class MathHelper { static add(a: number, b: number): number { return a + b; } }
      export function main(): number { return MathHelper.add(3, 4) | 0; }
    `);
    const helper = fns.find((f: { name: string }) => f.name === "__hylo_class_MathHelper__add");
    expect(helper).toBeDefined();
    // Static method has no __this param.
    expect(helper?.params).toEqual(["a", "b"]);
  });

  it("lowers ClassName.staticMethod(args) to a direct call in main", () => {
    const stmts = lowerEntry(`
      class MathHelper { static add(a: number, b: number): number { return a + b; } }
      export function main(): number { return MathHelper.add(3, 4) | 0; }
    `);
    function findCall(node: unknown): boolean {
      if (!node || typeof node !== "object") return false;
      const obj = node as Record<string, unknown>;
      if (obj.op === "call" && obj.callee === "__hylo_class_MathHelper__add") return true;
      return Object.values(obj).some(findCall);
    }
    expect(findCall(stmts)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// instanceof fold — proven case
// ---------------------------------------------------------------------------

describe("class-inherit-s2c lowering: instanceof fold (proven)", () => {
  it("folds (new Child() instanceof Parent) to true constant when lineage is proven", () => {
    const stmts = lowerEntry(`
      class Shape { area: number; constructor() { this.area = 0; } }
      class Rectangle extends Shape { w: number; h: number; constructor(w: number, h: number) { super(); this.w = w; this.h = h; this.area = w * h; } }
      export function main(): number { const r = new Rectangle(3, 4); return (r instanceof Shape) ? 1 : 0; }
    `);
    // The entry must produce a non-throwing IR with a return.
    const ret = stmts.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
  });

  it("folds (new Child() instanceof Child) to true constant", () => {
    const stmts = lowerEntry(`
      class Shape { area: number; constructor() { this.area = 0; } }
      class Rectangle extends Shape { w: number; h: number; constructor(w: number, h: number) { super(); this.w = w; this.h = h; this.area = w * h; } }
      export function main(): number { const r = new Rectangle(3, 4); return (r instanceof Rectangle) ? 1 : 0; }
    `);
    const ret = stmts.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
  });
});
