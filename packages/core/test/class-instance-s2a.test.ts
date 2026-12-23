// packages/core/test/class-instance-s2a.test.ts
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lower(code: string) {
  return transform(
    { code, fileName: "class-s2a.ts" },
    {
      createOracle: createStradaOracle,
      p2Executable: { name: "class-s2a-probe", expected: 0 },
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
 *  S2a shape path emits an `op: "record"` allocation instead. Asking for the
 *  former is how these tests pin "fell back to S3" rather than "was refused". */
const DYNAMIC_SUBSTRATE = '"dyn-obj-create';

// ---------------------------------------------------------------------------
// Fallback paths — a class the S2a shape proof declines still lowers
//
// These asserted refusals when an unprovable class was an error. Dynamic-first
// changed that: a construct the proof cannot establish lowers to S3 instead of
// being declined, and the proof is an optimization rather than a gate. Each one
// now pins that the construct reaches the dynamic substrate -- so a silent
// regression back to a refusal, or a wrong drop onto the proven-static path,
// still fails here.
// ---------------------------------------------------------------------------

describe("class-instance-s2a dynamic fallback paths", () => {
  it("lowers a class with a field initializer through the dynamic substrate", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number = 5; constructor() {} }
        export function main(): number { const b = new Bad(); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("blocks class with extends depth > 1 with exact reason (S2c: single-level only)", () => {
    // S2c supports depth-1 extends; depth-2 blocks with class-inheritance-depth-not-supported.
    expect(() =>
      lowerEntry(`
        class A { x: number; constructor() { this.x = 1; } }
        class B extends A { y: number; constructor() { super(); this.y = 2; } }
        class Bad extends B { z: number; constructor() { super(); this.z = 3; } }
        export function main(): number { const b = new Bad(); return b.z | 0; }
      `),
    ).toThrow("class-inheritance-depth-not-supported");
  });

  it("lowers a class with a static field through the dynamic substrate", () => {
    expect(
      lowerSerialized(`
        class Bad { static x: number; y: number; constructor() { this.y = 1; } }
        export function main(): number { const b = new Bad(); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("lowers a class with a private field through the dynamic substrate", () => {
    expect(
      lowerSerialized(`
        class Bad { #x: number; constructor() { this.#x = 1; } }
        export function main(): number { const b = new Bad(); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("lowers a constructor with control flow through the dynamic substrate", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number; constructor(n: number) { if (n > 0) { this.x = n; } else { this.x = 0; } } }
        export function main(): number { const b = new Bad(1); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("lowers a class whose constructor leaves a declared field unassigned", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number; y: number; constructor(n: number) { this.x = n; } }
        export function main(): number { const b = new Bad(1); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("lowers a class whose constructor assigns a field twice", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number; constructor(n: number) { this.x = n; this.x = n + 1; } }
        export function main(): number { const b = new Bad(1); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("lowers a class that reads this before the field is assigned", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number; y: number; constructor(n: number) { this.y = this.x; this.x = n; } }
        export function main(): number { const b = new Bad(1); return 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("blocks new on an unproven class with exact reason (field shadow)", () => {
    // S2c: child redeclaring parent field is blocked with class-field-shadow-not-supported.
    expect(() =>
      lowerEntry(`
        class Base { x: number; constructor() { this.x = 0; } }
        class Bad extends Base { x: number; constructor() { super(); this.x = 1; } }
        export function main(): number { const b = new Bad(); return b.x | 0; }
      `),
    ).toThrow("class-field-shadow-not-supported");
  });

  it("blocks access to a field not in the class shape", () => {
    expect(() =>
      lowerEntry(`
        class Vec2 { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
        export function main(): number {
          const v = new Vec2(1, 2);
          return v.z | 0;
        }
      `),
    ).toThrow("class-field-not-in-shape");
  });

  it("blocks mutable let binding of proven-class instance with exact reason", () => {
    expect(() =>
      lowerEntry(`
        class Vec2 { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
        export function main(): number {
          let v = new Vec2(1, 2);
          return v.x | 0;
        }
      `),
    ).toThrow("class-instance-mutable-binding-not-supported");
  });

  it("blocks inline construction field access for undeclared field (new Vec2(1,2)).z", () => {
    expect(() =>
      lowerEntry(`
        class Vec2 { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
        export function main(): number {
          return (new Vec2(1, 2)).z | 0;
        }
      `),
    ).toThrow("class-field-not-in-shape");
  });

  it("lowers a constructor that reads an undeclared field in a right-hand side", () => {
    expect(
      lowerSerialized(`
        class Bad { x: number; constructor(n: number) { this.x = this.undeclared + n; } }
        export function main(): number { const b = new Bad(1); return b.x | 0; }
      `),
    ).toContain(DYNAMIC_SUBSTRATE);
  });

  it("blocks user declaration whose name begins with __hylo_class_", () => {
    expect(() =>
      lowerEntry(`
        function __hylo_class_Bad__new(): number { return 0; }
        export function main(): number { return __hylo_class_Bad__new(); }
      `),
    ).toThrow("class-reserved-prefix");
  });
});

// ---------------------------------------------------------------------------
// Lowering shape — proven-shape class lowers to a record-returning helper call
// ---------------------------------------------------------------------------

describe("class-instance-s2a lowering", () => {
  it("emits a __hylo_class_Vec2__new helper for a proven-shape class", () => {
    const fns = lowerFunctions(`
      class Vec2 { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
      export function main(): number { const v = new Vec2(3, 4); return (v.x * v.x + v.y * v.y) | 0; }
    `);
    const helper = fns.find((f: { name: string }) => f.name === "__hylo_class_Vec2__new");
    expect(helper).toBeDefined();
    // Helper must return a record with both fields
    const ret = helper?.statements.find((s: { op: string }) => s.op === "return");
    expect(ret).toBeDefined();
    expect(ret).toMatchObject({ op: "return", value: { op: "record" } });
    const fields = (ret as { value: { fields: { name: string }[] } }).value.fields.map(
      (f: { name: string }) => f.name,
    );
    expect(fields).toContain("x");
    expect(fields).toContain("y");
  });

  it("lowers new Vec2(3,4) to a call op in entry", () => {
    const stmts = lowerEntry(`
      class Vec2 { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
      export function main(): number { const v = new Vec2(3, 4); return (v.x * v.x + v.y * v.y) | 0; }
    `);
    const letV = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "v");
    expect(letV).toBeDefined();
    expect(letV).toMatchObject({
      op: "let",
      value: { op: "call", callee: "__hylo_class_Vec2__new" },
    });
  });
});
