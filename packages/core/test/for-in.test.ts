import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

describe("for-in static unroll", () => {
  it("unrolls for-in over a statically-shaped object literal", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const obj = { a: 1, b: 2, c: 3 };
            let count = 0;
            for (const key in obj) {
              count += 1;
            }
            return count;
          }
        `,
        fileName: "for-in-literal.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-in-literal", expected: 3 },
      },
    );

    // Scalarized object yields 3 synthetic lets, then count, then 3 unrolled
    // blocks (one per key: a, b, c), then return.
    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();
    // 3 scalar lets (__hylo_obj_a/b/c) + 1 let count + 3 blocks + 1 return = 8
    expect(stmts).toHaveLength(8);

    // The first three stmts are the scalarized fields.
    expect(stmts![0]).toMatchObject({ op: "let", value: { op: "const", value: 1 } });
    expect(stmts![1]).toMatchObject({ op: "let", value: { op: "const", value: 2 } });
    expect(stmts![2]).toMatchObject({ op: "let", value: { op: "const", value: 3 } });

    // Then the count declaration.
    expect(stmts![3]).toMatchObject({ op: "let", name: "count", value: { op: "const", value: 0 } });

    // Three unrolled blocks, one per key.
    expect(stmts![4]).toMatchObject({ op: "block" });
    expect(stmts![5]).toMatchObject({ op: "block" });
    expect(stmts![6]).toMatchObject({ op: "block" });

    // Each block assigns count = count + 1.
    for (const idx of [4, 5, 6]) {
      expect((stmts![idx] as { statements: unknown[] }).statements).toMatchObject([
        { op: "let" }, // const key = <tag>
        { op: "assign", name: "count" },
      ]);
    }

    expect(stmts![7]).toMatchObject({ op: "return" });
  });

  it("unrolls for-in body that reads obj[key] via scalar record field lookup", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const v = { x: 10, y: 20 };
            let sum = 0;
            for (const key in v) {
              sum += v[key];
            }
            return sum;
          }
        `,
        fileName: "for-in-field-access.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-in-field-access", expected: 30 },
      },
    );

    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();
    // 2 scalar lets + 1 let sum + 2 blocks + 1 return = 6
    expect(stmts).toHaveLength(6);

    // sum starts at 0.
    expect(stmts![2]).toMatchObject({ op: "let", name: "sum", value: { op: "const", value: 0 } });

    // Each block: let key = tag; assign sum = sum + <scalar var>
    for (const idx of [3, 4]) {
      expect((stmts![idx] as { statements: unknown[] }).statements).toMatchObject([
        { op: "let" },
        { op: "assign", name: "sum", value: { op: "add" } },
      ]);
    }
  });

  it("keeps an outer static record scalarized through a nested for-in", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const outer = { u: 4, v: 6 };
            const inner = { m: 1, n: 2 };
            let sum = 0;
            for (const ok in outer) {
              for (const ik in inner) {
                sum += outer[ok] * inner[ik];
              }
            }
            return sum;
          }
        `,
        fileName: "for-in-nested-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-in-nested-static", expected: 30 },
      },
    );

    const stmts = out.p2Executable?.entry.statements;
    expect(stmts).toBeDefined();
    expect(stmts!.filter((statement) => statement.op === "block")).toHaveLength(2);
  });

  it("unrolls for-in over a concrete numeric record parameter", () => {
    const out = transform(
      {
        code: `
          type Vec2 = { x: number; y: number };

          function sum(v: Vec2): number {
            let total = 0;
            for (const key in v) {
              total += v[key];
            }
            return total;
          }

          function main(): number {
            return sum({ x: 10, y: 20 });
          }
        `,
        fileName: "for-in-record-param.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-in-record-param", expected: 30 },
      },
    );

    const sum = out.p2Executable?.functions.find((func) => func.name === "sum");
    expect(sum?.statements.filter((statement) => statement.op === "block")).toHaveLength(2);
    expect(JSON.stringify(sum?.statements)).toContain('"field":"x"');
    expect(JSON.stringify(sum?.statements)).toContain('"field":"y"');
  });

  it("unrolls for-in over a generic record parameter from closed-world call shape", () => {
    const out = transform(
      {
        code: `
            function sum<T extends object>(v: T): number {
              let count = 0;
              for (const key in v) {
                count += 1;
              }
              return count;
            }

            function main(): number {
              return sum({ x: 1, y: 2 });
            }
          `,
        fileName: "for-in-generic-param.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 2 } },
    );

    const sum = out.p2Executable?.functions.find((func) => func.name === "sum");
    expect(sum?.statements.filter((statement) => statement.op === "block")).toHaveLength(2);
    expect(JSON.stringify(sum?.statements)).toContain('"value":"x"');
    expect(JSON.stringify(sum?.statements)).toContain('"value":"y"');
  });

  it("emits generic for-in helper versions for two mixed record shapes", () => {
    const out = transform(
      {
        code: `
            function sum<T extends object>(v: T): number {
              let count = 0;
              for (const key in v) {
                count += 1;
              }
              return count;
            }

            function main(): number {
              return sum({ x: 1, y: 2 }) + sum({ hp: 1, maxHp: 2 });
            }
          `,
        fileName: "for-in-generic-mixed-param.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 4 } },
    );

    const versions =
      out.p2Executable?.functions.filter((func) => func.name.startsWith("sum__hylo_g")) ?? [];
    expect(versions).toHaveLength(2);
    for (const version of versions) {
      expect(version.statements.filter((statement) => statement.op === "block")).toHaveLength(2);
    }
    expect(JSON.stringify(out.p2Executable?.entry.statements)).toContain("sum__hylo_g");
    expect(JSON.stringify(versions)).toContain('"value":"x"');
    expect(JSON.stringify(versions)).toContain('"value":"hp"');
  });

  it("versions generic for-in over top-level wrapper default records", () => {
    const out = transform(
      {
        code: `
            function trait<T extends object>(options: { defaults: T }): { defaults: T } {
              return options;
            }

            const Position = trait({ defaults: { x: 1, y: 2 } });
            const Health = trait({ defaults: { hp: 100, maxHp: 100 } });

            function sum<T extends object>(v: T): number {
              let count = 0;
              for (const key in v) {
                count += 1;
              }
              return count;
            }

            function main(): number {
              return sum(Position.defaults) + sum(Health.defaults);
            }
          `,
        fileName: "for-in-wrapper-defaults.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 4 } },
    );

    const versions =
      out.p2Executable?.functions.filter((func) => func.name.startsWith("sum__hylo_g")) ?? [];
    expect(versions).toHaveLength(2);
    expect(JSON.stringify(out.p2Executable?.entry.statements)).toContain("sum__hylo_g");
    expect(JSON.stringify(versions)).toContain('"value":"x"');
    expect(JSON.stringify(versions)).toContain('"value":"hp"');
  });

  it("propagates wrapper defaults through nested generic helper versions under the default budget", () => {
    const out = transform(
      {
        code: `
            interface TraitOptions<T extends object> { defaults: T }
            interface Trait<T extends object> extends TraitOptions<T> {}

            function trait<T extends object>(options: TraitOptions<T>): Trait<T> {
              return options;
            }

            const Position = trait({ defaults: { x: 1, y: 2 } });
            const Health = trait({ defaults: { hp: 100, maxHp: 100 } });

            function cloneDefaults<T extends object>(defaults: T): number {
              let count = 0;
              for (const key in defaults) {
                const value = defaults[key as keyof T];
                if (typeof value === "number") {
                  count += 1;
                }
              }
              return count;
            }

            function addComponent<T extends object>(schema: Trait<T>, patch: T): number {
              return cloneDefaults(schema.defaults);
            }

            function setComponent<T extends object>(schema: Trait<T>, patch: Partial<T>): number {
              return addComponent(schema, patch as T);
            }

            function main(): number {
              const i = 7;
              return (
                addComponent(Position as Trait<{ x: number; y: number }>, {
                  x: (i % 17) * 0.75,
                  y: i + 1,
                }) +
                addComponent(Health as Trait<{ hp: number; maxHp: number }>, {
                  hp: 100 - (i % 64),
                  maxHp: 100,
                }) +
                setComponent(Health as Trait<{ hp: number; maxHp: number }>, {
                  hp: i + 2,
                })
              );
            }
          `,
        fileName: "for-in-wrapper-defaults-nested.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 6 } },
    );

    const functions = out.p2Executable?.functions ?? [];
    expect(functions.filter((func) => func.name.startsWith("cloneDefaults__hylo_g"))).toHaveLength(
      2,
    );
    expect(functions.filter((func) => func.name.startsWith("addComponent__hylo_g"))).toHaveLength(
      3,
    );
    expect(functions.filter((func) => func.name.startsWith("setComponent__hylo_g"))).toHaveLength(
      1,
    );
    expect(JSON.stringify(functions)).toContain('"value":"x"');
    expect(JSON.stringify(functions)).toContain('"value":"hp"');
    expect(JSON.stringify(out.p2Executable?.entry.statements)).toContain("setComponent__hylo_g0");
  });

  it("keeps nested generic helper versioning tunable with an explicit two-version budget", () => {
    const out = transform(
      {
        code: `
            interface TraitOptions<T extends object> { defaults: T }
            interface Trait<T extends object> extends TraitOptions<T> {}

            function trait<T extends object>(options: TraitOptions<T>): Trait<T> {
              return options;
            }

            const Position = trait({ defaults: { x: 1, y: 2 } });
            const Health = trait({ defaults: { hp: 100, maxHp: 100 } });

            function cloneDefaults<T extends object>(defaults: T): number {
              let count = 0;
              for (const key in defaults) {
                const value = defaults[key as keyof T];
                if (typeof value === "number") {
                  count += 1;
                }
              }
              return count;
            }

            function addComponent<T extends object>(schema: Trait<T>, patch: T): number {
              return cloneDefaults(schema.defaults);
            }

            function setComponent<T extends object>(schema: Trait<T>, patch: Partial<T>): number {
              return addComponent(schema, patch as T);
            }

            function main(): number {
              const i = 7;
              return (
                addComponent(Position as Trait<{ x: number; y: number }>, {
                  x: (i % 17) * 0.75,
                  y: i + 1,
                }) +
                addComponent(Health as Trait<{ hp: number; maxHp: number }>, {
                  hp: 100 - (i % 64),
                  maxHp: 100,
                }) +
                setComponent(Health as Trait<{ hp: number; maxHp: number }>, {
                  hp: i + 2,
                })
              );
            }
          `,
        fileName: "for-in-wrapper-defaults-nested-budget-two.ts",
      },
      {
        createOracle: createStradaOracle,
        config: { sbbvVersionBudget: 2 } as never,
        p2Executable: { name: "x", expected: 6 },
      },
    );

    const functions = out.p2Executable?.functions ?? [];
    expect(functions.filter((func) => func.name.startsWith("cloneDefaults__hylo_g"))).toHaveLength(
      2,
    );
    expect(functions.filter((func) => func.name.startsWith("addComponent__hylo_g"))).toHaveLength(
      2,
    );
  });

  it("defaults SBBV generic for-in to the configured default budget", () => {
    const out = transform(
      {
        code: `
            function sum<T extends object>(v: T): number {
              let count = 0;
              for (const key in v) {
                count += 1;
              }
              return count;
            }

            function main(): number {
              return sum({ x: 1, y: 2 }) + sum({ hp: 1, maxHp: 2 }) + sum({ z: 1 });
            }
          `,
        fileName: "for-in-generic-three-shapes-param.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 5 } },
    );

    const versions =
      out.p2Executable?.functions.filter((func) => func.name.startsWith("sum__hylo_g")) ?? [];
    expect(versions).toHaveLength(3);
  });

  it("respects an explicit two-version budget for generic for-in helper versioning", () => {
    expect(() =>
      transform(
        {
          code: `
            function sum<T extends object>(v: T): number {
              let count = 0;
              for (const key in v) {
                count += 1;
              }
              return count;
            }

            function main(): number {
              return sum({ x: 1, y: 2 }) + sum({ hp: 1, maxHp: 2 }) + sum({ z: 1 });
            }
          `,
          fileName: "for-in-generic-three-shapes-param.ts",
        },
        {
          createOracle: createStradaOracle,
          config: { sbbvVersionBudget: 2 } as never,
          p2Executable: { name: "x", expected: 5 },
        },
      ),
    ).toThrow("generic-helper-specialization-required");
  });

  it("versions generic object-spread helpers through a specialized caller", () => {
    const out = transform(
      {
        code: `
            interface TraitOptions<T extends object> { defaults: T }
            interface Trait<T extends object> extends TraitOptions<T> {}

            function trait<T extends object>(options: TraitOptions<T>): Trait<T> {
              return options;
            }

            const Position = trait({ defaults: { x: 0, y: 0 } });
            const Health = trait({ defaults: { hp: 100, maxHp: 100 } });

            function cloneDefaults<T extends object>(defaults: T): Record<string, number> {
              const out: Record<string, number> = {};
              for (const key in defaults) {
                const value = defaults[key as keyof T];
                if (typeof value === "number") {
                  out[key] = value;
                }
              }
              return out;
            }

            function addComponent<T extends object>(schema: Trait<T>, patch: T): number {
              const merged = { ...cloneDefaults(schema.defaults), ...patch };
              return 1;
            }

            function setComponent<T extends object>(schema: Trait<T>, patch: Partial<T>): number {
              return addComponent(schema, patch as T);
            }

            function main(): number {
              return (
                addComponent(Position as Trait<{ x: number; y: number }>, { x: 1, y: 2 }) +
                setComponent(Health as Trait<{ hp: number; maxHp: number }>, { hp: 3 })
              );
            }
          `,
        fileName: "generic-object-spread-specialized-caller.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 2 } },
    );

    const functions = out.p2Executable?.functions ?? [];
    expect(functions.filter((func) => func.name.startsWith("addComponent__hylo_g"))).toHaveLength(
      2,
    );
    expect(JSON.stringify(functions)).toContain('"value":"x"');
    expect(JSON.stringify(functions)).toContain('"value":"hp"');
  });

  it("lowers for-in over a dyn-object local through own-name enumeration", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var obj = { a: 10, b: 20 };
            let sum = 0;
            for (const key in obj) {
              sum += +obj[key];
            }
            return sum;
          }
        `,
        fileName: "for-in-dyn-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-in-dyn-object", expected: 30 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable?.entry.statements);
    expect(serialized).toContain('"op":"dyn-own-property-names"');
    expect(serialized).toContain('"op":"hylo-index"');
    expect(serialized).toContain('"op":"hylo-array-length"');
    expect(serialized).toContain('"intrinsic":"dyn-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-property-key"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
  });

  it("blocks for-in over a non-proven-static shape with exact reason", () => {
    // An empty object literal {} has no statically-known keys (it is also not
    // scalarizeable — zero fields → no scalarRecordFrames entry).
    expect(() =>
      transform(
        {
          code: `function main(): number { const m = {} as Record<string,number>; for (const k in m) {} return 0; }`,
          fileName: "for-in-empty.ts",
        },
        { createOracle: createStradaOracle, p2Executable: { name: "x", expected: 0 } },
      ),
    ).toThrow("object-shape-not-proven-static");
  });
});
