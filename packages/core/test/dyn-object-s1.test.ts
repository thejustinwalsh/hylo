import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("dyn-object S1: Record<string, T> with dynamic keys", () => {
  it("folds a computed numeric object-literal key through ToPropertyKey in stratum 1", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const key = 1;
            const object = { [key]: 2 };
            return object["1"];
          }
        `,
        fileName: "computed-numeric-property-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "computed-numeric-property-key", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("dyn-");
    expect(serialized).not.toContain('"op":"tag"');
  });

  it("routes a runtime numeric key through the central ToPropertyKey operation", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const keys = [1];
            const key = keys[0];
            const object: Record<string, number> = {};
            object[key] = 7;
            return object["1"];
          }
        `,
        fileName: "dynamic-numeric-property-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-numeric-property-key", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-to-property-key"');
    expect(serialized).not.toContain('"intrinsic":"dyn-box-tag","args":[{"op":"index"');
  });

  it("routes dynamic typeof over object handles through interned tag equality", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const object: Record<string, number> = {};
            object.x = 1;
            return typeof object === "object" ? object.x : 100;
          }
        `,
        fileName: "dynamic-typeof-object-handle.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-typeof-object-handle", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
    expect(serialized).toContain('"intrinsic":"dyn-typeof"');
    expect(serialized).toContain('"intrinsic":"dyn-strict-eq"');
    expect(serialized).toContain('"op":"tag","value":"object"');
  });

  it("creates a mutable object-literal computed data field through ToPropertyKey", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const keys = [1];
            var object = { [keys[0]]: 7, stable: 3 };
            return object["1"] + object.stable;
          }
        `,
        fileName: "dyn-object-literal-computed-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-literal-computed-number", expected: 10 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-obj-create"');
    expect(serialized).toContain('"intrinsic":"dyn-box-number"');
    expect(serialized).toContain('"intrinsic":"dyn-to-property-key"');
    expect(serialized).toContain('"intrinsic":"dyn-set"');
  });

  it("hoists one props-log slot per constant key and keeps the generic loop as the other branch", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const o: any = {};
            o.a = 0;
            let s = 0;
            for (let i = 0; i < 8; i++) {
              o.a = i;
              s = (s + (o.a | 0)) % 1000003;
            }
            return s | 0;
          }
        `,
        fileName: "dyn-object-sbbv-slot-guard.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-sbbv-slot-guard", expected: 28 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    // One resolution at the header, and the body reads and writes through it.
    expect(serialized).toContain('"intrinsic":"dyn-slot"');
    expect(serialized).toContain('"intrinsic":"dyn-slot-get"');
    expect(serialized).toContain('"intrinsic":"dyn-slot-set"');
    // The guard is a branch, not a replacement: the generic body survives as
    // the other arm, which is what a loop whose key never resolves runs.
    expect(serialized).toContain('"intrinsic":"dyn-set"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
  });

  it("declines the slot guard for a receiver whose binding could be reassigned", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let o: any = {};
            o.a = 0;
            let s = 0;
            for (let i = 0; i < 8; i++) {
              o.a = i;
              s = (s + (o.a | 0)) % 1000003;
            }
            return s | 0;
          }
        `,
        fileName: "dyn-object-sbbv-slot-guard-mutable.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-sbbv-slot-guard-mutable", expected: 28 },
      },
    );

    // A `let` receiver promises nothing about which object the header resolved
    // against -- a closure the body calls could rebind it -- so no slot is
    // hoisted and the loop lowers exactly as it did before the guard existed.
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("dyn-slot");
    expect(serialized).toContain('"intrinsic":"dyn-set"');
  });

  it("keeps Object.getOwnPropertyNames as a first-class HyloValue array", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var object = { a: 1, [1]: 2, c: 3, [2]: 4 };
            const names = Object.getOwnPropertyNames(object);
            return names.length === 4 &&
              __hylo_isSameValue(names[0], "1") &&
              __hylo_isSameValue(names[1], "2") &&
              __hylo_isSameValue(names[2], "a") &&
              __hylo_isSameValue(names[3], "c") ? 1 : 0;
          }
        `,
        fileName: "dyn-own-property-names-first-class.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-own-property-names-first-class", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"dyn-own-property-names"');
    expect(serialized).toContain('"op":"hylo-array-length"');
    expect(serialized).toContain('"op":"hylo-index"');
    expect(serialized).toContain('"intrinsic":"dyn-same-value"');
    expect(serialized).not.toContain('"op":"array"');
  });

  it("keeps ordinary numeric arrays in the native f64 array lane", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const values = [7];
            return values.length + values[0];
          }
        `,
        fileName: "numeric-array-not-hylo-array.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "numeric-array-not-hylo-array", expected: 8 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"array"');
    expect(serialized).not.toContain('"op":"hylo-array"');
    expect(serialized).not.toContain('"op":"hylo-index"');
  });

  it("compares a first-class own-name array through exact SameValue", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_compareArray(actual: unknown, expected: unknown[]): boolean;
          function main(): number {
            var object = { a: 1, [1]: 2, c: 3, [2]: 4 };
            return __hylo_compareArray(Object.getOwnPropertyNames(object), ["1", "2", "a", "c"]) ? 1 : 0;
          }
        `,
        fileName: "dyn-own-property-names-compare-array.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-own-property-names-compare-array", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"hylo-array-same-value"');
    expect(serialized).toContain('"op":"dyn-own-property-names"');
    expect(serialized).toContain('"op":"hylo-array"');
  });

  it("blocks own-property-name enumeration without a proven dyn-object target", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const names = Object.getOwnPropertyNames({ a: 1 });
              return names.length;
            }
          `,
          fileName: "dyn-own-property-names-target-blocked.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-own-property-names-target-blocked", expected: 0 },
        },
      ),
    ).toThrow("object-get-own-property-names-target-not-supported");
  });

  it("compares a dynamic property value with a boxed string through SameValue", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var object = { label: "ready" };
            return __hylo_isSameValue(object.label, "ready") ? 1 : 0;
          }
        `,
        fileName: "dyn-object-same-value-string.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-same-value-string", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-same-value"');
    expect(serialized).toContain('"intrinsic":"dyn-box-tag"');
  });

  it("routes typeof on dynamic property values through the central HyloValue operator", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = { present: null };
            return typeof object.present === "object" ? 1 : 0;
          }
        `,
        fileName: "dyn-object-typeof-property.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-typeof-property", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-typeof"');
    expect(serialized).toContain('"intrinsic":"dyn-strict-eq"');
    expect(serialized).toContain('"op":"tag","value":"object"');
  });

  it("folds builtin Object instanceof for proven ordinary dyn-object locals", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = { x: true };
            return object instanceof Object !== true ? 100 : 1;
          }
        `,
        fileName: "dyn-object-instanceof-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-instanceof-object", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("class-instanceof-not-provable");
    expect(serialized).toContain(
      '"condition":{"op":"ne","left":{"op":"const","value":1},"right":{"op":"const","value":1}}',
    );
  });

  it("folds inherited Object.prototype.toString identity for ordinary dyn objects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = {};
            return object.toString === Object.prototype.toString &&
              object.toString() === "[object Object]" ? 1 : 100;
          }
        `,
        fileName: "dyn-object-prototype-tostring.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-prototype-tostring", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("Object.prototype");
    expect(serialized).toContain('"op":"tag","value":"[object Object]"');
  });

  it("does not fold Object.prototype.toString identity when a dyn object owns toString", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              var object = { toString: 1 };
              return object.toString === Object.prototype.toString ? 1 : 0;
            }
          `,
          fileName: "dyn-object-prototype-tostring-shadowed.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-object-prototype-tostring-shadowed", expected: 0 },
        },
      ),
    ).toThrow("cannot lower read of undeclared local Object");
  });

  it("routes a runtime boolean key through central primitive ToPropertyKey", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const values = [0];
            const key = values[0] === 0;
            const object: Record<string, number> = {};
            object[key] = 7;
            return object["true"];
          }
        `,
        fileName: "dynamic-boolean-property-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-boolean-property-key", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-to-property-key"');
    expect(serialized).toContain('"intrinsic":"dyn-box-bool"');
  });

  it("emits dyn-obj-create for a Record<string, number> = {} declaration", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["x"] = 42;
            return r["x"];
          }
        `,
        fileName: "dyn-obj-s1-create.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-s1-create", expected: 42 },
      },
    );

    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();

    // Declaration must emit dyn-obj-create, not a scalar record or array.
    const rDecl = stmts!.find((s) => s.op === "let" && s.name === "r");
    expect(rDecl).toBeDefined();
    expect((rDecl as { value: { op: string } }).value.op).toBe("intrinsic");
    expect((rDecl as { value: { intrinsic: string } }).value.intrinsic).toBe("dyn-obj-create");
  });

  it("emits dyn-get for a dynamic-key read from a dyn-object local", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            const k = "alpha";
            return r[k];
          }
        `,
        fileName: "dyn-obj-s1-get.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "dyn-obj-s1-get", expected: 0 } },
    );

    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();

    const ret = stmts!.find((s) => s.op === "return");
    expect(ret).toBeDefined();
    const retVal = (ret as { value: { op: string; intrinsic?: string } }).value;
    expect(retVal.op).toBe("intrinsic");
    expect(retVal.intrinsic).toBe("dyn-get");
  });

  it("routes a dynamic property read through central ToBoolean at a control-flow boundary", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["active"] = 1;
            if (r["active"]) return 7;
            return 3;
          }
        `,
        fileName: "dyn-obj-control-flow-toboolean.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-control-flow-toboolean", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable?.entry.statements);
    expect(serialized).toContain('"intrinsic":"dyn-to-boolean"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
  });

  it("keeps central ToBoolean when symmetric if conversion lowers to a select", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["active"] = 1;
            let out = 0;
            if (r["active"]) out = 7;
            else out = 3;
            return out;
          }
        `,
        fileName: "dyn-obj-if-conversion-toboolean.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-if-conversion-toboolean", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable?.entry.statements);
    expect(serialized).toContain('"op":"conditional"');
    expect(serialized).toContain('"intrinsic":"dyn-to-boolean"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
  });

  it("materializes ordinary object methods with a boxed receiver and dyn-get-value reads", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = {
              x: 7,
              valueOf() { return this.x; },
              toString() { return this["x"]; },
            };
            return 0;
          }
        `,
        fileName: "dyn-object-method-receiver.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-method-receiver", expected: 0 },
      },
    );

    const methods = (out.p2Executable?.functions ?? []).filter((fn) =>
      fn.name.startsWith("__hylo_fnval_"),
    );
    expect(methods).toHaveLength(2);
    for (const method of methods) {
      expect(method.params).toEqual(["__hylo_receiver"]);
    }
    const serialized = JSON.stringify(methods);
    expect(serialized).toContain('"intrinsic":"dyn-get-value"');
    expect(serialized).toContain('"intrinsic":"dyn-assume-hylo"');
    expect(JSON.stringify(out.p2Executable)).toContain('"receiver":true');
  });

  it("keeps an ordinary object boxed through a generic call until central ToNumber", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let object = { n: 41, valueOf() { return this.n; } };
            const identity = (value: unknown): unknown => value;
            return +(identity(object) as number);
          }
        `,
        fileName: "dyn-object-generic-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-generic-toprimitive", expected: 41 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
    expect(serialized).toContain('"intrinsic":"dyn-call-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).toContain('"intrinsic":"dyn-get-value"');
  });

  it("routes a valueOf throw through a generic ToNumber boundary into catch", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let object = { valueOf() { throw 17; } };
            const identity = (value: unknown): unknown => value;
            try {
              return +(identity(object) as number);
            } catch (error) {
              return +error;
            }
          }
        `,
        fileName: "dyn-object-toprimitive-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-toprimitive-throw", expected: 17 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"try-catch"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).toContain('"intrinsic":"dyn-assume-hylo"');
  });

  it("routes generic ordinary-object addition through central ToPrimitive dispatch", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let object = { n: 40, valueOf() { return this.n; } };
            const identity = (value: unknown): unknown => value;
            return (identity(object) as number) + 2;
          }
        `,
        fileName: "dyn-object-generic-addition.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-generic-addition", expected: 42 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-add"');
    expect(serialized).toContain('"intrinsic":"dyn-call-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
  });

  it("routes dynamic Addition completions into the enclosing catch", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let object = { valueOf() { throw 17; } };
            const identity = (value: unknown): unknown => value;
            try {
              return (identity(object) as number) + 2;
            } catch (error) {
              return +error;
            }
          }
        `,
        fileName: "dyn-object-addition-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-addition-throw", expected: 17 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"try-catch"');
    expect(serialized).toContain('"intrinsic":"dyn-add"');
  });

  it("carries user parameters on an ordinary object method", () => {
    // The receiver travels in its own ABI slot, so user parameters start at
    // physical index 1 and do not compete with it. This used to refuse; the
    // native runs cover arities one through four reading `this` alongside them.
    const out = transform(
      {
        code: `
          function main(): number {
            let o = { x: 7, m(a: number, b: number): number { return this.x + a + b; } };
            return o.m(2, 3);
          }
        `,
        fileName: "dyn-object-method-parameters.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-method-parameters", expected: 12 },
      },
    );
    expect(JSON.stringify(out.p2Executable)).toContain("dyn-call-method");
  });

  // The receiver ABI carries eight arguments now, not four, so five lowers.
  // The frontier is still real and still refuses rather than emitting a call
  // that traps -- it just sits one argument past eight. Both halves are pinned
  // so the frontier cannot drift in either direction unnoticed.
  it("lowers an ordinary object method call within the receiver ABI arity", () => {
    const out = transform(
      {
        code: `
            function main(): number {
              let o = { m(a: number, b: number, c: number, d: number, e: number): number { return a; } };
              return o.m(1, 2, 3, 4, 5);
            }
          `,
        fileName: "dyn-object-method-arity-ok.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-method-arity-ok", expected: 1 },
      },
    );
    expect(JSON.stringify(out.p2Executable)).toContain('"dyn-call-method');
  });

  it("blocks ordinary object methods past the receiver ABI arity frontier", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              let o = { m(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number): number { return a; } };
              return o.m(1, 2, 3, 4, 5, 6, 7, 8, 9);
            }
          `,
          fileName: "dyn-object-method-arity-blocked.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-object-method-arity-blocked", expected: 1 },
        },
      ),
    ).toThrow("dyn-object-method-parameters-not-supported");
  });

  it("blocks a destructured ordinary object method parameter", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              let o = { m({ a }: { a: number }): number { return a; } };
              return o.m({ a: 1 });
            }
          `,
          fileName: "dyn-object-method-destructured-blocked.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-object-method-destructured-blocked", expected: 1 },
        },
      ),
    ).toThrow("dyn-object-method-parameters-not-supported");
  });

  it("routes a generic property read through ToNumber before numeric arithmetic", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["x"] = 7;
            return r["x"] - 1;
          }
        `,
        fileName: "dyn-obj-tonumber.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "dyn-obj-tonumber", expected: 6 } },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("routes a generic property read through ToNumber for unary plus", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["x"] = 7;
            return +r["x"];
          }
        `,
        fileName: "dyn-obj-unary-plus-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-unary-plus-tonumber", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("routes a generic property read through ToNumber for unary minus", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["x"] = 7;
            return -r["x"];
          }
        `,
        fileName: "dyn-obj-unary-minus-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-unary-minus-tonumber", expected: -7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("routes a generic property read through ToNumber for bitwise not", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["x"] = 0;
            return ~r["x"];
          }
        `,
        fileName: "dyn-obj-bitwise-not-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-bitwise-not-tonumber", expected: -1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).toContain('"op":"bit-or"');
  });

  it("routes generic property reads through ToNumber for binary bitwise operators", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["a"] = 3;
            r["b"] = 1;
            r["c"] = 4;
            return (r["a"] & r["b"]) + (r["a"] | r["c"]) + (r["a"] ^ r["b"]);
          }
        `,
        fileName: "dyn-obj-binary-bitwise-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-binary-bitwise-tonumber", expected: 10 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).toContain('"op":"bit-and"');
    expect(serialized).toContain('"op":"bit-or"');
    expect(serialized).toContain('"op":"bit-xor"');
  });

  it("boxes a known string value before dyn-set and recovers it through ToNumber", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            const value = "0x2a" as unknown as number;
            r["x"] = value;
            return r["x"] - 1;
          }
        `,
        fileName: "dyn-obj-tonumber-string.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-tonumber-string", expected: 41 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-tag"');
    expect(serialized).toContain('"value":"0x2a"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("emits dyn-has for in checks on dyn-object locals", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const r: Record<string, number> = {};
            r["alpha"] = 10;
            return "alpha" in r ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-s1-in.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "dyn-obj-s1-in", expected: 1 } },
    );

    const ret = out.p2Executable?.entry.statements.find((s) => s.op === "return");
    expect(ret).toBeDefined();
    const condition = (
      ret as {
        value: {
          op: string;
          condition?: { op: string; intrinsic?: string };
        };
      }
    ).value.condition;
    expect(condition).toBeDefined();
    expect(condition!.op).toBe("intrinsic");
    expect(condition!.intrinsic).toBe("dyn-has");
  });

  it("emits dyn-delete for property deletes on dyn-object locals", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = { p: 7 };
            const deleted = delete obj.p;
            return (deleted ? 1 : 0) + ("p" in obj ? 10 : 1);
          }
        `,
        fileName: "dyn-obj-delete-property.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-delete-property", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-delete");
    expect(serialized).toContain("dyn-has");
  });

  it("emits dyn-delete for discarded property delete statements", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            obj.prop = 1;
            delete obj.prop;
            return obj.prop === undefined ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-delete-property-statement.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-delete-property-statement", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-delete");
    expect(serialized).toContain("dyn-get");
  });

  it("routes empty function declarations as ordinary dyn objects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            function MyFunction() {}
            MyFunction.prop = 1;
            const deleted = delete MyFunction.prop;
            var obj = new MyFunction();
            obj.prop = 2;
            return (deleted ? 1 : 100) + (MyFunction.prop === undefined ? 2 : 100) + obj.prop;
          }
        `,
        fileName: "dyn-obj-empty-function-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-empty-function-object", expected: 5 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-obj-create");
    expect(serialized).toContain("dyn-set");
    expect(serialized).toContain("dyn-delete");
  });

  it("emits dyn-delete for element deletes on dyn-object locals", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const k = "p";
            var obj = { p: 7 };
            const deleted = delete obj[k];
            return (deleted ? 1 : 0) + (k in obj ? 10 : 1);
          }
        `,
        fileName: "dyn-obj-delete-element.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-delete-element", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-delete");
    expect(serialized).toContain("dyn-has");
  });

  it("routes Object.defineProperty descriptors to dyn-object delete semantics", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            var desc = { value: 1, configurable: true };
            Object.defineProperty(obj, "foo", desc);
            const deleted = delete obj.foo;
            return (deleted ? 1 : 100) + (Object.hasOwn(obj, "foo") ? 100 : 2);
          }
        `,
        fileName: "dyn-obj-define-property-configurable.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-define-property-configurable", expected: 3 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-define-property");
    expect(serialized).toContain("dyn-delete");
    expect(serialized).toContain("dyn-has-own");
  });

  it("preserves non-configurable dyn-object delete result", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            Object.defineProperty(obj, "foo", { value: 1, configurable: false });
            const deleted = delete obj.foo;
            return (deleted ? 100 : 1) + (Object.hasOwn(obj, "foo") ? 2 : 100);
          }
        `,
        fileName: "dyn-obj-define-property-non-configurable.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-define-property-non-configurable", expected: 3 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-define-property");
    expect(serialized).toContain("dyn-delete");
    expect(serialized).toContain("dyn-has-own");
  });

  it("preserves defineProperty data attributes through native dyn-object writes", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            Object.defineProperty(obj, "locked", {
              value: 7,
              writable: true,
              enumerable: false,
              configurable: false,
            });
            obj.locked = 99;
            return (Object.is(obj.locked, 99) ? 1 : 100) +
              (Object.hasOwn(obj, "locked") ? 2 : 100);
          }
        `,
        fileName: "dyn-obj-define-property-attributes.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-define-property-attributes", expected: 3 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-define-property");
    expect(serialized).toContain("dyn-set");
  });

  it("materializes absent descriptor data fields as an own undefined property", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            Object.defineProperty(obj, false, {});
            return Object.hasOwn(obj, "false") ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-define-property-defaults.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-define-property-defaults", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-define-property");
    expect(serialized).toContain("dyn-has-own");
  });

  it("routes runtime defineProperty keys through ToPropertyKey when descriptor side facts do not need a static key", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const keys = ["dynamic"];
            var obj = {};
            Object.defineProperty(obj, keys[0], { value: 9, configurable: true });
            return (Object.hasOwn(obj, "dynamic") ? 1 : 100) + obj.dynamic;
          }
        `,
        fileName: "dyn-obj-define-property-dynamic-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-define-property-dynamic-key", expected: 10 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-define-property");
    expect(serialized).toContain("dyn-to-property-key");
  });

  it("snapshots own data descriptors into boxed dynamic records", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            Object.defineProperty(obj, "answer", {
              value: 41,
              writable: true,
              enumerable: false,
              configurable: false,
            });
            const desc = Object.getOwnPropertyDescriptor(obj, "answer");
            const missing = Object.getOwnPropertyDescriptor(obj, "missing");
            return (Object.is(desc!.value, 41) ? 1 : 100) +
              (Object.is(desc!.writable, true) ? 2 : 100) +
              (Object.is(desc!.enumerable, false) ? 4 : 100) +
              (Object.is(missing, undefined) ? 8 : 100);
          }
        `,
        fileName: "dyn-obj-own-property-descriptor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-own-property-descriptor", expected: 15 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-get-own-property-descriptor");
    expect(serialized).toContain("dyn-get-value");
    expect(serialized).toContain("dyn-same-value");
  });

  it("replays static object-literal accessors on dyn-object locals", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var s1 = "In getter";
            var s2 = "First setter";
            var s3 = "Second getter";
            var o;
            o = {
              get foo() { return s1; },
              set foo(arg) { return s2 = s3; },
              get bar() { return s3; },
              set bar(arg) { s3 = arg; }
            };
            var result = 0;
            result += __hylo_isSameValue(o.foo, s1) ? 1 : 100;
            o.foo = 10;
            result += __hylo_isSameValue(s2, s3) ? 2 : 100;
            result += __hylo_isSameValue(o.bar, s3) ? 4 : 100;
            o.bar = "Second setter";
            result += __hylo_isSameValue(o.bar, "Second setter") ? 8 : 100;
            const desc = Object.getOwnPropertyDescriptor(o, "foo");
            result += __hylo_isSameValue(desc!.enumerable, true) ? 16 : 100;
            return result;
          }
        `,
        fileName: "dyn-obj-static-accessors.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-static-accessors", expected: 31 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-define-property"');
    expect(serialized).toContain('"intrinsic":"dyn-get-own-property-descriptor"');
    expect(serialized).not.toContain("dyn-object-literal-property-not-supported");
  });

  it("drops discarded side-effect-free object literals with accessor fields", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            ({ foo: 1, get foo() {} });
            return 1;
          }
        `,
        fileName: "dyn-obj-discarded-accessor-literal.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-discarded-accessor-literal", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("data-only object literal fields");
    expect(serialized).not.toContain("dyn-define-property");
  });

  it("folds in checks on scalar-record locals without dynamic substrate calls", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const v = { x: 10, y: 20 };
            return "x" in v ? 1 : 0;
          }
        `,
        fileName: "static-record-in.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "static-record-in", expected: 1 } },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":1');
    expect(serialized).not.toContain("dyn-has");
  });

  it("routes unshadowed Object.hasOwn on dyn objects through exact own presence", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            obj.hole = undefined;
            return Object.hasOwn(obj, "hole") ? 1 : 0;
          }
        `,
        fileName: "dyn-object-has-own.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-has-own", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-has-own"');
    expect(serialized).not.toContain('"intrinsic":"dyn-has"');
  });

  it("routes proven builtin dyn-object hasOwnProperty calls through exact own presence", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            obj.hole = undefined;
            return obj.hasOwnProperty("hole") ? 1 : 0;
          }
        `,
        fileName: "dyn-object-has-own-property-builtin.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-has-own-property-builtin", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-has-own"');
  });

  it("folds Object.hasOwn on scalar records without dynamic substrate calls", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const v = { x: 10, y: 20 };
            return Object.hasOwn(v, "x") ? 1 : 0;
          }
        `,
        fileName: "static-record-has-own.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-record-has-own", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":1');
    expect(serialized).not.toContain("dyn-");
  });

  it("models static Object.prototype data descriptors without demoting own scalar fields", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            Object.defineProperty(Object.prototype, "prop", {
              value: 100,
              writable: false,
              configurable: true,
            });
            const obj = { prop: 12 };
            return (obj.hasOwnProperty("prop") ? 1 : 100) + obj.prop;
          }
        `,
        fileName: "static-object-prototype-own-shadow.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-object-prototype-own-shadow", expected: 13 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":1');
    expect(serialized).not.toContain("dyn-");
  });

  it("models Object.prototype data descriptors without blocking dyn object own fields", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            Object.defineProperty(Object.prototype, "prop", {
              value: 100,
              writable: false,
              configurable: true,
            });
            var obj = { prop: 12 };
            return (obj.hasOwnProperty("prop") ? 1 : 100) + obj.prop;
          }
        `,
        fileName: "dyn-object-prototype-own-shadow.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-prototype-own-shadow", expected: 13 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-has-own"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
  });

  it("models inherited static Object.prototype data descriptors for scalar records", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            Object.defineProperty(Object.prototype, "inherited", {
              value: 7,
              enumerable: true,
              configurable: true,
            });
            const obj = { own: 1 };
            return ("inherited" in obj ? 1 : 100) + obj.inherited;
          }
        `,
        fileName: "static-object-prototype-inherited-data.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-object-prototype-inherited-data", expected: 8 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":7');
    expect(serialized).not.toContain("dyn-");
  });

  it("reads an Object.prototype descriptor whose value is a declared-undefined local", () => {
    // This used to be refused as a dynamic descriptor value. It is not dynamic: an
    // uninitialized `let` holds undefined, and once the lowering records that kind the
    // descriptor value is statically known. Dropping the refusal gained a pass in
    // test/language/expressions/object and introduced no wrong answers there.
    const out = transform(
      {
        code: `
          function main(): number {
            let value: number;
            Object.defineProperty(Object.prototype, "prop", { value });
            const obj = { own: 1 };
            return obj.prop;
          }
        `,
        fileName: "static-object-prototype-undefined-value.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-object-prototype-undefined-value", expected: 0 },
      },
    );

    // The inherited property reads as undefined, and nothing is left to do at runtime.
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"undefined"');
    expect(serialized).not.toContain("dyn-");
  });

  // An own hasOwnProperty shadows the inherited builtin, which is exactly what
  // ECMAScript says happens. Refusing was the safe answer while there was no
  // way to call the shadowing method; now the call is dispatched to it, and the
  // builtin fold is correctly *not* taken.
  it("dispatches a shadowing own hasOwnProperty rather than folding the builtin", () => {
    const out = transform(
      {
        code: `
            function main(): number {
              var obj = { hasOwnProperty: () => true };
              return obj.hasOwnProperty("missing") ? 1 : 0;
            }
          `,
        fileName: "dyn-object-receiver-has-own-property.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-receiver-has-own-property", expected: 1 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"dyn-call-method');
    expect(serialized).not.toContain('"dyn-has-own"');
  });

  it("routes initialized var object literals to dyn-object present-bit checks", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            obj.hole = undefined;
            return "hole" in obj ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-var-present-undefined.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-var-present-undefined", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-obj-create");
    expect(serialized).toContain("dyn-set");
    expect(serialized).toContain("dyn-has");
  });

  it("folds Object.prototype valueOf presence for ordinary dyn objects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            return "valueOf" in obj ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-valueof-in.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-valueof-in", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":1');
    expect(serialized).not.toContain("dyn-has");
  });

  it("routes Object.create over dyn objects through the prototype-chain substrate", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var parent = {};
            parent.shared = 7;
            var child = Object.create(parent);
            child.own = 5;
            const inheritedDesc = Object.getOwnPropertyDescriptor(child, "shared");
            const ownDesc = Object.getOwnPropertyDescriptor(child, "own");
            return (__hylo_isSameValue(child.shared, 7) ? 1 : 100) +
              ("shared" in child ? 2 : 100) +
              (Object.hasOwn(child, "shared") ? 100 : 4) +
              (Object.hasOwn(child, "own") ? 8 : 100) +
              (__hylo_isSameValue(inheritedDesc, undefined) ? 16 : 100) +
              (__hylo_isSameValue(ownDesc!.value, 5) ? 32 : 100);
          }
        `,
        fileName: "dyn-obj-object-create-prototype.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-object-create-prototype", expected: 63 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-obj-create-with-proto"');
    expect(serialized).toContain('"intrinsic":"dyn-has"');
    expect(serialized).toContain('"intrinsic":"dyn-has-own"');
    expect(serialized).toContain('"intrinsic":"dyn-get-own-property-descriptor"');
  });

  it("routes Object.create descriptor maps through dyn-object defineProperty", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var parent = {};
            parent.shared = 7;
            const child = Object.create(parent, {
              own: { value: 5, writable: false, enumerable: true, configurable: true },
              hidden: { value: 11 }
            });
            const ownDesc = Object.getOwnPropertyDescriptor(child, "own");
            const hiddenDesc = Object.getOwnPropertyDescriptor(child, "hidden");
            const deletedOwn = delete child.own;
            const deletedHidden = delete child.hidden;
            return (__hylo_isSameValue(child.shared, 7) ? 1 : 100) +
              (__hylo_isSameValue(ownDesc!.value, 5) ? 2 : 100) +
              (__hylo_isSameValue(ownDesc!.writable, false) ? 4 : 100) +
              (__hylo_isSameValue(ownDesc!.enumerable, true) ? 8 : 100) +
              (__hylo_isSameValue(ownDesc!.configurable, true) ? 16 : 100) +
              (deletedOwn ? 32 : 100) +
              (deletedHidden ? 100 : 64) +
              (__hylo_isSameValue(hiddenDesc!.value, 11) ? 128 : 1000);
          }
        `,
        fileName: "dyn-obj-object-create-descriptors.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-object-create-descriptors", expected: 255 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-obj-create-with-proto"');
    expect(serialized).toContain('"intrinsic":"dyn-define-property"');
    expect(serialized).toContain('"intrinsic":"dyn-get-own-property-descriptor"');
  });

  it("routes Object.create descriptor maps with a fresh empty object-literal prototype", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var child = Object.create({}, {
              one: { value: 1, enumerable: true },
              two: { value: "two", configurable: true }
            });
            const oneDesc = Object.getOwnPropertyDescriptor(child, "one");
            const twoDesc = Object.getOwnPropertyDescriptor(child, "two");
            return (__hylo_isSameValue(child.one, 1) ? 1 : 100) +
              (__hylo_isSameValue(child.two, "two") ? 2 : 100) +
              (__hylo_isSameValue(oneDesc!.enumerable, true) ? 4 : 100) +
              (__hylo_isSameValue(oneDesc!.configurable, false) ? 8 : 100) +
              (__hylo_isSameValue(twoDesc!.configurable, true) ? 16 : 100);
          }
        `,
        fileName: "dyn-obj-object-create-empty-literal-proto-descriptors.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dyn-obj-object-create-empty-literal-proto-descriptors",
          expected: 31,
        },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-obj-create-with-proto"');
    expect(serialized).toContain('"intrinsic":"dyn-define-property"');
  });

  it("blocks Object.create until the prototype is a proven dyn-object local", () => {
    // An array literal is an object in ECMAScript and a legal prototype, but it
    // is not on the dyn-object heap, so this is still the shape the refusal
    // exists for. A record-literal prototype used to land here too; it no longer
    // does, because a `const` record whose only use is a HyloValue crossing is
    // now materialized on that heap at its declaration, which makes it exactly
    // the "proven dyn-object local" this message asks for. The case below pins
    // that: it is the same source this test used to assert a refusal on.
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const parent = [1, 2];
              const child = Object.create(parent);
              return child.length;
            }
          `,
          fileName: "dyn-obj-object-create-prototype-blocked.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-obj-object-create-prototype-blocked", expected: 0 },
        },
      ),
    ).toThrow("Object.create-prototype-not-supported");
  });

  it("accepts a record-literal prototype once the record is heap-materialized", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const parent = { shared: 7 };
            const child = Object.create(parent);
            return child.shared;
          }
        `,
        fileName: "dyn-obj-object-create-prototype-record.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-object-create-prototype-record", expected: 7 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "parent", value: { op: "intrinsic", intrinsic: "dyn-obj-create" } },
      { op: "let", name: "__hylo_dyn_set_0" },
      {
        op: "let",
        name: "child",
        value: { op: "intrinsic", intrinsic: "dyn-obj-create-with-proto" },
      },
      { op: "return" },
    ]);
  });

  it("routes unshadowed new Object() declarations to dyn-object get and set", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var objectx = new Object();
            var objecty = new Object();
            objectx.prop = 1;
            objecty.prop = 1;
            return objectx.prop * objecty.prop;
          }
        `,
        fileName: "dyn-obj-new-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-new-object", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-obj-create");
    expect(serialized).toContain("dyn-set");
    expect(serialized).toContain("dyn-get");
  });

  it("routes empty local constructor allocations to dyn-object delete", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            function MyFunction() {}
            var obj = new MyFunction();
            const deleted = delete obj.missing;
            return deleted ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-empty-local-constructor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-empty-local-constructor", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-obj-create");
    expect(serialized).toContain("dyn-delete");
  });

  it("routes var redeclared Object allocations through dyn-object reassignment", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = {};
            obj.keep = 1;
            var obj = new Object();
            const deleted = delete obj.keep;
            return deleted ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-var-redeclared-new-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-var-redeclared-new-object", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("dyn-obj-create");
    expect(serialized).toContain("dyn-delete");
  });

  it("keeps var-redeclared object literals in the dyn-object lane", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(left: unknown, right: unknown): boolean;
          function main(): number {
            var object = { undefined: true };
            if (!__hylo_isSameValue(object.undefined, true)) return 0;
            var object = { "undefined": true };
            if (!__hylo_isSameValue(object["undefined"], true)) return 0;
            var object = { "true": true };
            if (!__hylo_isSameValue(object["true"], true)) return 0;
            var object = { "null": true };
            return __hylo_isSameValue(object["null"], true) ? 1 : 0;
          }
        `,
        fileName: "dyn-obj-var-redeclared-object-literals.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-obj-var-redeclared-object-literals", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain(
      '"op":"assign","name":"object","value":{"op":"intrinsic","intrinsic":"dyn-obj-create"',
    );
    expect(serialized).toContain('"intrinsic":"dyn-set"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).not.toContain('"op":"assign","name":"object","value":{"op":"record"');
  });

  it("blocks non-empty local constructors instead of dropping constructor effects", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              function MyFunction() { return 1; }
              var obj = new MyFunction();
              return 1;
            }
          `,
          fileName: "dyn-obj-local-constructor-body.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-obj-local-constructor-body", expected: 1 },
        },
      ),
    ).toThrow(/supports new Map\(\), new Set\(\), new Array/);
  });

  it("does not route shadowed new Object() declarations to dyn-object substrate", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const Object = function () { return 0; };
              var objectx = new Object();
              return 1;
            }
          `,
          fileName: "dyn-obj-new-object-shadowed.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-obj-new-object-shadowed", expected: 1 },
        },
      ),
    ).toThrow(/new Map\(\), new Set\(\), new Array/);
  });

  it("does not route function-shadowed new Object() declarations to the builtin path", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              function Object() { return 1; }
              var objectx = new Object();
              return 1;
            }
          `,
          fileName: "dyn-obj-new-object-function-shadowed.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-obj-new-object-function-shadowed", expected: 1 },
        },
      ),
    ).toThrow(/supports new Map\(\), new Set\(\), new Array/);
  });

  it("routes dynamic object typeof through the central HyloValue typeof operation", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const keys = ["x"];
            var object = { [keys[0]]: 1 };
            return typeof object === "object" ? 1 : 100;
          }
        `,
        fileName: "dyn-object-typeof.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-typeof", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-typeof"');
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
    expect(serialized).toContain('"intrinsic":"dyn-strict-eq"');
    expect(serialized).toContain('"op":"tag","value":"object"');
  });

  it("proven-static records still use the scalar fast path", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const v = { x: 10, y: 20 };
            return v.x + v.y;
          }
        `,
        fileName: "static-record-unchanged.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-record-unchanged", expected: 30 },
      },
    );

    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();

    // No dyn-obj-create in any let statement — scalar path only.
    const hasDynCreate = stmts!.some(
      (s) =>
        s.op === "let" &&
        (s as { value: { op: string; intrinsic?: string } }).value.op === "intrinsic" &&
        (s as { value: { intrinsic?: string } }).value.intrinsic === "dyn-obj-create",
    );
    expect(hasDynCreate).toBe(false);
  });
});
