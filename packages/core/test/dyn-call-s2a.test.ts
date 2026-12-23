import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("dyn-call S2a: first-class function values (non-capturing, number ABI)", () => {
  it("expands static object callback iterator methods without closure fn-vals", () => {
    const out = transform(
      {
        code: `
          interface QueryResult {
            readonly entities: readonly number[];
            readonly size: number;
            readonly updateEach: (callback: (entity: number) => void) => void;
          }
          function make(values: number[]): QueryResult {
            const cached = values;
            return {
              entities: cached,
              size: cached.length,
              updateEach(callback): void {
                for (const entity of cached) {
                  callback(entity);
                }
              },
            };
          }
          function main(): number {
            const values = [1, 2, 3];
            let total = 0;
            const movers = make(values);
            movers.updateEach((entity) => {
              total += entity;
            });
            return total + movers.size;
          }
        `,
        fileName: "static-object-callback-method.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-object-callback-method", expected: 9 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"while"');
    expect(serialized).not.toContain('"op":"fn-val"');
    expect(serialized).not.toContain('"intrinsic":"dyn-call-fn"');
  });

  it("lowers bare return in void helpers as undefined return", () => {
    const out = transform(
      {
        code: `
          function maybe(flag: number): void {
            if (flag > 0) {
              return;
            }
          }
          function main(): number {
            maybe(1);
            return 7;
          }
        `,
        fileName: "bare-void-return.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "bare-void-return", expected: 7 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain('"op":"undefined"');
  });

  it("packs fixed helper call tails into final rest array parameters", () => {
    const out = transform(
      {
        code: `
          function sum(...values: number[]): number {
            let total = 0;
            for (const value of values) {
              total += value;
            }
            return total;
          }
          function main(): number {
            return sum(2, 3, 4);
          }
        `,
        fileName: "rest-param-fixed-pack.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "rest-param-fixed-pack", expected: 9 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"array"');
    expect(serialized).toContain('"op":"while"');
  });

  it("encodes closed rest-name map-join keys for native Map cache lookups", () => {
    const out = transform(
      {
        code: `
          interface TraitOptions<T extends object> {
            readonly name: string;
            readonly defaults: T;
          }
          interface Trait<T extends object> extends TraitOptions<T> {}
          const Position = trait({ name: "position", defaults: { x: 0, y: 0 } });
          const Health = trait({ name: "health", defaults: { hp: 100 } });
          function trait<T extends object>(options: TraitOptions<T>): Trait<T> {
            return options;
          }
          function query(
            cache: Map<string | number, number>,
            ...schemas: readonly Trait<object>[]
          ): number {
            const key = schemas.map((schema) => schema.name).join("|");
            let cached = cache.get(key);
            if (cached === undefined) {
              cached = 1;
              cache.set(key, cached);
            }
            return cached;
          }
          function main(): number {
            const cache = new Map<string | number, number>();
            return query(cache, Position as Trait<{ x: number; y: number }>, Health as Trait<{ hp: number }>) +
              query(cache, Health as Trait<{ hp: number }>);
          }
        `,
        fileName: "rest-name-join-map-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "rest-name-join-map-key", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"pair-key"');
    expect(serialized).toContain('"method":"map-get"');
    expect(serialized).toContain('"method":"map-set"');
  });

  it("rejects raw observation of encoded rest-name join key locals", () => {
    expect(() =>
      transform(
        {
          code: `
            interface TraitOptions<T extends object> {
              readonly name: string;
              readonly defaults: T;
            }
            interface Trait<T extends object> extends TraitOptions<T> {}
            const Health = trait({ name: "health", defaults: { hp: 100 } });
            function trait<T extends object>(options: TraitOptions<T>): Trait<T> {
              return options;
            }
            function query(...schemas: readonly Trait<object>[]): number {
              const key = schemas.map((schema) => schema.name).join("|");
              return key.length;
            }
            function main(): number {
              return query(Health as Trait<{ hp: number }>);
            }
          `,
          fileName: "rest-name-join-key-raw-use.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "rest-name-join-key-raw-use", expected: 6 },
        },
      ),
    ).toThrow("encoded-string-key-raw-use-not-supported");
  });

  it("keeps array literals assigned after cache misses as native array values", () => {
    const out = transform(
      {
        code: `
          function query(cache: Map<number, number[]>): number {
            let entities = cache.get(1);
            if (entities === undefined) {
              entities = [];
              entities.push(7);
              cache.set(1, entities);
            }
            const cached = entities;
            return cached.length;
          }
          function main(): number {
            return query(new Map<number, number[]>());
          }
        `,
        fileName: "cache-miss-array-assignment.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "cache-miss-array-assignment", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"method":"array-push"');
    expect(serialized).toContain('"method":"map-set"');
  });

  it("lowers top-level helper calls that return same-field record projections", () => {
    const out = transform(
      {
        code: `
          interface RelationDescriptor {
            readonly name: string;
          }
          const Parent = relation({ name: "parent" });
          function relation(options: { readonly name: string }): RelationDescriptor {
            return { name: options.name };
          }
          function main(): number {
            return Parent.name === "parent" ? 1 : 0;
          }
        `,
        fileName: "top-level-record-projection.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "top-level-record-projection", expected: 1 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain('"value":"parent"');
  });

  it("emits dyn-call-fn intrinsic for a non-capturing arrow passed as a value and called", () => {
    // The previously-blocked construct: (n) => n*n used as a first-class value.
    // Before S2a this threw first-class-function-value-not-supported.
    const out = transform(
      {
        code: `
          function apply(f: (x: number) => number, x: number): number {
            return f(x) + f(x + 1);
          }
          function main(): number {
            return apply((n) => n * n, 3);
          }
        `,
        fileName: "dyn-call-s2a-basic.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-basic", expected: 25 }, // 3*3 + 4*4 = 9+16 = 25
      },
    );

    // Should compile without throwing.
    expect(out.p2Executable).toBeDefined();

    // The emitted IR should contain a dyn-call-fn intrinsic somewhere (possibly
    // nested inside an add/sub/mul or as a direct value of a let/return).
    function containsDynCallFn(node: unknown): boolean {
      if (node === null || typeof node !== "object") return false;
      const obj = node as Record<string, unknown>;
      if (obj["op"] === "intrinsic" && obj["intrinsic"] === "dyn-call-fn") return true;
      return Object.values(obj).some((v) => {
        if (Array.isArray(v)) return v.some(containsDynCallFn);
        return containsDynCallFn(v);
      });
    }

    // Check all emitted functions for dyn-call-fn.
    const allFunctions = [out.p2Executable?.entry, ...(out.p2Executable?.functions ?? [])];
    const anyDynCallFn = allFunctions.some((fn) => fn && containsDynCallFn(fn.statements));
    expect(anyDynCallFn).toBe(true);
  });

  it("calls a const fn-val directly through its compile-time code pointer", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const double = (x: number): number => x * 2;
            return double(7) + double(8);
          }
        `,
        fileName: "dyn-call-s2a-stored.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-stored", expected: 30 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable?.entry.statements ?? []);
    expect(serialized).toContain('"intrinsic":"dyn-call-fn"');
    expect(serialized).toContain('"op":"fn-val"');
    expect(serialized).not.toContain('"name":"double"},{"op":"const","value":7');
  });

  // The generic HyloValue ABI this test was waiting on now exists, so a const
  // fn-val escapes instead of being refused. It is materialized once into a
  // synthetic local, which is what lets two reads of the same const compare
  // equal.
  it("materializes an escaping const fn-val instead of refusing it", () => {
    const out = transform(
      {
        code: `
            function main(): number {
              const identity = (x: number): number => x;
              const escaped = identity;
              return 0;
            }
          `,
        fileName: "dyn-call-s2a-direct-escape.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-direct-escape", expected: 0 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"fn-val"');
    expect(serialized).not.toContain("const-fn-val-escape-not-supported");
  });

  it("carries a boxed string through the explicit generic HyloValue call ABI", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const identity = (value: unknown): unknown => value;
            return identity("hylo") === "hylo" ? 1 : 0;
          }
        `,
        fileName: "dyn-call-s2a-generic-identity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-generic-identity", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-call-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-assume-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-strict-eq"');
  });

  it("routes a generic call result through the central ToNumber operation", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const identity = (value: unknown): unknown => value;
            return (identity("41") as number) - 1;
          }
        `,
        fileName: "dyn-call-s2a-generic-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-generic-tonumber", expected: 40 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-call-hylo"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("preserves boxed boolean, null, and undefined through a generic call", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const identity = (value: unknown): unknown => value;
            return (identity(true) === true ? 1 : 0) +
              (identity(null) === null ? 2 : 0) +
              (identity(undefined) === undefined ? 4 : 0);
          }
        `,
        fileName: "dyn-call-s2a-generic-primitive-tags.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-generic-primitive-tags", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-bool"');
    expect(serialized).toContain('"intrinsic":"dyn-box-null"');
    expect(serialized).toContain('"intrinsic":"dyn-box-undefined"');
    expect(serialized).toContain('"intrinsic":"dyn-strict-eq"');
  });

  it("byte-identical gate: a static direct call does NOT emit dyn-call-fn", () => {
    // A statically-resolvable helper call must NOT be routed through DynCallFn.
    const out = transform(
      {
        code: `
          function square(x: number): number { return x * x; }
          function main(): number { return square(5); }
        `,
        fileName: "dyn-call-s2a-static-unchanged.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-static-unchanged", expected: 25 },
      },
    );
    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();
    // The compiler may inline square(5) — either way there must be no dyn-call-fn.
    function anyDynCallFnInStmts(
      statements: readonly { op: string; [k: string]: unknown }[],
    ): boolean {
      for (const s of statements) {
        const val = (s as { value?: { op?: string; intrinsic?: string } }).value;
        if (val?.op === "intrinsic" && val.intrinsic === "dyn-call-fn") return true;
      }
      return false;
    }
    expect(anyDynCallFnInStmts(stmts as readonly { op: string; [k: string]: unknown }[])).toBe(
      false,
    );
  });

  it("lowers an immutable capture through an explicit lexical environment", () => {
    const out = transform(
      {
        code: `
            function main(): number {
              const captured = 10;
              const addCaptured = (x: number): number => x + captured;
              return addCaptured(5);
            }
          `,
        fileName: "dyn-call-s2a-capture-blocked.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-capture-blocked", expected: 15 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"closure-val"');
    expect(serialized).toContain('"op":"env-load"');
    expect(serialized).toContain('"name":"captured","slot":0');
  });

  it("lowers nested closures with transitive immutable environments", () => {
    const out = transform(
      {
        code: `
            function main(): number {
              const captured = 7;
              const outer = (x: number): number => {
                const offset = 3;
                const inner = (y: number): number => y + offset + captured;
                return inner(x);
              };
              return outer(5);
            }
          `,
        fileName: "dyn-call-nested-transitive-capture.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-nested-transitive-capture", expected: 15 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    // Four, not two: a const-bound function value appears once inline at its
    // call site and once in the synthetic local it is materialized into, so
    // that the value can escape and keep a stable identity. Two closures, two
    // occurrences each.
    expect(serialized.match(/"op":"closure-val"/g)).toHaveLength(4);
    expect(serialized).toContain('"name":"captured","slot":0');
    expect(serialized).toContain('"name":"offset","slot":0');
    expect(serialized).not.toContain("closure-nested-function-not-supported");
  });

  it("shares mutable captures through the lexical cell ABI", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = 10;
            const addCaptured = (x: number): number => x + captured;
            captured = 20;
            return addCaptured(5);
          }
        `,
        fileName: "dyn-call-s2a-mutable-capture-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-call-s2a-mutable-capture-cell", expected: 25 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-cell-create"');
    expect(serialized).toContain('"mode":"cell"');
    expect(serialized).toContain('"name":"captured","slot":0,"hyloAbi":false,"mutable":true');
    expect(serialized).toContain('"op":"env-load"');
    expect(serialized).not.toContain("closure-mutable-capture-cell-not-supported");
  });

  it("blocks a string-returning function value with function-value-nonnumber-abi-not-supported", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const greet = (name: string): string => "hello";
              return 0;
            }
          `,
          fileName: "dyn-call-s2a-nonnumber-blocked.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dyn-call-s2a-nonnumber-blocked", expected: 0 },
        },
      ),
    ).toThrow("function-value-nonnumber-abi-not-supported");
  });
});
