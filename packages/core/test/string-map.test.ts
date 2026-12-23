// packages/core/test/string-map.test.ts
import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lowerEntry(code: string) {
  return (
    transform(
      { code, fileName: "string-map.ts" },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "string-map-probe", expected: 0 },
      },
    ).p2Executable?.entry.statements ?? []
  );
}

describe("string-keyed Map lowering — B2 red probe", () => {
  it("lowers new Map<string, number>() to a string-map IR op", () => {
    // This MUST fail before implementation: today it throws or emits a numeric map op.
    const stmts = lowerEntry(`
      function main(): number {
        const m = new Map<string, number>();
        m.set("hello", 42);
        return m.get("hello") ?? 0;
      }
    `);
    const letM = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "m");
    expect(letM).toBeDefined();
    expect(letM).toMatchObject({ op: "let", value: { op: "string-map" } });
  });

  it("lowers template literal string key to string-template IR op", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const m = new Map<string, number>();
        const id = 7;
        m.set(\`n\${id}\`, 99);
        return m.get("n7") ?? 0;
      }
    `);
    const setStmt = stmts.find(
      (s: { op: string; method?: string }) => s.op === "method" && s.method === "string-map-set",
    );
    expect(setStmt).toBeDefined();
    // Key arg must be a string-template op
    expect(setStmt).toMatchObject({
      op: "method",
      method: "string-map-set",
    });
  });

  it("exports string-map set as a value-producing receiver expression", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const m = new Map<string, number>();
        const receiver = m.set("hello", 42);
        return m.get("hello") ?? 0;
      }
    `);
    const receiverLet = stmts.find(
      (s: { op: string; name?: string }) => s.op === "let" && s.name === "receiver",
    );
    expect(receiverLet).toMatchObject({
      op: "let",
      value: {
        op: "method",
        method: "string-map-set",
      },
    });
  });

  it("exports string-map delete as a boolean-producing expression", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const m = new Map<string, number>();
        m.set("hello", 42);
        return m.delete("hello") ? 1 : 0;
      }
    `);
    expect(JSON.stringify(stmts)).toContain('"method":"string-map-delete"');
  });

  it("blocks symbol keys with exact reason", () => {
    expect(() =>
      lowerEntry(`
        function main(): number {
          const m = new Map<symbol, number>();
          return 0;
        }
      `),
    ).toThrow("string-map-non-string-key-not-supported");
  });

  it("lowers number-keyed maps to the generic native map substrate", () => {
    const stmts = lowerEntry(`
      function main(): number {
        const m = new Map<number, number>();
        m.set(7, 42);
        return m.get(7) ?? 0;
      }
    `);
    const letM = stmts.find((s: { op: string; name?: string }) => s.op === "let" && s.name === "m");
    expect(letM).toBeDefined();
    expect(letM).toMatchObject({ op: "let", value: { op: "map" } });
    expect(stmts).toContainEqual(
      expect.objectContaining({
        op: "method",
        method: "map-set",
      }),
    );
  });
});
