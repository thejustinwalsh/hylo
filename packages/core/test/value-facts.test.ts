import { createStradaOracle } from "@hylo/oracle-strada";
import { describe, expect, it } from "vitest";
import { transform } from "../src/transform.ts";

function lower(name: string, code: string, expected: number) {
  return transform(
    { code, fileName: `${name}.ts` },
    { createOracle: createStradaOracle, p2Executable: { name, expected } },
  ).p2Executable;
}

describe("for loop value facts", () => {
  it("reads the counter and the previous iteration's write at each branch and on exit", () => {
    const ir = lower(
      "for-carried-facts",
      `
        export function main(): number {
          let later = 0;
          let score = 0;
          for (let i = 0; i < 6; i += 1) {
            if (i === 5) break;
            if (i === 4) continue;
            if (i === 3) score += 17;
            if (later === 2) score += 7;
            later = i + 1;
          }
          return later === 4 ? score : -1;
        }
      `,
      24,
    );

    const comparison = (name: string, value: number) => ({
      op: "eq",
      left: { op: "var", name },
      right: { op: "const", value },
    });
    expect(ir?.entry.statements).toMatchObject([
      {},
      {},
      {
        op: "block",
        statements: [
          {},
          {
            op: "while",
            condition: { op: "lt", left: { op: "var", name: "i" } },
            bodyStatements: expect.arrayContaining(
              [
                comparison("i", 5),
                comparison("i", 4),
                comparison("i", 3),
                comparison("later", 2),
              ].map((condition) => expect.objectContaining({ op: "if", condition })),
            ),
          },
        ],
      },
      { op: "return", value: { op: "conditional", condition: comparison("later", 4) } },
    ]);
  });
});

describe("unary plus", () => {
  it("catches TypeError for a discarded coercion with the object declared inside try", () => {
    const ir = lower(
      "unary-plus-in-try",
      `
        export function main(): number {
          try {
            var object = { valueOf: function () { return {}; }, toString: function () { return {}; } };
            +object;
            return -1;
          } catch (e) {
            return e instanceof TypeError ? 1 : -2;
          }
        }
      `,
      1,
    );

    expect(ir?.entry.statements.at(-1)).toMatchObject({
      op: "return",
      value: {
        op: "conditional",
        condition: { op: "const", value: 1 },
        whenTrue: { op: "const", value: 1 },
      },
    });
  });
});

describe("immutable captures", () => {
  it("passes the closure to a helper with its numeric binding intact", () => {
    const ir = lower(
      "immutable-callback",
      `
        function apply(f: (n: number) => number, x: number): number {
          return f(x);
        }
        export function main(): number {
          const offset = 7;
          const addOffset = (n: number): number => n + offset;
          return apply(addOffset, 5);
        }
      `,
      12,
    );

    expect(ir?.entry.statements).toMatchObject([
      { op: "let", name: "offset", value: { op: "const", value: 7 } },
      {
        op: "let",
        value: {
          op: "closure-val",
          captures: [{ mode: "value", value: { op: "var", name: "offset" } }],
        },
      },
      { op: "return", value: { op: "call", callee: "apply" } },
    ]);
    expect(ir?.functions?.find((fn) => fn.name === "apply")?.statements).toMatchObject([
      { op: "return", value: { op: "intrinsic", intrinsic: "dyn-call-fn" } },
    ]);
  });
});
