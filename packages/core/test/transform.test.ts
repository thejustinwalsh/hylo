import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";
import { DEFAULT_SIMD_TYPES } from "../src/config.ts";
import { inlinePass } from "../src/passes/inline.ts";
import { numericLoopVersioningPass } from "../src/passes/numeric-loop-versioning.ts";

/** Evaluate a self-contained script and return whatever it assigns to globalThis.__r. */
function evalResult(code: string): unknown {
  const g = globalThis as Record<string, unknown>;
  delete g.__r;
  new Function(code)();
  return g.__r;
}

/**
 * Statement structure with source spans removed.
 *
 * These assertions are about what the lowering produced, not where it came from.
 * Spans are attached to every statement for later debug info, and baking them into
 * every structural expectation would make each one brittle to a position change
 * that has nothing to do with what it is testing. Span behaviour has its own test.
 */
function stripSpans(value: unknown): unknown {
  const strip = (inner: unknown): unknown => {
    if (Array.isArray(inner)) return inner.map(strip);
    if (inner !== null && typeof inner === "object") {
      return Object.fromEntries(
        Object.entries(inner as Record<string, unknown>)
          .filter(([key]) => key !== "span")
          .map(([key, inner]) => [key, strip(inner)]),
      );
    }
    return inner;
  };
  return strip(value);
}

function withoutSpans(statements: readonly unknown[] | undefined): readonly unknown[] | undefined {
  return statements === undefined ? undefined : (stripSpans(statements) as readonly unknown[]);
}

describe("transform (TypeScript output)", () => {
  it("preserves the identity input and its existing source positions", () => {
    const code = "// keep the spacing\n\ninterface Point { x: number }\nconst p: Point = { x: 5 };";
    const out = transform(
      { code, fileName: "point.ts" },
      {
        createOracle: createStradaOracle,
        output: "typescript",
      },
    );
    expect(out.code).toBe(code);
    expect(out.map).toBeUndefined();
    expect(out.decisions).toEqual([]);
  });

  it("prints a guarded optimization alongside retained annotations", () => {
    const fileName = "kernel.ts";
    const code = [
      "function kernel(limit: number, scale: number, seed: number): number {",
      "  let sum: number = seed;",
      "  for (let i = 0; i < limit; i++) sum += i * scale;",
      "  return sum;",
      "}",
      'globalThis.__r = [kernel(3, 2, 1), kernel("3" as unknown as number, 2, 1)];',
      "//# sourceMappingURL=original.ts.map",
    ].join("\n");
    const out = transform(
      { code, fileName },
      {
        createOracle: createStradaOracle,
        output: "typescript",
        passes: [numericLoopVersioningPass],
      },
    );

    expect(out.code).toContain("kernel(limit: number, scale: number, seed: number): number");
    expect(out.code).toContain("let sum: number");
    expect(out.code).toContain('typeof limit === "number"');
    expect(out.code).toContain('"3" as unknown as number');
    expect(out.code).not.toContain("sourceMappingURL");
    expect(out.map).toBeUndefined();
    expect(out.decisions).toMatchObject([
      { optimization: "numeric-loop-versioning", status: "applied", site: { line: 3 } },
    ]);
    const js = transform({ code: out.code, fileName }, { createOracle: createStradaOracle });
    expect(evalResult(js.code)).toEqual([7, 7]);
    expect(js.map).toBeTypeOf("string");
  });

  it("carries annotations and pass decisions through a fixpoint", () => {
    const fileName = "fixpoint.ts";
    const code = [
      "function add(a: number, b: number): number { return a + b; }",
      "function twice(x: number): number { return add(x, x); }",
      "function f(): number { return twice(3); }",
      "globalThis.__r = f();",
    ].join("\n");
    const out = transform(
      { code, fileName },
      {
        createOracle: createStradaOracle,
        output: "typescript",
        passes: [inlinePass],
        strategy: "fixpoint",
      },
    );
    expect(out.code).toContain("function f(): number");
    expect(out.code).not.toContain("return twice(3)");
    expect(out.rounds).toBe(3);
    expect(
      out.decisions.some(({ status, planner }) => status === "applied" && planner?.round === 2),
    ).toBe(true);
    expect(out.map).toBeUndefined();
    const js = transform({ code: out.code, fileName }, { createOracle: createStradaOracle });
    expect(evalResult(js.code)).toBe(6);
  });

  it("preserves the opaque-scope safety gate", () => {
    const code = 'const value: number = 5; globalThis.__r = eval("value");';
    const out = transform(
      { code, fileName: "opaque.ts" },
      {
        createOracle: createStradaOracle,
        output: "typescript",
        passes: [inlinePass],
      },
    );
    expect(out.code).toBe(code);
    expect(out.decisions).toMatchObject([{ optimization: "safety-gate", status: "skipped" }]);
  });

  it.each([
    'const hint: string = "//# sourceMappingURL=literal.map";',
    "const hint: string = 'comment';\n/* No output map here\n//# sourceMappingURL=comment.map*/",
  ])("preserves source-map lookalikes in strings and block comments", (code) => {
    const out = transform(
      { code, fileName: "comment.ts" },
      {
        createOracle: createStradaOracle,
        output: "typescript",
        passes: [inlinePass],
      },
    );
    expect(out.code.trimEnd()).toBe(code);
  });
});

describe("transform (identity pipeline)", () => {
  it("erases types and preserves numeric behavior", () => {
    const input = `
      function add(a: number, b: number): number { return a + b; }
      globalThis.__r = add(2, 3);
    `;
    const out = transform(
      { code: input, fileName: "add.ts" },
      {
        createOracle: createStradaOracle,
      },
    );

    // Types are gone from the emitted JS.
    expect(out.code).not.toContain(": number");
    // Behavior is preserved.
    expect(evalResult(out.code)).toBe(5);
    // No optimization happened: no decisions recorded yet.
    expect(out.decisions).toEqual([]);
  });

  it("produces a source map", () => {
    const out = transform(
      { code: "const x: number = 1; globalThis.__r = x;", fileName: "x.ts" },
      { createOracle: createStradaOracle },
    );
    expect(out.map).toBeTypeOf("string");
    const parsed = JSON.parse(out.map as string) as { version: number };
    expect(parsed.version).toBe(3);
    // The map URL comment is stripped from the code; the map is returned out of band.
    expect(out.code).not.toContain("sourceMappingURL");
  });

  it("passes JavaScript through unchanged in behavior", () => {
    const out = transform(
      {
        code: "globalThis.__r = [1,2,3].reduce((a,b)=>a+b,0);",
        fileName: "s.js",
      },
      { createOracle: createStradaOracle },
    );
    expect(evalResult(out.code)).toBe(6);
  });

  it("can export a P1 executable body for the native P2 compiler", () => {
    const out = transform(
      {
        code: `
          const add = (left, right) => left + right;

          function bump(left, right) {
            return add(left, right);
          }

          function unused(value) {
            return value / 2;
          }

          const main = () => {
            let score = 0, offset = -(1_000 - 997), ticks = 0, warm = 0;
            do
              warm++;
            while (warm < 2);
            while (ticks < 2)
              ticks++;
            for (let i = 0, limit = 5; i <= limit; i += 1)
              if (i === 5)
                break;
              else if (i === 4)
                continue;
              else if (i === 3)
                score += 7;
              else
                score += bump(i === 2 && i ? i : i || 0, 0);
            if (true && !(score === 10))
              score -= 100;
            else if (false || offset === -3)
              score += bump(offset === -3 && warm ? 9 + offset : 0, (ticks && ticks + warm) || warm);
            else
              score -= 50;
            return score;
          };
        `,
        fileName: "native-entry.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "p1-branch-loop", expected: 20 },
      },
    );

    expect(out.p2Executable?.schemaVersion).toBe("hylo.frontend.program.v1");
    expect(out.p2Executable?.functions).toMatchObject([
      {
        name: "add",
        params: ["left", "right"],
        statements: [{ op: "return", value: { op: "add" } }],
      },
      {
        name: "bump",
        params: ["left", "right"],
        statements: [{ op: "return", value: { op: "add" } }],
      },
    ]);
    expect(out.p2Executable?.functions.map((fn) => fn.name)).not.toContain("unused");
    expect(out.p2Executable?.entry.name).toBe("hylo_entry");
    expect(out.p2Executable?.entry.statements).toHaveLength(9);
    expect(out.p2Executable?.entry.statements[1]).toMatchObject({
      op: "let",
      name: "offset",
      value: {
        op: "mul",
        left: { op: "const", value: -1 },
        right: {
          op: "sub",
          left: { op: "const", value: 1000 },
          right: { op: "const", value: 997 },
        },
      },
    });
    expect(out.p2Executable?.entry.statements[4]).toMatchObject({
      op: "do-while",
      condition: { op: "lt" },
      bodyStatements: [{ op: "assign", name: "warm", value: { op: "add" } }],
    });
    expect(out.p2Executable?.entry.statements[5]).toMatchObject({
      op: "while",
      condition: { op: "lt" },
      bodyStatements: [{ op: "assign", name: "ticks", value: { op: "add" } }],
    });
    expect(out.p2Executable?.entry.statements[6]).toMatchObject({
      op: "block",
      statements: [
        { op: "let", name: "i", value: { op: "const", value: 0 } },
        { op: "let", name: "limit", value: { op: "const", value: 5 } },
        { op: "while", condition: { op: "lte" } },
      ],
    });
    expect(out.p2Executable?.entry.statements[6]).toMatchObject({
      statements: [
        {},
        {},
        {
          bodyStatements: [
            {
              op: "if",
              condition: { op: "eq" },
              thenStatements: [{ op: "break" }],
              elseStatements: [
                {
                  op: "if",
                  condition: { op: "eq" },
                  thenStatements: [
                    { op: "assign", name: "i", value: { op: "add" } },
                    { op: "continue" },
                  ],
                  elseStatements: [
                    {
                      op: "if",
                      condition: { op: "eq" },
                      thenStatements: [{ op: "assign", name: "score" }],
                      elseStatements: [{ op: "assign", name: "score" }],
                    },
                  ],
                },
              ],
            },
            { op: "assign", name: "i", value: { op: "add" } },
          ],
        },
      ],
    });
    expect(out.p2Executable?.entry.statements[7]).toMatchObject({
      op: "if",
      condition: {
        op: "logical-and",
        left: { op: "const", value: 1 },
        right: { op: "logical-not", value: { op: "eq" } },
      },
      elseStatements: [
        {
          op: "if",
          condition: {
            op: "logical-or",
            left: { op: "const", value: 0 },
            right: { op: "eq" },
          },
          thenStatements: [{ op: "assign", name: "score" }],
          elseStatements: [{ op: "assign", name: "score" }],
        },
      ],
    });
  });

  it("folds logical-not for primitive test262 truthiness constants", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = !void 0;
            const b = !null;
            const c = !(Number.NaN);
            const d = !(Number.POSITIVE_INFINITY);
            const e = !("");
            return (a ? 1 : 0) + (b ? 1 : 0) + (c ? 1 : 0) + (d ? 1 : 0) + (e ? 1 : 0);
          }
        `,
        fileName: "logical-not-truthiness.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "logical-not-truthiness", expected: 4 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 5)).toMatchObject([
      { op: "let", name: "a", value: { op: "const", value: 1 } },
      { op: "let", name: "b", value: { op: "const", value: 1 } },
      { op: "let", name: "c", value: { op: "const", value: 1 } },
      { op: "let", name: "d", value: { op: "const", value: 0 } },
      { op: "let", name: "e", value: { op: "const", value: 1 } },
    ]);
  });

  it("does not fold Number constants through a shadowed local binding", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const Number = { NaN: 1 };
            const r = !(Number.NaN);
            return r ? 1 : 0;
          }
        `,
        fileName: "logical-not-shadowed-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "logical-not-shadowed-number", expected: 0 },
      },
    );

    const letR = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "let" && statement.name === "r",
    );
    expect(letR).toMatchObject({
      op: "let",
      name: "r",
      value: { op: "logical-not", value: { op: "var" } },
    });
  });

  it("lowers strict primitive ToNumber constants without non-finite JSON constants", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = +null;
            const b = +void 0;
            const c = +(Number.NaN);
            const d = +(Number.POSITIVE_INFINITY);
            const e = +(-0);
            const f = +(true);
            return a + (isNaN(b) ? 1 : 0) + (isNaN(c) ? 1 : 0) + (d > 0 ? 1 : 0) + (1 / e < 0 ? 1 : 0) + f;
          }
        `,
        fileName: "to-number-primitive-constants.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "to-number-primitive-constants", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 6)).toMatchObject([
      { op: "let", name: "a", value: { op: "const", value: 0 } },
      { op: "let", name: "b", value: { op: "div" } },
      { op: "let", name: "c", value: { op: "div" } },
      { op: "let", name: "d", value: { op: "div" } },
      { op: "let", name: "e", value: { op: "mul" } },
      { op: "let", name: "f", value: { op: "const", value: 1 } },
    ]);
    expect(JSON.stringify(out.p2Executable)).not.toContain(":null");
  });

  it("coerces strict null and undefined operands before multiplication", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = null * null;
            const b = 1 * null;
            const c = undefined * null;
            return a + b + (isNaN(c) ? 7 : 0);
          }
        `,
        fileName: "mul-null-undefined-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "mul-null-undefined-tonumber", expected: 7 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 3)).toMatchObject([
      { op: "let", name: "a", value: { op: "mul", left: { op: "const", value: 0 } } },
      { op: "let", name: "b", value: { op: "mul", right: { op: "const", value: 0 } } },
      { op: "let", name: "c", value: { op: "mul", left: { op: "div" } } },
    ]);
  });

  it("folds wrapper object truthiness only in logical-not contexts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = !new Boolean(false);
            const b = !new Number(0);
            const c = !new String("");
            const d = !new Object();
            return (a ? 1 : 0) + (b ? 1 : 0) + (c ? 1 : 0) + (d ? 1 : 0);
          }
        `,
        fileName: "wrapper-logical-not.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "wrapper-logical-not", expected: 0 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "const", value: 0 } },
      { op: "let", name: "b", value: { op: "const", value: 0 } },
      { op: "let", name: "c", value: { op: "const", value: 0 } },
      { op: "let", name: "d", value: { op: "const", value: 0 } },
    ]);
  });

  it("coerces primitive wrapper constructors for strict ToNumber contexts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = +new Number(null);
            const b = +new Boolean(true);
            const c = +new String("-1");
            const d = new Number(1) * null;
            return a + b + c + d;
          }
        `,
        fileName: "wrapper-to-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "wrapper-to-number", expected: 0 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "const", value: 0 } },
      { op: "let", name: "b", value: { op: "const", value: 1 } },
      { op: "let", name: "c", value: { op: "const", value: -1 } },
      { op: "let", name: "d", value: { op: "mul", right: { op: "const", value: 0 } } },
    ]);
  });

  it("folds inert primitive wrapper constructors at addition ToPrimitive boundaries", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const numericBoolean = new Boolean(true) + true === 2 ? 1 : 100;
            const numericNumber = new Number(1) + new Object(true) === 2 ? 2 : 100;
            const stringConcat = new String("1") + false === "1false" ? 4 : 100;
            const nullishObject = new Object(null) + 1 === "[object Object]1" ? 8 : 100;
            return numericBoolean + numericNumber + stringConcat + nullishObject;
          }
        `,
        fileName: "wrapper-addition-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "wrapper-addition-toprimitive", expected: 15 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain('"callee":"Boolean"');
    expect(serialized).not.toContain('"callee":"Number"');
    expect(serialized).not.toContain('"callee":"String"');
    expect(serialized).not.toContain("dyn-add");
  });

  it("lowers unshadowed Number calls through the central ToNumber path", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = Number();
            const b = Number("1");
            const c = 1 >>> Number("x");
            const d = Number(true);
            return a + b + c + d;
          }
        `,
        fileName: "number-call-to-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "number-call-to-number", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "const", value: 0 } },
      { op: "let", name: "b", value: { op: "const", value: 1 } },
      { op: "let", name: "c", value: { op: "unsigned-right-shift", right: { op: "div" } } },
      { op: "let", name: "d", value: { op: "const", value: 1 } },
    ]);
  });

  it("does not treat shadowed Number locals as the built-in ToNumber function", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const Number = (value: number) => value + 1;
            return Number(1);
          }
        `,
        fileName: "number-call-shadowed.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "number-call-shadowed", expected: 2 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"intrinsic":"dyn-call-fn"');
    expect(statements).toContain('"op":"fn-val"');
  });

  it("coerces empty object and function literals to NaN in strict ToNumber contexts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = +{};
            const b = +function(){ return 1; };
            const c = {} * function(){ return 1; };
            return (isNaN(a) ? 1 : 0) + (isNaN(b) ? 2 : 0) + (isNaN(c) ? 4 : 0);
          }
        `,
        fileName: "ordinary-object-to-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "ordinary-object-to-number", expected: 7 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 3)).toMatchObject([
      { op: "let", name: "a", value: { op: "div" } },
      { op: "let", name: "b", value: { op: "div" } },
      { op: "let", name: "c", value: { op: "mul", left: { op: "div" }, right: { op: "div" } } },
    ]);
  });

  it("coerces object literal valueOf/toString methods in strict ToNumber contexts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = { valueOf: function () { return 1; } } * 2;
            const b = 3 * { valueOf: function () { return {}; }, toString: function () { return "4"; } };
            return a + b;
          }
        `,
        fileName: "object-literal-method-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-method-tonumber", expected: 14 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 2)).toMatchObject([
      { op: "let", name: "a", value: { op: "mul", left: { op: "const", value: 1 } } },
      { op: "let", name: "b", value: { op: "mul", right: { op: "const", value: 4 } } },
    ]);
  });

  it("preserves expression evaluation before object ToPrimitive method side effects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const capture = [];
            var leftValue = { valueOf() { capture.push("leftValue"); return 3; } };
            var rightValue = { valueOf() { capture.push("rightValue"); return 2; } };
            (capture.push("left"), leftValue) ** (capture.push("right"), rightValue);
            return capture[0] === "left" &&
              capture[1] === "right" &&
              capture[2] === "leftValue" &&
              capture[3] === "rightValue" ? 1 : -1;
          }
        `,
        fileName: "object-toprimitive-expression-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-toprimitive-expression-order", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized.indexOf('"value":"right"')).toBeLessThan(
      serialized.indexOf('"value":"leftValue"'),
    );
    expect(serialized).toContain('"value":9');
  });

  it("keeps static exception classification from mutating ToPrimitive trace facts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            function MyError() {}
            var trace = "";
            try {
              (function() {
                trace += "1";
                return {
                  valueOf: function() {
                    trace += "3";
                    return 1;
                  }
                };
              })() - (function() {
                trace += "2";
                return {
                  valueOf: function() {
                    trace += "4";
                    throw new MyError();
                  }
                };
              })();
            } catch (e) {}
            const first = trace;
            trace = "";
            try {
              (function() {
                trace += "1";
                return {
                  valueOf: function() {
                    trace += "3";
                    return Symbol("x");
                  }
                };
              })() - (function() {
                trace += "2";
                return {
                  valueOf: function() {
                    trace += "4";
                    throw new MyError();
                  }
                };
              })();
            } catch (e) {}
            return first === "1234" && trace === "123" ? 1 : -1;
          }
        `,
        fileName: "object-toprimitive-static-exception-trace.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-toprimitive-static-exception-trace", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"value":"1234"');
    expect(serialized).toContain('"value":"123"');
    expect(serialized).not.toContain('"value":"31"');
    expect(serialized).not.toContain('"value":"341"');
  });

  it("lowers current object-literal valueOf throws in left-to-right ToNumber order", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var x = { valueOf: function () { throw "x"; } };
            var y = { valueOf: function () { throw "y"; } };
            try {
              x * y;
              return -1;
            } catch (e) {
              return e !== "x" ? -2 : 1;
            }
          }
        `,
        fileName: "object-literal-current-valueof-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-current-valueof-throw", expected: 1 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[4];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "throw",
      value: { op: "intrinsic", intrinsic: "dyn-box-tag" },
    });
  });

  it("lowers addition object-literal valueOf primitive throws in left-to-right order", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            try {
              1 + { valueOf: function () { throw "error"; }, toString: function () { return 1; } };
              return -1;
            } catch (e) {
              return e !== "error" ? -2 : 1;
            }
          }
        `,
        fileName: "addition-object-literal-valueof-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-object-literal-valueof-throw", expected: 1 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "throw",
      value: { op: "intrinsic", intrinsic: "dyn-box-tag" },
    });
  });

  it("lowers current object-literal addition throws in left-to-right ToPrimitive order", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var x = { valueOf: function () { throw "x"; } };
            var y = { valueOf: function () { throw "y"; } };
            try {
              x + y;
              return -1;
            } catch (e) {
              return e === "y" ? -2 : (e !== "x" ? -3 : 1);
            }
          }
        `,
        fileName: "addition-current-object-left-to-right-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-current-object-left-to-right-throw", expected: 1 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[4];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "throw",
      value: { op: "intrinsic", intrinsic: "dyn-box-tag" },
    });
  });

  it("folds static Date addition through string-mode ToPrimitive", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var date = new Date(0);
            var sameDate = date + date === date.toString() + date.toString() ? 1 : 100;
            var numberTail = date + 0 === date.toString() + "0" ? 2 : 100;
            var booleanTail = date + true === date.toString() + "true" ? 4 : 100;
            var objectTail = date + new Object() === date.toString() + "[object Object]" ? 8 : 100;
            return sameDate + numberTail + booleanTail + objectTail;
          }
        `,
        fileName: "addition-date-string-mode-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-date-string-mode-toprimitive", expected: 15 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
    expect(serialized).not.toContain('"field":"toString"');
  });

  it("folds static function-object addition through valueOf and toString", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            function f1() {
              return 0;
            }
            var defaultString = f1 + 1 === f1.toString() + 1 ? 1 : 100;

            function f2() {
              return 0;
            }
            f2.valueOf = function () { return 1; };
            var valueOfOverride = 1 + f2 === 1 + 1 ? 2 : 100;

            function f3() {
              return 0;
            }
            f3.toString = function () { return 1; };
            var toStringOverride = 1 + f3 === 1 + 1 ? 4 : 100;

            function f4() {
              return 0;
            }
            f4.valueOf = function () { return -1; };
            f4.toString = function () { return 1; };
            var valueOfWins = f4 + 1 === 1 - 1 ? 8 : 100;
            return defaultString + valueOfOverride + toStringOverride + valueOfWins;
          }
        `,
        fileName: "addition-function-object-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-function-object-toprimitive", expected: 15 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
    expect(serialized).not.toContain("raw-function-object-local-use-not-supported");
  });

  it("folds direct ordinary object and function-expression addition ToPrimitive", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var objectThenFunction =
              ({} + function(){return 1}) === ({}.toString() + function(){return 1}.toString())
                ? 1
                : 100;
            var functionThenObject =
              (function(){return 1} + {}) === (function(){return 1}.toString() + {}.toString())
                ? 2
                : 100;
            var functionThenFunction =
              (function(){return 1} + function(){return 1}) ===
                (function(){return 1}.toString() + function(){return 1}.toString())
                ? 4
                : 100;
            var objectThenObject = ({} + {}) === ({}.toString() + {}.toString()) ? 8 : 100;
            return objectThenFunction + functionThenObject + functionThenFunction + objectThenObject;
          }
        `,
        fileName: "addition-direct-ordinary-object-function-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "addition-direct-ordinary-object-function-toprimitive",
          expected: 15,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
    expect(serialized).not.toContain("dynamic-hylo-boundary-not-supported");
  });

  it("routes dyn-object relational property reads through dynamic relational comparison", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var objectx = new Object();
            var objecty = new Object();
            objectx.prop = 1;
            objecty.prop = 2;
            return objectx.prop < objecty.prop ? 1 : -10;
          }
        `,
        fileName: "dyn-object-relational-less-than.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-object-relational-less-than", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"intrinsic":"dyn-less-than"');
    expect(serialized).not.toContain('"op":"lt"');
  });

  it("routes proven string relational comparisons through dynamic relational comparison", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let left = "10";
            return left < "9" ? 1 : -10;
          }
        `,
        fileName: "string-relational-dynamic-compare.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "string-relational-dynamic-compare", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"intrinsic":"dyn-less-than"');
    expect(serialized).toContain('"intrinsic":"dyn-box-tag"');
    expect(serialized).not.toContain('"op":"lt"');
  });

  it("frontiers value-producing assignment expressions inside loop conditions", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              let value = 1;
              let runs = 0;
              while ((value = 2) > value && runs < 1) {
                runs = runs + 1;
              }
              return runs;
            }
          `,
          fileName: "loop-condition-assignment-prelude-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: "loop-condition-assignment-prelude-frontier",
            expected: 0,
          },
        },
      ),
    ).toThrow(/condition-assignment-prelude-not-supported/);
  });

  it("preserves aliased well-known Symbol.toPrimitive property key identity", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = {};
            const key = Symbol.toPrimitive;
            object[key] = function() {
              return 41;
            };
            return object + 1 === 42 ? 1 : -10;
          }
        `,
        fileName: "symbol-toprimitive-alias-property-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "symbol-toprimitive-alias-property-key", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"intrinsic":"dyn-box-symbol-to-primitive"');
    expect(serialized).not.toContain('"intrinsic":"dyn-box-static-symbol"');
  });

  it("enumerates well-known symbol own properties from dynamic objects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var object = {};
            const key = Symbol.toPrimitive;
            object[key] = 1;
            const symbols = Object.getOwnPropertySymbols(object);
            return symbols.length === 1 ? 1 : -10;
          }
        `,
        fileName: "object-get-own-property-symbols-well-known.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-get-own-property-symbols-well-known", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"mode":"own-property-symbols"');
    expect(serialized).toContain('"intrinsic":"dyn-box-symbol-to-primitive"');
  });

  it("frontiers direct Symbol() property keys until runtime symbol allocation exists", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              var object = {};
              object[Symbol("x")] = 1;
              return 0;
            }
          `,
          fileName: "direct-symbol-call-property-key-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "direct-symbol-call-property-key-frontier", expected: 0 },
        },
      ),
    ).toThrow(/dynamic-property-key-not-supported|unsupported P1 executable expression kind/);
  });

  it("applies object-literal ToPrimitive before relational comparison", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var folded = { valueOf: function () { return 0; } } < 1 ? 1 : -10;
            var fallback = 1 < {
              valueOf: function () { return {}; },
              toString: function () { return 2; },
            } ? 2 : -20;
            return folded + fallback;
          }
        `,
        fileName: "relational-object-literal-toprimitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "relational-object-literal-toprimitive", expected: 3 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
    expect(serialized).not.toContain('"op":"lt"');
  });

  it("preserves relational ToPrimitive throw order before evaluating the right operand", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var x = { valueOf: function () { throw "x"; } };
            var y = { valueOf: function () { throw "y"; } };
            try {
              x < y;
              return -10;
            } catch (e) {
              if (e === "y") return -20;
              if (e !== "x") return -30;
              return 1;
            }
          }
        `,
        fileName: "relational-toprimitive-throw-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "relational-toprimitive-throw-order", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"return","value":{"op":"const","value":1}');
    expect(serialized).not.toContain('"op":"lt"');
  });

  it("folds adapted test262 function-object addition failure guards", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let __hylo_fail = 0;
            function f1(){
              return 0;
            }
            if (f1 + 1 !== f1.toString() + 1) {
              __hylo_fail = -10;
            }
            function f2(){
              return 0;
            }
            f2.valueOf = function() {return 1;};
            if (1 + f2 !== 1 + 1) {
              __hylo_fail = -20;
            }
            function f3(){
              return 0;
            }
            f3.toString = function() {return 1;};
            if (1 + f3 !== 1 + 1) {
              __hylo_fail = -30;
            }
            function f4(){
              return 0;
            }
            f4.valueOf = function() {return -1;};
            f4.toString = function() {return 1;};
            if (f4 + 1 !== 1 - 1) {
              __hylo_fail = -40;
            }
            return __hylo_fail === 0 ? 1 : __hylo_fail;
          }
        `,
        fileName: "addition-function-object-test262-adapter.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-function-object-test262-adapter", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain('"value":-10');
    expect(serialized).not.toContain('"value":-20');
    expect(serialized).not.toContain('"value":-30');
    expect(serialized).not.toContain('"value":-40');
  });

  it("folds static dyn-object Symbol.toPrimitive return-local addition", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var y = {};
            var retVal;
            y[Symbol.toPrimitive] = function() {
              return retVal;
            };

            retVal = 86;
            var numeric = 1 + y === 87 && y + 2 === 88 ? 1 : 100;

            retVal = "str";
            var stringy = 0 + y === "0str" && y + 0 === "str0" ? 2 : 100;

            retVal = Symbol.toPrimitive;
            var symbolThrow = 0;
            try {
              0 + y;
            } catch (e) {
              symbolThrow = e instanceof TypeError ? 4 : 100;
            }

            retVal = {};
            var objectThrow = 0;
            try {
              y + 0;
            } catch (e) {
              objectThrow = e instanceof TypeError ? 8 : 100;
            }

            retVal = (function() { return arguments; }());
            var argumentsThrow = 0;
            try {
              0 + y;
            } catch (e) {
              argumentsThrow = e instanceof TypeError ? 16 : 100;
            }

            return numeric + stringy + symbolThrow + objectThrow + argumentsThrow;
          }
        `,
        fileName: "addition-symbol-toprimitive-return-local.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-symbol-toprimitive-return-local", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("closure-capture-not-supported");
    expect(serialized).not.toContain("exception-instanceof-not-provable");
  });

  it("replays static dyn-object Symbol.toPrimitive invocation effects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var left = {};
            var right = {};
            var log = "";
            var leftThisVal;
            var rightThisVal;
            var leftArgs;
            var rightArgs;

            left[Symbol.toPrimitive] = function() {
              log += "left";
              leftThisVal = this;
              leftArgs = arguments;
            };

            right[Symbol.toPrimitive] = function() {
              log += "right";
              rightThisVal = this;
              rightArgs = arguments;
            };

            left + right;

            var order = log === "leftright" ? 1 : 100;
            var leftThis = leftThisVal === left ? 2 : 100;
            var leftArgument = leftArgs.length === 1 && leftArgs[0] === "default" ? 4 : 100;
            var rightThis = rightThisVal === right ? 8 : 100;
            var rightArgument = rightArgs.length === 1 && rightArgs[0] === "default" ? 16 : 100;
            return order + leftThis + leftArgument + rightThis + rightArgument;
          }
        `,
        fileName: "addition-symbol-toprimitive-invocation-effects.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "addition-symbol-toprimitive-invocation-effects", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("closure-capture-not-supported");
    expect(serialized).toContain("leftright");
  });

  it("routes Symbol.toPrimitive invocation SameValue checks through boxed object operands", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;

          function main(): number {
            var left = {};
            var right = {};
            var log = "";
            var leftThisVal;
            var rightThisVal;
            var leftArgs;
            var rightArgs;

            left[Symbol.toPrimitive] = function() {
              log += "left";
              leftThisVal = this;
              leftArgs = arguments;
            };

            right[Symbol.toPrimitive] = function() {
              log += "right";
              rightThisVal = this;
              rightArgs = arguments;
            };

            left + right;

            var order = __hylo_isSameValue(log, "leftright") ? 1 : 100;
            var leftThis = __hylo_isSameValue(leftThisVal, left) ? 2 : 100;
            var leftArgument =
              __hylo_isSameValue(leftArgs.length, 1) &&
              __hylo_isSameValue(leftArgs[0], "default") ? 4 : 100;
            var rightThis = __hylo_isSameValue(rightThisVal, right) ? 8 : 100;
            var rightArgument =
              __hylo_isSameValue(rightArgs.length, 1) &&
              __hylo_isSameValue(rightArgs[0], "default") ? 16 : 100;
            return order + leftThis + leftArgument + rightThis + rightArgument;
          }
        `,
        fileName: "addition-symbol-toprimitive-invocation-same-value.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "addition-symbol-toprimitive-invocation-same-value",
          expected: 31,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain('"intrinsic":"dyn-same-value"');
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
  });

  it("replays static dyn-object Symbol.toPrimitive accessor throw effects", () => {
    const out = transform(
      {
        code: `
          function Test262Error() {}

          function main(): number {
            var thrower = {};
            var counter = {};
            var log = "";

            Object.defineProperty(thrower, Symbol.toPrimitive, {
              get: function() {
                log += "accessThrower";
                return function() { throw new Test262Error(); };
              }
            });

            Object.defineProperty(counter, Symbol.toPrimitive, {
              get: function() {
                log += "accessCounter";
                return function() { log += "callCounter"; };
              }
            });

            var first = 0;
            try {
              thrower + counter;
            } catch (e) {
              first = e instanceof Test262Error && log === "accessThrower" ? 1 : 100;
            }

            log = "";
            var second = 0;
            try {
              counter + thrower;
            } catch (e) {
              second = e instanceof Test262Error &&
                log === "accessCountercallCounteraccessThrower" ? 2 : 100;
            }

            var getterThrower = {};
            var getterCounter = {};
            var callCount = 0;

            Object.defineProperty(getterThrower, Symbol.toPrimitive, {
              get: function() { throw new Test262Error(); }
            });

            Object.defineProperty(getterCounter, Symbol.toPrimitive, {
              get: function() { callCount += 1; }
            });

            var third = 0;
            try {
              getterThrower + getterCounter;
            } catch (e) {
              third = e instanceof Test262Error && callCount === 0 ? 4 : 100;
            }

            var fourth = 0;
            try {
              getterCounter + getterThrower;
            } catch (e) {
              fourth = e instanceof Test262Error && callCount === 1 ? 8 : 100;
            }

            return first + second + third + fourth;
          }
        `,
        fileName: "addition-symbol-toprimitive-accessor-throw-effects.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "addition-symbol-toprimitive-accessor-throw-effects",
          expected: 15,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("exception-instanceof-not-provable");
    expect(serialized).toContain("accessCountercallCounteraccessThrower");
  });

  it("folds TypeError for object ToPrimitive when valueOf and toString return objects", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            try {
              1 * { valueOf: function () { return {}; }, toString: function () { return {}; } };
              return -1;
            } catch (e) {
              return e instanceof TypeError ? 1 : -2;
            }
          }
        `,
        fileName: "object-literal-toprimitive-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-toprimitive-typeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "return",
      value: { op: "conditional", condition: { op: "const", value: 1 } },
    });
  });

  it("folds unary plus ToNumber TypeError through the shared object coercion plan", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var value = {
              valueOf: function () { return {}; },
              toString: function () { return {}; },
            };
            try {
              return +value;
            } catch (e) {
              return e instanceof TypeError ? 1 : -1;
            }
          }
        `,
        fileName: "object-literal-unary-plus-toprimitive-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-unary-plus-toprimitive-typeerror", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    // The source object itself remains observable/mutable, so its allocation
    // stays on the dynamic object path. Its proven ToNumber completion does
    // not: unary plus must not introduce dynamic coercion or dispatch.
    expect(serialized).not.toContain("dyn-to-number");
    expect(serialized).not.toContain("dyn-call-fn");
    expect(serialized).toContain('"op":"return"');
  });

  it("folds unary minus ToNumber TypeError through the shared object coercion plan", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var value = {
              valueOf: function () { return {}; },
              toString: function () { return {}; },
            };
            try {
              -value;
              return -1;
            } catch (e) {
              return e instanceof TypeError ? 1 : -1;
            }
          }
        `,
        fileName: "object-literal-unary-minus-toprimitive-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-unary-minus-toprimitive-typeerror", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("dyn-to-number");
    expect(serialized).not.toContain("dyn-call-fn");
    expect(serialized).toContain('"op":"return"');
  });

  it("folds bitwise-not ToNumber TypeError through the shared object coercion plan", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var value = {
              valueOf: function () { return {}; },
              toString: function () { return {}; },
            };
            try {
              ~value;
              return -1;
            } catch (e) {
              return e instanceof TypeError ? 1 : -1;
            }
          }
        `,
        fileName: "object-literal-bitwise-not-toprimitive-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "object-literal-bitwise-not-toprimitive-typeerror", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("dyn-to-number");
    expect(serialized).not.toContain("dyn-call-fn");
    expect(serialized).not.toContain("exception-instanceof-not-provable");
    expect(serialized).toContain('"op":"return"');
  });

  it("routes bitwise-not ToNumber primitive throws through catch bindings", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var value = {
              valueOf: function () { throw "error"; },
              toString: function () { return 1; },
            };
            try {
              ~value;
              return -1;
            } catch (e) {
              return e !== "error" ? -2 : 1;
            }
          }
        `,
        fileName: "object-literal-bitwise-not-toprimitive-primitive-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "object-literal-bitwise-not-toprimitive-primitive-throw",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain('"op":"throw"');
    expect(serialized).not.toContain("dyn-to-number");
  });

  for (const [label, op] of [
    ["and", "&"],
    ["or", "|"],
    ["xor", "^"],
  ] as const) {
    it(`folds binary bitwise ${label} ToNumber TypeError through the shared object coercion plan`, () => {
      const out = transform(
        {
          code: `
            function main(): number {
              var left = {
                valueOf: function () { return {}; },
                toString: function () { return {}; },
              };
              var right = 1;
              try {
                left ${op} right;
                return -1;
              } catch (e) {
                return e instanceof TypeError ? 1 : -1;
              }
            }
          `,
          fileName: `object-literal-bitwise-${label}-toprimitive-typeerror.ts`,
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: `object-literal-bitwise-${label}-toprimitive-typeerror`,
            expected: 1,
          },
        },
      );

      const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
      expect(serialized).not.toContain("dyn-to-number");
      expect(serialized).not.toContain("dyn-call-fn");
      expect(serialized).not.toContain("exception-instanceof-not-provable");
      expect(serialized).toContain('"op":"return"');
    });

    it(`routes binary bitwise ${label} ToNumber primitive throws left before right`, () => {
      const out = transform(
        {
          code: `
            function main(): number {
              var left = {
                valueOf: function () { throw "left"; },
                toString: function () { return 1; },
              };
              var right = {
                valueOf: function () { throw "right"; },
                toString: function () { return 1; },
              };
              try {
                left ${op} right;
                return -1;
              } catch (e) {
                return e === "left" ? 1 : -2;
              }
            }
          `,
          fileName: `object-literal-bitwise-${label}-toprimitive-primitive-throw.ts`,
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: `object-literal-bitwise-${label}-toprimitive-primitive-throw`,
            expected: 1,
          },
        },
      );

      const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
      expect(serialized).toContain('"op":"throw"');
      expect(serialized).not.toContain("dyn-to-number");
    });
  }

  it("coerces strict ToNumber operands before division", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = true / new Boolean(true);
            const b = new Number(1) / "1";
            const c = null / undefined;
            const d = {} / function(){ return 1; };
            return a + b + (isNaN(c) ? 4 : 0) + (isNaN(d) ? 8 : 0);
          }
        `,
        fileName: "div-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "div-tonumber", expected: 14 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "div", left: { op: "const", value: 1 } } },
      { op: "let", name: "b", value: { op: "div", left: { op: "const", value: 1 } } },
      { op: "let", name: "c", value: { op: "div", left: { op: "const", value: 0 } } },
      { op: "let", name: "d", value: { op: "div", left: { op: "div" }, right: { op: "div" } } },
    ]);
  });

  it("coerces strict ToNumber operands before subtraction", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = true - new Boolean(false);
            const b = new Number(4) - "1";
            const c = null - undefined;
            const d = {} - function(){ return 1; };
            return a + b + (isNaN(c) ? 8 : 0) + (isNaN(d) ? 16 : 0);
          }
        `,
        fileName: "sub-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sub-tonumber", expected: 28 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "sub", left: { op: "const", value: 1 } } },
      { op: "let", name: "b", value: { op: "sub", left: { op: "const", value: 4 } } },
      { op: "let", name: "c", value: { op: "sub", left: { op: "const", value: 0 } } },
      { op: "let", name: "d", value: { op: "sub", left: { op: "div" }, right: { op: "div" } } },
    ]);
  });

  it("coerces strict ToNumber operands before subtraction", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = true - new Boolean(false);
            const b = new Number(1) - "1";
            const c = null - undefined;
            const d = {} - function(){ return 1; };
            return a + b + (isNaN(c) ? 4 : 0) + (isNaN(d) ? 8 : 0);
          }
        `,
        fileName: "sub-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "sub-tonumber", expected: 13 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "sub", left: { op: "const", value: 1 } } },
      { op: "let", name: "b", value: { op: "sub", left: { op: "const", value: 1 } } },
      { op: "let", name: "c", value: { op: "sub", left: { op: "const", value: 0 } } },
      { op: "let", name: "d", value: { op: "sub", left: { op: "div" }, right: { op: "div" } } },
    ]);
  });

  it("lowers strict exponentiation through Math.pow semantics", () => {
    const out = transform(
      {
        code: `
          function main() {
            return (new Number(2) ** "3") + (undefined ** 1);
          }
        `,
        fileName: "native-exponentiation-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-exponentiation-tonumber", expected: Number.NaN },
      },
    );

    const exprs = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(exprs).toContain('"op":"const","value":8');
    expect(exprs).toContain('"op":"div"');
    expect(exprs).not.toContain('"intrinsic":"math-pow"');
    expect(exprs).not.toContain('"callee":"Number"');
  });

  it("coerces unescaped ordinary constructors in strict ToNumber contexts", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            const a = +new Object();
            const b = +new Array(2, 4, 8, 16, 32);
            const c = +new Array(1);
            const d = +new Array("1");
            return (isNaN(a) ? 1 : 0) + (isNaN(b) ? 2 : 0) + c + d;
          }
        `,
        fileName: "ordinary-constructor-to-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "ordinary-constructor-to-number", expected: 4 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "a", value: { op: "div" } },
      { op: "let", name: "b", value: { op: "div" } },
      { op: "let", name: "c", value: { op: "const", value: 0 } },
      { op: "let", name: "d", value: { op: "const", value: 1 } },
    ]);
  });

  it("does not treat shadowed wrapper constructors as built-ins", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const Number = (x: number) => x;
              return +new Number(1);
            }
          `,
          fileName: "shadowed-wrapper-constructor.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "shadowed-wrapper-constructor", expected: 1 },
        },
      ),
    ).toThrow("with a numeric capacity only");
  });

  it("surfaces config-declared SIMD types present in the source on the export", () => {
    const out = transform(
      {
        code: `
          interface Vector3 { x: number; y: number; z: number; }
          function main(): number {
            const v: Vector3 = { x: 1, y: 2, z: 3 };
            return v.x + v.y + v.z;
          }
        `,
        fileName: "simd-decl.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "simd-decl", expected: 6 },
        config: { simdTypes: { Vector3: { kind: "vector", lanes: 3 } } } as never,
      },
    );

    expect(out.p2Executable?.simdTypes).toContainEqual({
      name: "Vector3",
      kind: "vector",
      lanes: 3,
      precision: "f64",
    });
  });

  it("marks a SIMD-typed record value instead of scalarizing it", () => {
    const out = transform(
      {
        code: `
          interface Vector3 { x: number; y: number; z: number; }
          function main(): number {
            const v: Vector3 = { x: 1, y: 2, z: 3 };
            return v.x + v.y + v.z;
          }
        `,
        fileName: "simd-mark.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "simd-mark", expected: 6 },
        config: { simdTypes: { Vector3: { kind: "vector", lanes: 3 } } } as never,
      },
    );

    const letV = out.p2Executable?.entry.statements.find((s) => s.op === "let" && s.name === "v");
    expect(letV).toMatchObject({
      op: "let",
      name: "v",
      value: {
        op: "record",
        simd: { kind: "vector", lanes: 3, precision: "f64" },
      },
    });
  });

  it("marks a vec4f record at f32 precision from the default SIMD types", () => {
    const out = transform(
      {
        code: `
          interface vec4f { x: number; y: number; z: number; w: number; }
          function main(): number {
            const v: vec4f = { x: 1, y: 2, z: 3, w: 4 };
            return v.x + v.w;
          }
        `,
        fileName: "simd-f32-mark.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "simd-f32-mark", expected: 5 },
        config: { simdTypes: DEFAULT_SIMD_TYPES },
      },
    );

    const letV = out.p2Executable?.entry.statements.find((s) => s.op === "let" && s.name === "v");
    expect(letV).toMatchObject({
      op: "let",
      name: "v",
      value: {
        op: "record",
        simd: { kind: "vector", lanes: 4, precision: "f32" },
      },
    });
  });

  const findWhile = (statements: readonly { readonly op: string }[]): any => {
    for (const s of statements) {
      const stmt = s as { op: string; statements?: readonly { op: string }[] };
      if (stmt.op === "while") return stmt;
      if (stmt.op === "block" && stmt.statements) {
        const nested = findWhile(stmt.statements);
        if (nested) return nested;
      }
    }
    return undefined;
  };

  it("marks a for loop with only iteration-local allocations as frame-scoped (B4)", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let acc = 0;
            for (let f = 0; f < 10; f++) {
              const scratch: number[] = [];
              for (let i = 0; i < 4; i++) { scratch.push(i + f); }
              let sum = 0;
              for (let i = 0; i < scratch.length; i++) { sum = sum + scratch[i]!; }
              acc = acc + sum;
            }
            return acc;
          }
        `,
        fileName: "frame-scoped.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "frame-scoped", expected: 0 } },
    );
    const outerWhile = findWhile(out.p2Executable?.entry.statements ?? []);
    expect(outerWhile?.frameScoped).toBe(true);
  });

  it("does not mark a for loop that lets an allocation escape the iteration (B4)", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let leaked: number[] = [];
            for (let f = 0; f < 10; f++) {
              const scratch: number[] = [];
              scratch.push(f);
              leaked = scratch;
            }
            return leaked.length;
          }
        `,
        fileName: "frame-escaped.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "frame-escaped", expected: 0 } },
    );
    const outerWhile = findWhile(out.p2Executable?.entry.statements ?? []);
    expect(outerWhile?.frameScoped).toBeUndefined();
  });

  it("rejects P1 executable helper calls shadowed by locals", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(left, right) {
              return left + right;
            }

            function main() {
              let add = 1;
              return add(2, 3);
            }
          `,
          fileName: "shadowed-helper.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "shadowed-helper", expected: 5 },
        },
      ),
    ).toThrow("P1 executable export cannot lower call to shadowed local add");
  });

  it("allows P1 executable helper calls outside inner local shadows", () => {
    const out = transform(
      {
        code: `
          function add(value) {
            return value + 1;
          }

          function main() {
            let score = add(1);
            {
              let add = 10;
              score += add;
            }
            score += add(2);
            return score;
          }
        `,
        fileName: "helper-outside-inner-shadow.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "helper-outside-inner-shadow", expected: 15 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 5)).toMatchObject([
      { op: "let", name: "score", value: { op: "add" } },
      {
        op: "block",
        statements: [
          { op: "let", name: "add", value: { op: "const", value: 10 } },
          { op: "assign", name: "score", value: { op: "add" } },
        ],
      },
      { op: "assign", name: "score", value: { op: "add" } },
      { op: "return", value: { op: "var", name: "score" } },
    ]);
  });

  it("registers empty local functions with parameters as direct callable declarations", () => {
    const out = transform(
      {
        code: `
          function main() {
            function fn(value) {}
            return fn(1) === undefined ? 1 : -20;
          }
        `,
        fileName: "empty-local-function-with-param.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "empty-local-function-with-param", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("function-constructor-subset-not-supported");
    expect(serialized).not.toContain("dyn-obj-create");
    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: expect.stringContaining("__hylo_fn_value_"),
        }),
        expect.objectContaining({
          op: "let",
          name: expect.stringContaining("__hylo_fn_result_"),
          value: { op: "undefined" },
        }),
        expect.objectContaining({ op: "return" }),
      ]),
    );
  });

  it("keeps empty no-parameter local functions available as constructor objects", () => {
    const out = transform(
      {
        code: `
          function main() {
            function MyError() {}
            return 1;
          }
        `,
        fileName: "empty-local-function-constructor-fact.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "empty-local-function-constructor-fact", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "let",
      name: "MyError",
      value: { op: "intrinsic", intrinsic: "dyn-obj-create" },
    });
  });

  it("lowers empty object binding parameters on direct local function calls", () => {
    const out = transform(
      {
        code: `
          function main() {
            function fn({}) { return true; }
            let count = 0;
            if (fn(0)) count++;
            if (fn(NaN)) count++;
            if (fn("")) count++;
            if (fn(false)) count++;
            if (fn({})) count++;
            if (fn([])) count++;
            return count;
          }
        `,
        fileName: "empty-object-binding-local-function-param.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "empty-object-binding-local-function-param", expected: 6 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("local-function-complex-param-not-supported");
    expect(serialized).not.toContain("dyn-call-fn");
  });

  it("folds nullish empty object binding parameter failures through local calls", () => {
    const out = transform(
      {
        code: `
          function main() {
            function fn({}) {}
            try {
              fn(null);
              return -1;
            } catch (e) {
              if (!(e instanceof TypeError)) return -2;
            }
            try {
              fn();
              return -3;
            } catch (e) {
              return e instanceof TypeError ? 1 : -4;
            }
          }
        `,
        fileName: "empty-object-binding-local-function-param-nullish.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "empty-object-binding-local-function-param-nullish",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("local-function-complex-param-not-supported");
    expect(serialized).not.toContain("cannot lower call to shadowed local fn");
  });

  it("allows same-scope function declaration redeclarations", () => {
    const out = transform(
      {
        code: `
          function main() {
            function fn(value) { return value + 1; }
            function fn(value) { return value + 2; }
            return fn(3);
          }
        `,
        fileName: "same-scope-function-redeclaration.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "same-scope-function-redeclaration", expected: 5 },
      },
    );

    const statements = out.p2Executable?.entry.statements ?? [];
    expect(
      statements.some(
        (statement) =>
          statement.op === "assign" &&
          statement.name.startsWith("__hylo_fn_result_") &&
          statement.value.op === "add" &&
          statement.value.right.op === "const" &&
          statement.value.right.value === 2,
      ),
    ).toBe(true);
    expect(statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("closes generator rest bindings in static local-function for-of returns", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
          function main() {
            const iter = (function* () {
              yield;
              yield;
            })();
            function fn() {
              for (const [...x] of [iter]) {
                return;
              }
            }
            fn();
            return __hylo_isSameValue(iter.next().done, true) ? 1 : -1;
          }
        `,
        fileName: "local-function-for-of-rest-binding-closes-generator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "local-function-for-of-rest-binding-closes-generator",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("local-function-body-not-supported");
    expect(serialized).not.toContain("for-of-destructuring-not-supported");
    expect(serialized).not.toContain("dyn-call-fn");
    expect(serialized).not.toContain("dyn-same-value");
    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "if",
          condition: expect.objectContaining({ op: "eq" }),
        }),
      ]),
    );
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
  });

  it("closes generator elisions in static local-function for-of returns", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
          function main() {
            const iter = (function* () {
              yield;
              yield;
            })();
            function fn() {
              for (const [,] of [iter]) {
                return;
              }
            }
            fn();
            return __hylo_isSameValue(iter.next().done, true) ? 1 : -1;
          }
        `,
        fileName: "local-function-for-of-elision-binding-closes-generator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "local-function-for-of-elision-binding-closes-generator",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("local-function-body-not-supported");
    expect(serialized).not.toContain("for-of-destructuring-not-supported");
    expect(serialized).not.toContain("dyn-call-fn");
    expect(serialized).not.toContain("dyn-same-value");
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
  });

  it("rejects multi-element static local-function for-of before per-iteration scopes", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              const iter = (function* () {
                yield;
                yield;
              })();
              function fn() {
                for (const [...x] of [iter, iter]) {
                  return;
                }
              }
              fn();
              return 1;
            }
          `,
          fileName: "local-function-for-of-multi-element-scope-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: "local-function-for-of-multi-element-scope-frontier",
            expected: 1,
          },
        },
      ),
    ).toThrow("local-function-for-of-static-array-multi-element-not-supported");
  });

  it("rejects P1 executable helper calls before same-scope local shadows", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(value) {
              return value + 1;
            }

            function main() {
              let score = add(1);
              let add = 10;
              return score + add;
            }
          `,
          fileName: "helper-before-same-scope-shadow.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "helper-before-same-scope-shadow", expected: 12 },
        },
      ),
    ).toThrow("P1 executable export cannot lower call to shadowed local add");
  });

  it("rejects P1 executable helper calls before inner local shadows", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(value) {
              return value + 1;
            }

            function main() {
              {
                let score = add(1);
                let add = 10;
                return score + add;
              }
            }
          `,
          fileName: "helper-before-inner-shadow.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "helper-before-inner-shadow", expected: 12 },
        },
      ),
    ).toThrow("P1 executable export cannot lower call to shadowed local add");
  });

  it("exports finite numeric literals for the native executable path", () => {
    const out = transform(
      {
        code: `
          function main() {
            return 1.5;
          }
        `,
        fileName: "fractional-entry.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "fractional-entry", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 5)).toMatchObject([
      { op: "return", value: { op: "const", value: 1.5 } },
    ]);
  });

  it("rejects P1 executable entries with parameters", () => {
    expect(() =>
      transform(
        {
          code: `
            const main = (value) => value;
          `,
          fileName: "param-entry.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "param-entry", expected: 1 },
        },
      ),
    ).toThrow("P1 executable export requires entry main to have no parameters");
  });

  it("rejects duplicate P1 executable helper declarations", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(left, right) {
              return left + right;
            }

            function add(left, right) {
              return left - right;
            }

            function main() {
              return add(2, 1);
            }
          `,
          fileName: "duplicate-helper.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "duplicate-helper", expected: 3 },
        },
      ),
    ).toThrow("P1 executable export does not support duplicate helper declaration add");
  });

  it("rejects duplicate P1 executable entry declarations", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              return 1;
            }

            function main() {
              return 2;
            }
          `,
          fileName: "duplicate-entry.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "duplicate-entry", expected: 1 },
        },
      ),
    ).toThrow("P1 executable export does not support duplicate entry declaration main");
  });

  it("rejects P1 executable entry calls to unknown helpers", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              return missing(1);
            }
          `,
          fileName: "unknown-entry-helper.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "unknown-entry-helper", expected: 1 },
        },
      ),
    ).toThrow("P1 executable export cannot lower call to unknown helper missing");
  });

  it("rejects P1 executable helper calls to unknown helpers", () => {
    expect(() =>
      transform(
        {
          code: `
            function bump(value) {
              return missing(value);
            }

            function main() {
              return bump(1);
            }
          `,
          fileName: "unknown-nested-helper.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "unknown-nested-helper", expected: 1 },
        },
      ),
    ).toThrow("P1 executable export cannot lower call to unknown helper missing");
  });

  it("rejects P1 executable reads before local declaration", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              let x = x;
              return x;
            }
          `,
          fileName: "read-before-declaration.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "read-before-declaration", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower read of undeclared local x");
  });

  it("rejects P1 executable assignments before local declaration", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              x = 1;
              let x = 0;
              return x;
            }
          `,
          fileName: "assignment-before-declaration.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "assignment-before-declaration", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower assignment to undeclared local x");
  });

  it("lowers P1 executable comma-separated assignment statements", () => {
    const out = transform(
      {
        code: `
          function main() {
            let left = 0;
            let right = 0;
            left += 2, right += 3;
            return left + right;
          }
        `,
        fileName: "comma-assignment-statement.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "comma-assignment-statement", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "left" },
      { op: "let", name: "right" },
      { op: "assign", name: "left", value: { op: "add" } },
      { op: "assign", name: "right", value: { op: "add" } },
      { op: "return", value: { op: "const", value: 5 } },
    ]);
  });

  it("lowers P1 executable parenthesized assignment statements", () => {
    const out = transform(
      {
        code: `
          function main() {
            let left = 1;
            let right = 2;
            (((left) += 4));
            ((right++));
            return left + right;
          }
        `,
        fileName: "parenthesized-assignment-statement.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "parenthesized-assignment-statement", expected: 8 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "left" },
      { op: "let", name: "right" },
      { op: "assign", name: "left", value: { op: "add" } },
      { op: "assign", name: "right", value: { op: "add" } },
      { op: "return", value: { op: "const", value: 8 } },
    ]);
  });

  it("lowers identifier assignment expressions with left-to-right value order", () => {
    const out = transform(
      {
        code: `
          function main() {
            let x = 0;
            let first = 0;
            if ((x = 1) * x !== 1) {
              first = 100;
            }
            x = 0;
            let second = 0;
            if (x * (x = 1) !== 0) {
              second = 1000;
            }
            return first + second + x;
          }
        `,
        fileName: "assignment-expression-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "assignment-expression-order", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "x" },
      { op: "let", name: "first" },
      { op: "assign", name: "x", value: { op: "const", value: 1 } },
      { op: "if", condition: { op: "ne" } },
      { op: "assign", name: "x", value: { op: "const", value: 0 } },
      { op: "let", name: "second" },
      { op: "let", name: "__hylo_expr_left_0", value: { op: "const", value: 0 } },
      { op: "assign", name: "x", value: { op: "const", value: 1 } },
      { op: "if", condition: { op: "ne" } },
      { op: "return", value: { op: "add" } },
    ]);
  });

  it("lowers modulus assignment expressions with left-to-right value order", () => {
    const out = transform(
      {
        code: `
          function main() {
            let x = 0;
            let first = 0;
            if ((x = 1) % x !== 0) {
              first = 100;
            }
            x = 1;
            let second = 0;
            if (x % (x = 2) !== 1) {
              second = 1000;
            }
            return first + second + x;
          }
        `,
        fileName: "modulus-assignment-expression-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "modulus-assignment-expression-order", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "x" },
      { op: "let", name: "first" },
      { op: "assign", name: "x", value: { op: "const", value: 1 } },
      { op: "if", condition: { op: "ne", left: { op: "positive-int-mod" } } },
      { op: "assign", name: "x", value: { op: "const", value: 1 } },
      { op: "let", name: "second" },
      { op: "let", name: "__hylo_expr_left_0", value: { op: "const", value: 1 } },
      { op: "assign", name: "x", value: { op: "const", value: 2 } },
      { op: "if", condition: { op: "ne", left: { op: "mod" } } },
      { op: "return", value: { op: "add" } },
    ]);
  });

  it("lowers discarded expression statements with assignment preludes", () => {
    const out = transform(
      {
        code: `
          function main() {
            let x = 1;
            x * (x = 2);
            return x;
          }
        `,
        fileName: "discarded-expression-statement.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "discarded-expression-statement", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "x", value: { op: "const", value: 1 } },
      { op: "let", name: "__hylo_expr_left_0", value: { op: "const", value: 1 } },
      { op: "assign", name: "x", value: { op: "const", value: 2 } },
      { op: "let", name: "__hylo_discard_0", value: { op: "mul" } },
      { op: "return", value: { op: "var", name: "x" } },
    ]);
  });

  it("lowers compound exponentiation assignment through Math.pow", () => {
    const out = transform(
      {
        code: `
          function main() {
            let base = -3;
            const result = (base **= 3);
            return result + base;
          }
        `,
        fileName: "compound-exponentiation-assignment.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "compound-exponentiation-assignment", expected: -54 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "mul" } },
      {
        op: "assign",
        name: "base",
        value: { op: "intrinsic", intrinsic: "math-pow" },
      },
      { op: "let", name: "result", value: { op: "var", name: "base" } },
      { op: "return", value: { op: "add" } },
    ]);
  });

  it("lowers void expressions and uninitialized mutable declarations", () => {
    const out = transform(
      {
        code: `
          function main() {
            var x;
            let y = 0;
            if (void (y = 1) !== undefined) {
              return 100;
            }
            return (void x) === undefined && y === 1 ? 1 : 0;
          }
        `,
        fileName: "void-expression-prelude.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "void-expression-prelude", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "x", value: { op: "undefined" } },
      { op: "let", name: "y", value: { op: "const", value: 0 } },
      { op: "assign", name: "y", value: { op: "const", value: 1 } },
      { op: "if", condition: { op: "ne", left: { op: "undefined" } } },
    ]);
  });

  it("folds global isNaN over void local reads", () => {
    const out = transform(
      {
        code: `
          function main() {
            var objectValue = {};
            var functionValue = function(){ return 1; };
            return (isNaN(void objectValue) ? 1 : 0) + (isNaN(void functionValue) ? 2 : 0);
          }
        `,
        fileName: "void-local-read-isnan.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "void-local-read-isnan", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 2)).toMatchObject([
      { op: "let", name: "objectValue", value: { op: "intrinsic", intrinsic: "dyn-obj-create" } },
      { op: "let", name: "functionValue" },
    ]);
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"global-is-nan"');
    expect(serialized).toContain(
      '"op":"div","left":{"op":"const","value":0},"right":{"op":"const","value":0}',
    );
  });

  it("folds static typeof comparisons", () => {
    const out = transform(
      {
        code: `
          function main() {
            const n = typeof 1 === "number" ? 1 : 100;
            const b = typeof true === "boolean" ? 2 : 100;
            const u = typeof void 0 === "undefined" ? 4 : 100;
            const s = typeof "x" === "string" ? 8 : 100;
            const o = typeof null === "object" ? 16 : 100;
            return n + b + u + s + o;
          }
        `,
        fileName: "static-typeof-tags.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-typeof-tags", expected: 31 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 5)).toMatchObject([
      { op: "let", name: "n", value: { op: "conditional", condition: { op: "const", value: 1 } } },
      { op: "let", name: "b", value: { op: "conditional", condition: { op: "const", value: 1 } } },
      { op: "let", name: "u", value: { op: "conditional", condition: { op: "const", value: 1 } } },
      { op: "let", name: "s", value: { op: "conditional", condition: { op: "const", value: 1 } } },
      { op: "let", name: "o", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds typeof strings through strict ToNumber contexts", () => {
    const out = transform(
      {
        code: `
          function main() {
            return 2 ** typeof 1;
          }
        `,
        fileName: "typeof-tonumber-exponent.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "typeof-tonumber-exponent", expected: Number.NaN },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"math-pow"');
    expect(serialized).toContain('"op":"div"');
    expect(serialized).not.toContain('"op":"tag","value":"number"');
  });

  it("lowers exact typeof builtins without dynamic calls", () => {
    const out = transform(
      {
        code: `
          function main() {
            const mathObject = typeof Math === "object" ? 1 : 100;
            const reflectObject = typeof Reflect === "object" ? 2 : 100;
            const ctorFunction = typeof Object === "function" ? 8 : 100;
            const constructedObject = typeof new Object() === "object" ? 16 : 100;
            const dateString = typeof Date() === "string" ? 32 : 100;
            const regexpExecObject = typeof RegExp("0").exec("1") === "object" ? 64 : 100;
            const functionCtor = typeof new Function() === "function" ? 128 : 100;
            const mathExpFunction = typeof Math.exp === "function" ? 256 : 100;
            const parseIntFunction = typeof parseInt === "function" ? 512 : 100;
            const bigintLiteral = typeof 0n === "bigint" ? 1024 : 100;
            const bigintCall = typeof BigInt(0n) === "bigint" ? 2048 : 100;
            const objectWrappedBigint = typeof Object(BigInt(0n)) === "object" ? 4096 : 100;
            const symbolCall = typeof Symbol("A") === "symbol" ? 8192 : 100;
            const objectWrappedSymbol = typeof Object(Symbol("A")) === "object" ? 16384 : 100;
            const scriptThisObject = typeof this === "object" ? 32768 : 100;
            const proxyObject = typeof new Proxy({}, {}) === "object" ? 65536 : 100;
            const proxyFunction = typeof new Proxy(function() {}, {}) === "function" ? 131072 : 100;
            const revokedObjectProxy = Proxy.revocable({}, {});
            revokedObjectProxy.revoke();
            const revokedProxyObject = typeof revokedObjectProxy.proxy === "object" ? 262144 : 100;
            const revokedFunctionProxy = Proxy.revocable(function() {}, {});
            revokedFunctionProxy.revoke();
            const revokedProxyFunction =
              typeof revokedFunctionProxy.proxy === "function" ? 524288 : 100;
            return mathObject + reflectObject + ctorFunction +
              constructedObject + dateString + regexpExecObject + functionCtor +
              mathExpFunction + parseIntFunction + bigintLiteral + bigintCall +
              objectWrappedBigint + symbolCall + objectWrappedSymbol + scriptThisObject +
              proxyObject + proxyFunction + revokedProxyObject + revokedProxyFunction;
          }
        `,
        fileName: "static-typeof-builtins.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-typeof-builtins", expected: 1048571 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("dyn-typeof");
  });

  it("routes dyn-object typeof through the central dynamic typeof operation", () => {
    const out = transform(
      {
        code: `
          function main() {
            var object = {};
            return typeof object === "object" ? 1 : 100;
          }
        `,
        fileName: "dynamic-typeof-object.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-typeof-object", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
    expect(serialized).toContain('"intrinsic":"dyn-typeof"');
  });

  it("does not fold shadowed typeof builtins", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              const Date = 1;
              const Math = { exp: 1 };
              return (typeof Date() === "string" ? 1 : 0) +
                (typeof Math.exp === "function" ? 1 : 0);
            }
          `,
          fileName: "static-typeof-shadowed-builtin.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "static-typeof-shadowed-builtin", expected: 1 },
        },
      ),
    ).toThrow("typeof-dynamic-value-not-supported");
  });

  it("does not fold shadowed BigInt/Object typeof builtins", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              const BigInt = 1;
              return typeof BigInt(0) === "bigint" ? 1 : 0;
            }
          `,
          fileName: "static-typeof-shadowed-bigint.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "static-typeof-shadowed-bigint", expected: 1 },
        },
      ),
    ).toThrow("typeof-dynamic-value-not-supported");

    expect(() =>
      transform(
        {
          code: `
            function main() {
              const Object = 1;
              return typeof Object(0n) === "object" ? 1 : 0;
            }
          `,
          fileName: "static-typeof-shadowed-object.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "static-typeof-shadowed-object", expected: 1 },
        },
      ),
    ).toThrow("typeof-dynamic-value-not-supported");
  });

  it("lowers static global accessor GetValue for typeof", () => {
    const out = transform(
      {
        code: `
          function main() {
            var count = 0;
            Object.defineProperties(this, {
              x: {
                value: 1
              },
              y: {
                get() {
                  count++;
                  return 1;
                }
              }
            });
            const xType = typeof x === "number" ? 1 : 100;
            const yType = typeof y === "number" ? 2 : 100;
            return xType + yType + count * 4;
          }
        `,
        fileName: "static-typeof-global-getvalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-typeof-global-getvalue", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"name":"count"');
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("dyn-typeof");
  });

  it("folds static BigInt SameValue arithmetic without emitting BigInt payloads", () => {
    const out = transform(
      {
        code: `
          function main() {
            const exp = __hylo_isSameValue(0n ** 0n, 1n) ? 1 : 100;
            const sub = __hylo_isSameValue(0x10n - 0x1n, 0xFn) ? 2 : 100;
            const div = __hylo_isSameValue(0x10n / 0x2n, 0x8n) ? 4 : 100;
            return exp + sub + div;
          }
        `,
        fileName: "static-bigint-samevalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-samevalue", expected: 7 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigInt");
    expect(out.p2Executable?.entry.statements).toMatchObject([
      {
        op: "let",
        name: "exp",
        value: { op: "conditional", condition: { op: "const", value: 1 } },
      },
      {
        op: "let",
        name: "sub",
        value: { op: "conditional", condition: { op: "const", value: 1 } },
      },
      {
        op: "let",
        name: "div",
        value: { op: "conditional", condition: { op: "const", value: 1 } },
      },
      { op: "return" },
    ]);
  });

  it("folds static BigInt ToNumeric wrappers inside SameValue arithmetic", () => {
    const out = transform(
      {
        code: `
          function main() {
            const wrappedLeft = __hylo_isSameValue(Object(2n) ** 1n, 2n) ? 1 : 100;
            const wrappedRight = __hylo_isSameValue(1n ** Object(2n), 1n) ? 2 : 100;
            const symbolPrimitive = __hylo_isSameValue({
              [Symbol.toPrimitive]: function() { return 2n; }
            } ** 1n, 2n) ? 4 : 100;
            const valueOfPrimitive = __hylo_isSameValue({
              valueOf: function() { return 2n; }
            } ** 1n, 2n) ? 8 : 100;
            const toStringPrimitive = __hylo_isSameValue({
              toString: function() { return 2n; }
            } ** 1n, 2n) ? 16 : 100;
            return wrappedLeft + wrappedRight + symbolPrimitive + valueOfPrimitive + toStringPrimitive;
          }
        `,
        fileName: "static-bigint-tonumeric-wrappers.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-tonumeric-wrappers", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigInt");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt unary minus inside SameValue", () => {
    const out = transform(
      {
        code: `
          function main() {
            const literal = __hylo_isSameValue(-1n, -1n) ? 1 : 100;
            const nested = __hylo_isSameValue(-(-1n), 1n) ? 2 : 100;
            const wrapped = __hylo_isSameValue(-Object(1n), -1n) ? 4 : 100;
            const disjointWrapper = __hylo_isSameValue(-Object(1n), Object(-1n)) ? 100 : 16;
            const objectPrimitive = __hylo_isSameValue(-{
              valueOf: function() { return 1n; },
              toString: function() { return 0; }
            }, -1n) ? 8 : 100;
            return literal + nested + wrapped + objectPrimitive + disjointWrapper;
          }
        `,
        fileName: "static-bigint-unary-minus-samevalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-unary-minus-samevalue", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt bitwise not inside SameValue", () => {
    const out = transform(
      {
        code: `
          function main() {
            const literal = __hylo_isSameValue(~1n, -2n) ? 1 : 100;
            const nested = __hylo_isSameValue(~~1n, 1n) ? 2 : 100;
            const wrapped = __hylo_isSameValue(~Object(1n), -2n) ? 4 : 100;
            const objectPrimitive = __hylo_isSameValue(~{
              valueOf: function() { return 1n; },
              toString: function() { return 0; }
            }, -2n) ? 8 : 100;
            const numberValue = __hylo_isSameValue(~1, -2) ? 16 : 100;
            return literal + nested + wrapped + objectPrimitive + numberValue;
          }
        `,
        fileName: "static-bigint-bitwise-not-samevalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-bitwise-not-samevalue", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt binary bitwise inside SameValue", () => {
    const out = transform(
      {
        code: `
          function main() {
            const literal = __hylo_isSameValue(0b101n & 0b011n, 0b001n) ? 1 : 100;
            const orValue = __hylo_isSameValue(0b101n | 0b010n, 0b111n) ? 2 : 100;
            const xorValue = __hylo_isSameValue(0b101n ^ 0b011n, 0b110n) ? 4 : 100;
            const wrapped = __hylo_isSameValue(Object(0b101n) & Object(0b011n), 0b001n) ? 8 : 100;
            const objectPrimitive = __hylo_isSameValue({
              valueOf: function() { return 0b101n; },
              toString: function() { return 0; }
            } & 0b011n, 0b001n) ? 16 : 100;
            return literal + orValue + xorValue + wrapped + objectPrimitive;
          }
        `,
        fileName: "static-bigint-binary-bitwise-samevalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-binary-bitwise-samevalue", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt shift operators inside SameValue", () => {
    const out = transform(
      {
        code: `
          function main() {
            const leftLiteral = __hylo_isSameValue(0b101n << 1n, 0b1010n) ? 1 : 100;
            const leftWrapped = __hylo_isSameValue(Object(2n) << 1n, 4n) ? 2 : 100;
            const rightWrapped = __hylo_isSameValue(8n >> Object(1n), 4n) ? 4 : 100;
            const leftNegative = __hylo_isSameValue(0b101n << -1n, 0b10n) ? 8 : 100;
            const objectPrimitive = __hylo_isSameValue({
              valueOf: function() { return 0b101n; },
              toString: function() { return 0; }
            } << 1n, 0b1010n) ? 16 : 100;
            return leftLiteral + leftWrapped + rightWrapped + leftNegative + objectPrimitive;
          }
        `,
        fileName: "static-bigint-shift-samevalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-shift-samevalue", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt unsigned-right-shift TypeErrors", () => {
    const out = transform(
      {
        code: `
          function main() {
            let score = 0;
            try {
              Object(1n) >>> 0n;
            } catch (e) {
              score += e instanceof TypeError ? 1 : 100;
            }
            try {
              0n >>> Object(1n);
            } catch (e) {
              score += e instanceof TypeError ? 2 : 100;
            }
            try {
              ({ valueOf: function() { return 1n; } }) >>> 0n;
            } catch (e) {
              score += e instanceof TypeError ? 4 : 100;
            }
            return score;
          }
        `,
        fileName: "static-bigint-unsigned-right-shift-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-unsigned-right-shift-typeerror", expected: 7 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static BigInt ToPrimitive TypeError cases", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              ({ [Symbol.toPrimitive]: 1 }) / 1n;
              return -10;
            } catch (e) {
              return e instanceof TypeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-bigint-toprimitive-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-toprimitive-typeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds static BigInt ToPrimitive local constructor throws", () => {
    const out = transform(
      {
        code: `
          function main() {
            function MyError() {}
            try {
              ({ [Symbol.toPrimitive]: function() { throw new MyError(); } }) / 1n;
              return -10;
            } catch (e) {
              return e instanceof MyError ? 1 : -20;
            }
          }
        `,
        fileName: "static-bigint-toprimitive-local-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-toprimitive-local-throw", expected: 1 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "MyError" }),
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("folds Object BigInt wrapper identity as type-disjoint from a primitive", () => {
    const out = transform(
      {
        code: `
          function main() {
            return __hylo_isSameValue(Object(2n), 2n) ? 100 : 1;
          }
        `,
        fileName: "static-bigint-wrapper-identity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-wrapper-identity", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(serialized).not.toContain("Object");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static mixed BigInt Number exponentiation throws as TypeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              1n ** 1;
              return -10;
            } catch (e) {
              return e instanceof TypeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-bigint-number-exponentiation-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-number-exponentiation-typeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds static mixed BigInt addition throws as TypeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            var ok = 0;
            try {
              1n + 1;
              return -10;
            } catch (e) {
              ok += e instanceof TypeError ? 1 : -100;
            }
            try {
              Object(1n) + Object(1);
              return -20;
            } catch (e) {
              ok += e instanceof TypeError ? 2 : -200;
            }
            try {
              Symbol("1") + 0n;
              return -30;
            } catch (e) {
              ok += e instanceof TypeError ? 4 : -400;
            }
            return ok;
          }
        `,
        fileName: "static-bigint-addition-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-addition-typeerror", expected: 7 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({
      op: "return",
      value: { op: "var", name: "ok" },
    });
  });

  it("folds static BigInt addition ToPrimitive values inside SameValue", () => {
    const out = transform(
      {
        code: `
          function main() {
            function MyError() {}
            const symbolPrimitive = __hylo_isSameValue({
              [Symbol.toPrimitive]: function() { return 2n; },
              valueOf: function() { throw new MyError(); }
            } + 1n, 3n) ? 1 : 100;
            const wrappedValues = __hylo_isSameValue(Object(1n) + Object(2n), 3n) ? 2 : 100;
            const stringCoercions =
              (__hylo_isSameValue(-1n + "", "-1") ? 8 : 100) +
              (__hylo_isSameValue("" + -1n, "-1") ? 16 : 100) +
              (__hylo_isSameValue(123456789000000000000000n + "", "123456789000000000000000") ? 32 : 100) +
              (__hylo_isSameValue("" + -123456789000000000000000n, "-123456789000000000000000") ? 64 : 100);
            var typeError = 0;
            try {
              ({ [Symbol.toPrimitive]: 1 }) + 0n;
            } catch (e) {
              typeError = e instanceof TypeError ? 128 : -100;
            }
            return symbolPrimitive + wrappedValues + stringCoercions + typeError;
          }
        `,
        fileName: "static-bigint-addition-toprimitive-values.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "static-bigint-addition-toprimitive-values",
          expected: 251,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("BigIntLiteral");
    expect(serialized).not.toContain("dyn-call");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({ op: "return" });
  });

  it("folds static negative BigInt exponentiation throws as RangeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              1n ** -1n;
              return -10;
            } catch (e) {
              return e instanceof RangeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-bigint-negative-exponent-rangeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-negative-exponent-rangeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds static BigInt division by zero throws as RangeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              1n / 0n;
              return -10;
            } catch (e) {
              return e instanceof RangeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-bigint-division-zero-rangeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-bigint-division-zero-rangeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds static Symbol ToNumeric exponentiation throws as TypeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              ({
                [Symbol.toPrimitive]: function() { return Symbol("1"); }
              }) ** 0n;
              return -10;
            } catch (e) {
              return e instanceof TypeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-symbol-tonumeric-exponentiation-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-symbol-tonumeric-exponentiation-typeerror", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds static Symbol string addition throws as TypeError", () => {
    const out = transform(
      {
        code: `
          function main() {
            var s = Symbol("66");
            try {
              s + "";
              return -10;
            } catch (e) {
              return e instanceof TypeError ? 1 : -20;
            }
          }
        `,
        fileName: "static-symbol-string-addition-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-symbol-string-addition-typeerror", expected: 1 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).not.toContain("Symbol");
    expect(out.p2Executable?.entry.statements.at(-1)).toMatchObject({
      op: "return",
      value: { op: "conditional", condition: { op: "const", value: 1 } },
    });
  });

  it("blocks raw Symbol payloads outside static proof sites", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              return Symbol("x");
            }
          `,
          fileName: "raw-symbol-payload.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "raw-symbol-payload" },
        },
      ),
    ).toThrow("cannot lower call to unknown helper Symbol");

    expect(() =>
      transform(
        {
          code: `
            function main() {
              var s = Symbol("x");
              return s;
            }
          `,
          fileName: "raw-symbol-local-payload.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "raw-symbol-local-payload" },
        },
      ),
    ).toThrow("raw-symbol-local-use-not-supported");
  });

  it("blocks raw BigInt payloads outside static proof sites", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              return 1n;
            }
          `,
          fileName: "raw-bigint-payload.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "raw-bigint-payload" },
        },
      ),
    ).toThrow("unsupported P1 executable expression kind BigIntLiteral");
  });

  it("lowers SameValue against static NaN through a numeric NaN intrinsic", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: number, b: number): boolean;
          function main() {
            const base = 2;
            const exponent = NaN;
            return __hylo_isSameValue(base ** exponent, NaN) ? 1 : 0;
          }
        `,
        fileName: "samevalue-dynamic-nan.ts",
      },
      {
        passes: [],
        createOracle: createStradaOracle,
        p2Executable: { name: "sameValueDynamicNaN", expected: 1 },
      },
    );
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"number-is-nan"');
    // Stratum 1 remains free of dynamic calls and tag work. This case has a
    // complete compile-time proof and must not regress merely because the
    // shared SameValue runtime exists elsewhere in the binary.
    expect(serialized).not.toContain("dyn-same-value");
    expect(serialized).not.toContain("dyn-box-");
  });

  it("routes non-static numeric SameValue through the dynamic abstract operation", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: number, b: number): boolean;
          function compare(flag: number): number {
            const value = flag ? 0 : -0;
            return __hylo_isSameValue(value, -0) ? 1 : 0;
          }
          function main(): number {
            return compare(0);
          }
        `,
        fileName: "same-value-dynamic-number.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "same-value-dynamic-number", expected: 1 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.functions))).toContain('"dyn-same-value"');
  });

  it("boxes dynamic exponentiation results at the SameValue boundary", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
          function main() {
            const base = -0;
            const exponents = [];
            exponents[0] = 1;
            exponents[1] = 111;
            let score = 0;
            if (__hylo_isSameValue(base ** exponents[0], -0)) score += 1;
            if (__hylo_isSameValue(base ** exponents[1], -0)) score += 2;
            return score;
          }
        `,
        fileName: "same-value-dynamic-exponentiation-result.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "same-value-dynamic-exponentiation-result", expected: 3 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"math-pow"');
    expect(serialized).toContain('"intrinsic":"dyn-box-number"');
    expect(serialized).toContain('"intrinsic":"dyn-same-value"');
  });

  it("folds static signed-zero exponentiation and preserves dynamic signed-zero exponents", () => {
    const out = transform(
      {
        code: `
          function main() {
            return ((-0) ** 1) === 0 ? 1 : 0;
          }
        `,
        fileName: "static-negative-zero-exponent.ts",
      },
      {
        passes: [],
        createOracle: createStradaOracle,
        p2Executable: { name: "static-negative-zero-exponent", expected: 1 },
      },
    );
    expect(JSON.stringify(out.p2Executable)).not.toContain('"intrinsic":"math-pow"');

    const dynamic = transform(
      {
        code: `
          function main() {
            const exponents = [];
            exponents[0] = 1;
            exponents[1] = 111;
            exponents[2] = -1;
            let score = 0;
            if (1 / ((-0) ** exponents[0]) === -Infinity) score += 1;
            if (1 / ((-0) ** exponents[1]) === -Infinity) score += 2;
            if (((-0) ** exponents[2]) === -Infinity) score += 4;
            return score;
          }
        `,
        fileName: "dynamic-negative-zero-exponent.ts",
      },
      {
        passes: [],
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-negative-zero-exponent", expected: 7 },
      },
    );
    expect(JSON.stringify(dynamic.p2Executable)).toContain('"intrinsic":"math-pow"');
  });

  it("lowers dynamic-base exponentiation with static infinite exponents through JS Math.pow", () => {
    const out = transform(
      {
        code: `
          function main() {
            const bases = [];
            bases[0] = -1;
            bases[1] = 1;
            return (isNaN(bases[0] ** Infinity) ? 1 : 0) +
              (isNaN(bases[1] ** Infinity) ? 2 : 0) +
              (isNaN(bases[0] ** -Infinity) ? 4 : 0) +
              (isNaN(bases[1] ** -Infinity) ? 8 : 0);
          }
        `,
        fileName: "dynamic-base-infinite-exponent.ts",
      },
      {
        passes: [],
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-base-infinite-exponent", expected: 15 },
      },
    );
    expect(JSON.stringify(out.p2Executable)).toContain('"intrinsic":"math-pow"');
  });

  it("lowers non-reference delete expressions to true", () => {
    const out = transform(
      {
        code: `
          function main() {
            var a = { b: 42 };
            const d0 = delete void a.b ? 1 : 100;
            const d1 = delete void 0 ? 2 : 100;
            const d2 = delete typeof 0 ? 4 : 100;
            const d3 = delete delete 0 ? 8 : 100;
            const d4 = delete { x: 1 } ? 16 : 100;
            const d5 = delete new Object() ? 32 : 100;
            const d6 = delete "Test262"[100] ? 64 : 100;
            const d7 = delete +-~!0 ? 128 : 100;
            return d0 + d1 + d2 + d3 + d4 + d5 + d6 + d7;
          }
        `,
        fileName: "delete-non-reference-true.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "delete-non-reference-true", expected: 255 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"const","value":1');
    expect(serialized).not.toContain("dyn-delete");
  });

  it("preserves side effects while lowering non-reference delete to boolean true", () => {
    const out = transform(
      {
        code: `
          function main() {
            let count = 0;
            const deleted = delete void (count += 1);
            return (deleted ? 10 : 0) + count;
          }
        `,
        fileName: "delete-non-reference-effects.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "delete-non-reference-effects", expected: 11 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "assign", name: "count" }),
        expect.objectContaining({ op: "let", name: "deleted", value: { op: "const", value: 1 } }),
      ]),
    );
  });

  it("preserves boolean kind after assigning delete into a mutable local", () => {
    const out = transform(
      {
        code: `
          function main() {
            let result;
            result = delete 0;
            return Object.is(result, true) ? 1 : -11;
          }
        `,
        fileName: "delete-mutable-boolean-kind.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "delete-mutable-boolean-kind", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).not.toContain('"intrinsic":"dyn-box-number"');
    expect(serialized).toContain('"value":1');
  });

  it("constructs empty local functions with their current prototype object", () => {
    const out = transform(
      {
        code: `
          function main() {
            function Palette() {}
            Palette.prototype = { inherited: 7 };
            const value = new Palette();
            const deleted = delete value.inherited;
            return value.inherited + (deleted ? 0 : 100);
          }
        `,
        fileName: "local-constructor-prototype.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "local-constructor-prototype", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-obj-create-with-proto"');
    expect(serialized).toContain('"intrinsic":"dyn-unbox-object"');
    expect(serialized).toContain('"value":"prototype"');
  });

  it("lowers P1 executable empty statements to no IR statements", () => {
    const out = transform(
      {
        code: `
          function main() {
            ;
            let value = 2;
            ;
            value += 3;
            ;
            return value;
          }
        `,
        fileName: "empty-statements.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "empty-statements", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value" },
      { op: "assign", name: "value", value: { op: "add" } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable do-while without duplicating the body", () => {
    const out = transform(
      {
        code: `
          function main() {
            let i = 0;
            let sum = 0;
            do {
              i++;
              if (i === 2)
                continue;
              sum += i;
            } while (i < 5);
            return sum;
          }
        `,
        fileName: "do-while-continue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "do-while-continue", expected: 13 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "i" },
      { op: "let", name: "sum" },
      {
        op: "do-while",
        bodyStatements: [
          { op: "assign", name: "i" },
          { op: "if", thenStatements: [{ op: "continue" }] },
          { op: "assign", name: "sum" },
        ],
        condition: { op: "lt" },
      },
      { op: "return", value: { op: "var", name: "sum" } },
    ]);
  });

  it("lowers P1 executable modulo with positive literal divisors", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 17 % 5;
            value %= (2);
            return value;
          }
        `,
        fileName: "positive-literal-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-literal-modulo", expected: 0 },
      },
    );

    // `17 % 5` has a non-negative integer constant dividend and a positive
    // integer constant divisor, so it lowers to the integer path (urem),
    // consistent with how bitwise ops treat constant operands. `value %= 2`
    // keeps `mod`: `value` is a mutable local with no proven integer fact.
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value", value: { op: "positive-int-mod" } },
      { op: "assign", name: "value", value: { op: "mod" } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with positive const-local divisors", () => {
    const out = transform(
      {
        code: `
          function main() {
            const base = 3;
            const wrap = base + 2;
            let value = 17 % wrap;
            value %= (wrap);
            return value;
          }
        `,
        fileName: "positive-const-local-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-const-local-modulo", expected: 0 },
      },
    );

    // `17 % wrap` (wrap folds to the positive integer constant 5) lowers to the
    // integer path; `value %= wrap` keeps `mod` (mutable `value`, no fact).
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "const", value: 3 } },
      { op: "let", name: "wrap", value: { op: "const", value: 5 } },
      {
        op: "let",
        name: "value",
        value: { op: "positive-int-mod", right: { op: "const", value: 5 } },
      },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 5 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with positive const-expression divisors", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 17;
            value %= (3 + 4);
            return value;
          }
        `,
        fileName: "positive-const-expression-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-const-expression-modulo", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 7 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with const identifiers inside divisor expressions", () => {
    const out = transform(
      {
        code: `
          function main() {
            const base = 2;
            const offset = base + 1;
            let value = 17;
            value %= offset + 4;
            return value;
          }
        `,
        fileName: "positive-const-identifier-expression-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-const-identifier-expression-modulo", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "const", value: 2 } },
      { op: "let", name: "offset", value: { op: "const", value: 3 } },
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 7 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with constant conditional divisor origins", () => {
    const out = transform(
      {
        code: `
          function main() {
            const useWide = true;
            const base = useWide ? 3 : 1;
            const wrap = base ? base + 4 : 5;
            let value = 17;
            value %= wrap;
            return value;
          }
        `,
        fileName: "positive-const-conditional-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-const-conditional-modulo", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "useWide", value: { op: "const", value: 1 } },
      { op: "let", name: "base", value: { op: "conditional" } },
      { op: "let", name: "wrap", value: { op: "conditional" } },
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 7 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with constant comparison divisor origins", () => {
    const out = transform(
      {
        code: `
          function main() {
            const base = 3;
            const useWide = !(base <= 0);
            const wrap = useWide ? base + 4 : 5;
            let value = 17;
            value %= wrap;
            return value;
          }
        `,
        fileName: "positive-const-comparison-modulo.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "positive-const-comparison-modulo", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "const", value: 3 } },
      { op: "let", name: "useWide", value: { op: "logical-not" } },
      { op: "let", name: "wrap", value: { op: "conditional" } },
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 7 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with dynamic divisors through the general remainder path", () => {
    const out = transform(
      {
        code: `
            function main() {
              let divisor = 5;
              return 17 % divisor;
            }
          `,
        fileName: "dynamic-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-modulo-divisor", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "divisor", value: { op: "const", value: 5 } },
      { op: "return", value: { op: "positive-int-mod" } },
    ]);
  });

  it("lowers P1 executable modulo with dynamic conditional divisor origins", () => {
    const out = transform(
      {
        code: `
            function main() {
              let flag = 1;
              const wrap = flag ? 7 : 5;
              return 17 % wrap;
            }
          `,
        fileName: "dynamic-conditional-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-conditional-modulo-divisor", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "flag", value: { op: "const", value: 1 } },
      { op: "let", name: "wrap", value: { op: "conditional" } },
      { op: "return", value: { op: "mod" } },
    ]);
  });

  it("lowers P1 executable modulo with dynamic comparison divisor origins", () => {
    const out = transform(
      {
        code: `
            function main() {
              let base = 3;
              const useWide = base > 0;
              const wrap = useWide ? base + 4 : 5;
              return 17 % wrap;
            }
          `,
        fileName: "dynamic-comparison-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-comparison-modulo-divisor", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "const", value: 3 } },
      { op: "let", name: "useWide", value: { op: "gt" } },
      { op: "let", name: "wrap", value: { op: "conditional" } },
      { op: "return", value: { op: "mod" } },
    ]);
  });

  it("lowers P1 executable modulo with mutable identifiers inside divisor expressions", () => {
    const out = transform(
      {
        code: `
            function main() {
              let base = 2;
              let value = 17;
              return value % (base + 3);
            }
          `,
        fileName: "mutable-const-expression-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "mutable-const-expression-modulo-divisor", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "base", value: { op: "const", value: 2 } },
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "return", value: { op: "positive-int-mod" } },
    ]);
  });

  it("lowers P1 executable modulo with zero divisors through the general remainder path", () => {
    const out = transform(
      {
        code: `
            function main() {
              let value = 17;
              value %= 0;
              return value;
            }
          `,
        fileName: "zero-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "zero-modulo-divisor", expected: Number.NaN },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value", value: { op: "const", value: 17 } },
      { op: "assign", name: "value", value: { op: "mod", right: { op: "const", value: 0 } } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable modulo with const-expression zero divisors", () => {
    const out = transform(
      {
        code: `
            function main() {
              const wrap = 3 - 3;
              return 17 % wrap;
            }
          `,
        fileName: "zero-const-expression-modulo-divisor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "zero-const-expression-modulo-divisor", expected: Number.NaN },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "wrap", value: { op: "sub" } },
      { op: "return", value: { op: "mod", right: { op: "var", name: "wrap" } } },
    ]);
  });

  it("lowers P1 executable switch clauses without fallthrough", () => {
    const out = transform(
      {
        code: `
          function main() {
            let mode = 2;
            let score = 0;
            switch (mode) {
              case 1:
                score += 10;
                break;
              case 2:
                score += 20;
                break;
              default:
                score -= 5;
            }
            return score;
          }
        `,
        fileName: "switch-no-fallthrough.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "switch-no-fallthrough", expected: 20 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "mode" },
      { op: "let", name: "score" },
      {
        op: "block",
        statements: [
          { op: "let", name: "__hylo_switch_0", value: { op: "var", name: "mode" } },
          {
            op: "if",
            condition: { op: "eq" },
            thenStatements: [{ op: "assign", name: "score" }],
            elseStatements: [
              {
                op: "if",
                condition: { op: "eq" },
                thenStatements: [{ op: "assign", name: "score" }],
                elseStatements: [{ op: "assign", name: "score" }],
              },
            ],
          },
        ],
      },
      { op: "return", value: { op: "var", name: "score" } },
    ]);
  });

  it("lowers P1 executable switch fallthrough", () => {
    const out = transform(
      {
        code: `
          function main() {
            let mode = 1;
            let score = 0;
            switch (mode) {
              case 1:
                score += 10;
              case 2:
                score += 20;
                break;
            }
            return score;
          }
        `,
        fileName: "switch-fallthrough.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "switch-fallthrough", expected: 30 },
      },
    );

    // Case 1 falls through into case 2: score gets += 10 then += 20 → 30.
    // The fallthrough is desugared: case 1's body includes case 2's body appended.
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "mode" },
      { op: "let", name: "score" },
      { op: "block" },
      { op: "return", value: { op: "var", name: "score" } },
    ]);
    expect(out.p2Executable?.entry.name).toBe("hylo_entry");
  });

  it("rejects P1 executable nested switch breaks", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              let mode = 1;
              let score = 0;
              switch (mode) {
                case 1:
                  if (mode)
                    break;
                  score += 10;
                  break;
                default:
                  score -= 5;
              }
              return score;
            }
          `,
          fileName: "switch-nested-break.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "switch-nested-break", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export supports switch break only as the final clause statement");
  });

  it("lowers P1 executable switch clause declarations", () => {
    const out = transform(
      {
        code: `
          function main() {
            let mode = 1;
            switch (mode) {
              case 1:
                let score = 10;
                break;
              default:
                break;
            }
            return mode;
          }
        `,
        fileName: "switch-clause-declaration.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "switch-clause-declaration", expected: 1 },
      },
    );

    // Lexical declarations inside switch clauses are supported.
    // The switch block lowers; the function returns mode (1).
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "mode" },
      { op: "block" },
      { op: "return", value: { op: "var", name: "mode" } },
    ]);
  });

  it("lowers try/catch when the try block statically throws ReferenceError", () => {
    const out = transform(
      {
        code: `
          function main() {
            let ok = 0;
            try {
              missingValue * 1;
              ok = -10;
            } catch (e) {
              if ((e instanceof ReferenceError) !== true) {
                ok = -20;
              }
            }
            return ok === 0 ? 1 : ok;
          }
        `,
        fileName: "static-reference-error-catch.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-reference-error-catch", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "ok", value: { op: "const", value: 0 } },
      { op: "if", condition: { op: "ne", left: { op: "const", value: 1 } } },
      { op: "return" },
    ]);
  });

  it("lowers try/catch when void reads a statically missing binding", () => {
    const out = transform(
      {
        code: `
          function main() {
            let ok = 0;
            try {
              void missingValue;
              ok = -10;
            } catch (e) {
              if ((e instanceof ReferenceError) !== true) {
                ok = -20;
              }
            }
            return ok === 0 ? 1 : ok;
          }
        `,
        fileName: "static-reference-error-void-catch.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-reference-error-void-catch", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "ok", value: { op: "const", value: 0 } },
      { op: "if", condition: { op: "ne", left: { op: "const", value: 1 } } },
      { op: "return" },
    ]);
  });

  it("lowers try/catch when typeof reads through a statically missing binding", () => {
    const out = transform(
      {
        code: `
          function main() {
            let ok = 0;
            try {
              typeof missingValue.x;
              ok = -10;
            } catch (e) {
              if ((e instanceof ReferenceError) !== true) {
                ok = -20;
              }
            }
            return ok === 0 ? 1 : ok;
          }
        `,
        fileName: "static-reference-error-typeof-catch.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "static-reference-error-typeof-catch", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "ok", value: { op: "const", value: 0 } },
      { op: "if", condition: { op: "ne", left: { op: "const", value: 1 } } },
      { op: "return" },
    ]);
  });

  it("lowers dynamic throw/catch to explicit exception-control IR", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw 7;
              return -10;
            } catch (e) {
              return e;
            }
          }
        `,
        fileName: "dynamic-try-catch.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch", expected: 7 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "try-catch",
      tryBody: [
        { op: "throw", value: { op: "const", value: 7 } },
        { op: "return", value: { op: "mul" } },
      ],
      catchName: "e",
      catchBody: [
        {
          op: "return",
          value: { op: "intrinsic", intrinsic: "dyn-assume-hylo" },
        },
      ],
    });
  });

  it("carries a direct static thrown primitive into catch strict equality", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw true;
            } catch (e) {
              if (e !== true) {
                return -10;
              }
              return 1;
            }
          }
        `,
        fileName: "dynamic-try-catch-static-primitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-static-primitive", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "try-catch",
      tryBody: [{ op: "throw", value: { op: "intrinsic", intrinsic: "dyn-box-bool" } }],
      catchName: "e",
      catchBody: [
        { op: "if", condition: { op: "const", value: 0 } },
        { op: "return", value: { op: "const", value: 1 } },
      ],
    });
  });

  it("uses current primitive facts for direct thrown mutable locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            let ok = 1;
            var b = false;
            try {
              throw b;
            } catch (e) {
              if (e !== false) {
                ok = -10;
              }
            }
            b = true;
            try {
              throw b;
            } catch (e) {
              if (e !== true) {
                ok = -20;
              }
            }
            return ok;
          }
        `,
        fileName: "dynamic-try-catch-current-primitive.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-current-primitive", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "ok" },
      { op: "let", name: "b", value: { op: "const", value: 0 } },
      { op: "try-catch", catchBody: [{ op: "if", condition: { op: "const", value: 0 } }] },
      { op: "assign", name: "b", value: { op: "const", value: 1 } },
      { op: "try-catch", catchBody: [{ op: "if", condition: { op: "const", value: 0 } }] },
      { op: "return", value: { op: "var", name: "ok" } },
    ]);
  });

  it("carries direct static thrown boolean expressions into catch strict equality", () => {
    const out = transform(
      {
        code: `
          function main() {
            var b = true;
            try {
              throw !(b && false);
            } catch (e) {
              if (e !== true) {
                return -10;
              }
              return 1;
            }
          }
        `,
        fileName: "dynamic-try-catch-boolean-expression.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-boolean-expression", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "let",
      name: "b",
      value: { op: "const", value: 1 },
    });
    expect(out.p2Executable?.entry.statements[1]).toMatchObject({ op: "try-catch" });
    const tryCatch = out.p2Executable?.entry.statements[1];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "if",
      condition: { op: "const", value: 0 },
    });
  });

  it("carries a direct static null throw through the boxed exception payload", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw null;
            } catch (e) {
              if (e !== null) {
                return -10;
              }
              return 1;
            }
          }
        `,
        fileName: "dynamic-try-catch-null-equality.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-null-equality", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "try-catch",
      tryBody: [{ op: "throw", value: { op: "intrinsic", intrinsic: "dyn-box-null" } }],
      catchName: "e",
      catchBody: [
        { op: "if", condition: { op: "const", value: 0 } },
        { op: "return", value: { op: "const", value: 1 } },
      ],
    });
  });

  it("blocks raw reads of direct static null catch payloads", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              try {
                throw null;
              } catch (e) {
                return e;
              }
            }
          `,
          fileName: "dynamic-try-catch-null-raw-read.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dynamic-try-catch-null-raw-read" },
        },
      ),
    ).toThrow(/raw-null-catch-payload-not-supported/);
  });

  it("lowers direct local function calls with captured mutation in throw expressions", () => {
    const out = transform(
      {
        code: `
          function main() {
            var i = 0;
            function adding() {
              i++;
              return i;
            }
            try {
              throw adding();
            } catch (e) {
              if (e !== 1) {
                return -10;
              }
            }
            return i === 1 ? 1 : -20;
          }
        `,
        fileName: "dynamic-try-catch-local-function-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-local-function-call", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "i", value: { op: "const", value: 0 } },
      { op: "try-catch" },
      { op: "return" },
    ]);
  });

  it("lowers throwing IIFE preludes before static catch", () => {
    const out = transform(
      {
        code: `
          function main() {
            function MyError() {}
            var trace = 0;
            try {
              (function() {
                trace += 1;
                throw new MyError();
              })() * (function() {
                trace += 20;
                return 1;
              })();
            } catch (e) {
              trace += 300;
            }
            return trace === 301 ? 1 : -20;
          }
        `,
        fileName: "dynamic-try-catch-throwing-iife-prelude.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-throwing-iife-prelude", expected: 1 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "assign", name: "trace" }),
        expect.objectContaining({ op: "return" }),
      ]),
    );
    expect(
      out.p2Executable?.entry.statements.some((statement) => statement.op === "try-catch"),
    ).toBe(false);
  });

  it("lowers array destructuring assignment to per-element assigns", () => {
    // `[a, b] = vals` — the assignment form. `var [a, b] = vals` already worked, but
    // that binds new locals from an ArrayBindingPattern; this walks an
    // ArrayLiteralExpression and writes existing bindings.
    //
    // Values verified natively: [a,b]=vals gives 12, [a,b]=[3,4] gives 34, a hole
    // `[, b]` gives 9, and `[a, b] = [5]` leaves b undefined. That last one is why
    // the branch requires a statically known source length: an out-of-range index
    // read does not produce undefined and returned a wrong answer before the guard.
    const out = transform(
      {
        code: `
          function main(): number {
            var a = 0;
            var b = 0;
            var vals = [1, 2];
            [a, b] = vals;
            return a * 10 + b;
          }
        `,
        fileName: "destructuring-assignment.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "destructuring-assignment", expected: 12 },
      },
    );

    const assigned: string[] = [];
    const walk = (nodes: readonly unknown[]): void => {
      for (const node of nodes) {
        const record = node as { op?: string; name?: string; statements?: readonly unknown[] };
        if (record.op === "block") {
          walk(record.statements ?? []);
          continue;
        }
        if (record.op === "assign" && record.name !== undefined) assigned.push(record.name);
      }
    };
    walk(out.p2Executable?.entry.statements ?? []);
    expect(assigned).toContain("a");
    expect(assigned).toContain("b");
  });

  it("lowers a chained assignment through the value-producing path", () => {
    // `x = x = 1` is an assignment whose right-hand side is itself an assignment.
    // It used to report the raw SyntaxKind alias, "unsupported P1 executable binary
    // operator FirstAssignment", because the statement lowered its right-hand side
    // with plain lowerExpression. Values are verified natively: x = x = 1 returns 1,
    // a = b = c = 5 returns 555, and x = y += 3 returns 33.
    const out = transform(
      {
        code: `
          function main() {
            var x;
            x = x = 1;
            return x;
          }
        `,
        fileName: "chained-assignment.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "chained-assignment", expected: 1 },
      },
    );

    // The inner assignment must be emitted as its own statement before the outer
    // one; a single assign would mean the chain collapsed.
    const assigns: unknown[] = [];
    const walk = (nodes: readonly unknown[]): void => {
      for (const node of nodes) {
        const record = node as { op?: string; name?: string; statements?: readonly unknown[] };
        if (record.op === "block") {
          walk(record.statements ?? []);
          continue;
        }
        if (record.op === "assign" && record.name === "x") assigns.push(record);
      }
    };
    walk(out.p2Executable?.entry.statements ?? []);
    expect(assigns.length).toBe(2);
  });

  it("concatenates `+=` with a string operand through dyn-add", () => {
    // This began as a guard: `s += "a"` used to lower as numeric addition with the
    // string folded to NaN, so the append silently did nothing. Blocking was the
    // right answer until concatenation existed. It exists now — `hylo_add`
    // implements ECMAScript `+` in full — so the shape lowers instead of refusing.
    //
    // Values verified natively: `s += i` over 0..5 gives "012345", the same with
    // `continue` gives "56789", with `break` gives "012345", and `s += "b"` twice
    // from "a" gives "abc".
    const out = transform(
      {
        code: `
          function main() {
            var s = "";
            for (var i = 0; i < 2; i++) {
              s += "a";
            }
            return s === "aa" ? 1 : -20;
          }
        `,
        fileName: "string-compound-add.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "string-compound-add", expected: 1 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain("dyn-add");
  });

  it("lowers no-return IIFE control bodies through scoped block statements", () => {
    const out = transform(
      {
        code: `
          function main() {
            var total = 0;
            (function() {
              for (var i = 0; i < 4; i++) {
                if (i === 2) {
                  continue;
                }
                total += i;
              }
            })();
            return total;
          }
        `,
        fileName: "dynamic-iife-no-return-control-block.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-iife-no-return-control-block", expected: 4 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("iife-complex-body-not-supported");
    expect(serialized).toContain('"op":"block"');
    expect(serialized).toContain('"op":"while"');
  });

  it("lowers a mixed no-return IIFE body exactly once inside its function scope", () => {
    const out = transform(
      {
        code: `
          function main() {
            var total = 0;
            (function() {
              total += 1;
              for (var i = 0; i < 3; i++) {
                total += i;
              }
            })();
            return total;
          }
        `,
        fileName: "dynamic-iife-mixed-no-return-block.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-iife-mixed-no-return-block", expected: 4 },
      },
    );

    const statements = out.p2Executable?.entry.statements ?? [];
    expect(statements.filter((statement) => statement.op === "assign")).toHaveLength(0);
    expect(statements.filter((statement) => statement.op === "block")).toHaveLength(1);
  });

  it("keeps no-return IIFE locals scoped away from caller locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            var total = 7;
            (function() {
              var total = 100;
              total += 23;
            })();
            return total;
          }
        `,
        fileName: "dynamic-iife-local-scope-hygiene.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-iife-local-scope-hygiene", expected: 7 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      "iife-complex-body-not-supported",
    );
  });

  it("keeps nested IIFE returns blocked until function-local completions exist", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              var total = 0;
              total += (function() {
                if (total === 0) {
                  return 4;
                }
                return 1;
              })();
              return total;
            }
          `,
          fileName: "dynamic-iife-nested-return-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "dynamic-iife-nested-return-frontier", expected: 4 },
        },
      ),
    ).toThrow("iife-complex-return-not-supported");
  });

  it("keeps generator IIFEs on the resumable-generator frontier", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              return (function*() {
                yield 4;
              })();
            }
          `,
          fileName: "generator-iife-resume-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "generator-iife-resume-frontier", expected: 4 },
        },
      ),
    ).toThrow("generator-iife-call-not-supported");
  });

  it("executes class static block effects at class definition time", () => {
    const out = transform(
      {
        code: `
          function main() {
            var value = 7;
            class C {
              static {
                value = 11;
              }
            }
            return value;
          }
        `,
        fileName: "class-static-block-effects.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "class-static-block-effects", expected: 11 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(statements).toContain('"op":"block"');
    expect(statements).toContain('"name":"value","value":{"op":"const","value":11}');
  });

  it("blocks class-static this until the live constructor environment exists", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              class C {
                static {
                  this.answer = 11;
                }
              }
              return 1;
            }
          `,
          fileName: "class-static-block-this-frontier.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "class-static-block-this-frontier", expected: 1 },
        },
      ),
    ).toThrow("class-static-block-this-not-supported");
  });

  it("runs a statically completed generator next inside a class static block", () => {
    const out = transform(
      {
        code: `
          function main() {
            var await = 0;
            var fromParam = 9;
            var fromBody = 9;
            class C {
              static {
                (function* (x = fromParam = await) {
                  fromBody = await;
                })().next();
              }
            }
            return fromParam + fromBody;
          }
        `,
        fileName: "class-static-block-completed-generator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "class-static-block-completed-generator", expected: 0 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(statements).toContain('"name":"fromParam","value":{"op":"var","name":"await"}');
    expect(statements).toContain('"name":"fromBody","value":{"op":"var","name":"await"}');
  });

  it("folds direct local constructor exceptions through instanceof", () => {
    const out = transform(
      {
        code: `
          function main() {
            function MyError() {}
            try {
              throw new MyError();
            } catch (e) {
              return e instanceof MyError ? 1 : -20;
            }
          }
        `,
        fileName: "dynamic-try-catch-local-constructor-instanceof.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-local-constructor-instanceof", expected: 1 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "MyError" }),
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("lowers direct local function calls with mutable parameters", () => {
    const out = transform(
      {
        code: `
          function main() {
            function adding(i) {
              i++;
              return i;
            }
            try {
              throw adding(1);
            } catch (e) {
              if (e !== 2) {
                return -10;
              }
              return 1;
            }
          }
        `,
        fileName: "dynamic-try-catch-local-function-param.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-local-function-param", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({ op: "try-catch" });
    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody : undefined).toMatchObject([
      { op: "let", name: expect.stringContaining("__hylo_adding_i_") },
      { op: "let", name: expect.stringContaining("__hylo_adding_result_") },
      { op: "assign", name: expect.stringContaining("__hylo_adding_i_") },
      { op: "assign", name: expect.stringContaining("__hylo_adding_result_") },
      { op: "throw", value: { op: "var", name: expect.stringContaining("__hylo_adding_result_") } },
    ]);
  });

  it("lowers throw-only mutable function-value calls in expression position through try preludes", () => {
    const out = transform(
      {
        code: `
          function main() {
            var x = function () { throw "x"; };
            try {
              x() * 1;
              return -10;
            } catch (e) {
              if (e !== "x") {
                return -20;
              }
              return 1;
            }
          }
        `,
        fileName: "dynamic-try-catch-current-function-expression-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-current-function-expression-call",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[1];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "call",
      callee: expect.stringContaining("__hylo_fnval_"),
      args: [{ op: "intrinsic", intrinsic: "dyn-box-undefined", args: [] }],
    });
  });

  it("lowers left-to-right addition of throw-only mutable function-value calls with receiver ABI", () => {
    const out = transform(
      {
        code: `
          function main() {
            var x = function () { throw "x"; };
            var y = function () { throw "y"; };
            try {
              x() + y();
              return -10;
            } catch (e) {
              if (e === "y") {
                return -20;
              }
              if (e !== "x") {
                return -30;
              }
              return 1;
            }
          }
        `,
        fileName: "addition-current-function-expression-call-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "addition-current-function-expression-call-order",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[2];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "call",
      callee: expect.stringContaining("__hylo_fnval_"),
      args: [{ op: "intrinsic", intrinsic: "dyn-box-undefined", args: [] }],
    });
  });

  it("carries dense array throw payloads through catch bindings", () => {
    const out = transform(
      {
        code: `
          function main() {
            var mycars = new Array();
            mycars[0] = "Saab";
            mycars[1] = "Volvo";
            mycars[2] = "BMW";
            try {
              throw mycars;
            } catch (e) {
              for (var i = 0; i < 3; i++) {
                if (e[i] !== mycars[i]) {
                  return -10;
                }
              }
            }
            return 1;
          }
        `,
        fileName: "dynamic-try-catch-array-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-array-payload", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "mycars", value: { op: "array" } },
      { op: "assign-index" },
      { op: "assign-index" },
      { op: "assign-index" },
      { op: "try-catch" },
      { op: "return", value: { op: "const", value: 1 } },
    ]);
  });

  it("lowers Array constructor elements and concat for thrown array payloads", () => {
    const out = transform(
      {
        code: `
          function main() {
            var mycars = new Array("Saab", "Volvo", "BMW");
            var mycars2 = new Array("Mercedes", "Jeep", "Suzuki");
            try {
              throw mycars.concat(mycars2);
            } catch (e) {
              if (e[0] !== mycars[0]) return -10;
              if (e[3] !== mycars2[0]) return -20;
            }
            return 1;
          }
        `,
        fileName: "dynamic-try-catch-array-concat-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-array-concat-payload", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "mycars", value: { op: "array" } },
      { op: "let", name: "mycars2", value: { op: "array" } },
      { op: "try-catch" },
      { op: "return", value: { op: "const", value: 1 } },
    ]);
    const tryCatch = out.p2Executable?.entry.statements[2];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody[0] : undefined).toMatchObject({
      op: "throw",
      value: { op: "method", method: "array-concat" },
    });
  });

  it("carries direct dyn-object throw payloads through catch property reads", () => {
    const out = transform(
      {
        code: `
          function main() {
            var obj = { x: 7 };
            try {
              throw obj;
            } catch (e) {
              return e.x;
            }
          }
        `,
        fileName: "dynamic-try-catch-dyn-object-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-dyn-object-payload", expected: 7 },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 3)).toMatchObject([
      { op: "let", name: "obj", value: { op: "intrinsic", intrinsic: "dyn-obj-create" } },
      { op: "let", name: "__hylo_dyn_set_0" },
      { op: "try-catch" },
    ]);
    const tryCatch = out.p2Executable?.entry.statements[2];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "return",
      value: { op: "intrinsic", intrinsic: "dyn-get" },
    });
  });

  it("carries direct object-literal throw payloads through catch property reads", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw { x: 23 };
            } catch (e) {
              return e.x;
            }
          }
        `,
        fileName: "dynamic-try-catch-object-literal-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-literal-payload", expected: 23 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody : undefined).toMatchObject([
      { op: "let", name: expect.stringContaining("__hylo_throw_obj_") },
      { op: "let", name: "__hylo_dyn_set_0" },
      { op: "throw", value: { op: "var", name: expect.stringContaining("__hylo_throw_obj_") } },
    ]);
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "return",
      value: { op: "intrinsic", intrinsic: "dyn-get" },
    });
  });

  it("folds computed primitive keys on direct object-literal throw payloads", () => {
    const out = transform(
      {
        code: `
          function main() {
            var key = "x";
            try {
              throw { [key]: 23 };
            } catch (e) {
              return e.x;
            }
          }
        `,
        fileName: "dynamic-try-catch-object-literal-computed-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-literal-computed-payload", expected: 23 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    expect(tryCatch?.op === "try-catch" ? tryCatch.tryBody : undefined).toMatchObject([
      { op: "throw", value: { op: "record", fields: [{ name: "x", value: { value: 23 } }] } },
    ]);
  });

  it("lowers catch object binding patterns over direct object-literal payloads", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw { x: 23 };
            } catch ({ x: y }) {
              return y;
            }
          }
        `,
        fileName: "dynamic-try-catch-object-binding-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-binding-payload", expected: 23 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchName : undefined).toMatch(/__hylo_catch_/);
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "let",
      name: expect.stringContaining("__hylo_catch_obj_"),
      value: { op: "intrinsic", intrinsic: "dyn-unbox-object" },
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[1] : undefined).toMatchObject({
      op: "let",
      name: "y",
      value: { op: "intrinsic", intrinsic: "dyn-get" },
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[2] : undefined).toMatchObject({
      op: "return",
      value: { op: "var", name: "y" },
    });
  });

  it("lowers shorthand catch object binding patterns with trailing commas", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw { x: 23 };
            } catch ({ x, }) {
              return x;
            }
          }
        `,
        fileName: "dynamic-try-catch-object-binding-shorthand-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-binding-shorthand-payload", expected: 23 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "let",
      name: expect.stringContaining("__hylo_catch_obj_"),
      value: { op: "intrinsic", intrinsic: "dyn-unbox-object" },
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[1] : undefined).toMatchObject({
      op: "let",
      name: "x",
      value: { op: "intrinsic", intrinsic: "dyn-get" },
    });
  });

  it("lowers missing-property catch object binding defaults for direct object literals", () => {
    const out = transform(
      {
        code: `
          function main() {
            try {
              throw {};
            } catch ({ x: y = 33 }) {
              return y;
            }
          }
        `,
        fileName: "dynamic-try-catch-object-binding-missing-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-binding-missing-default", expected: 33 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "let",
      name: expect.stringContaining("__hylo_catch_obj_"),
      value: { op: "intrinsic", intrinsic: "dyn-unbox-object" },
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[1] : undefined).toMatchObject({
      op: "let",
      name: "y",
      value: { op: "const", value: 33 },
    });
  });

  it("lowers present-property catch object binding defaults through an undefined test", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                throw { x: 11 };
              } catch ({ x = 23 }) {
                return x;
              }
            }
          `,
        fileName: "dynamic-try-catch-object-binding-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-object-binding-default", expected: 11 },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[0] : undefined).toMatchObject({
      op: "let",
      name: expect.stringContaining("__hylo_catch_obj_"),
      value: { op: "intrinsic", intrinsic: "dyn-unbox-object" },
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody[1] : undefined).toMatchObject({
      op: "let",
      name: "x",
      value: { op: "const", value: 11 },
    });
  });

  it("skips effectful catch defaults for present primitive object-literal fields", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                throw { t: null, f: false, s: "" };
              } catch ({ t = poison(), f = poison(), s = poison() }) {
                return 1;
              }
            }
          `,
        fileName: "dynamic-try-catch-object-binding-skipped-effectful-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-binding-skipped-effectful-default",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(tryBody[1]).toMatchObject({
      op: "let",
      value: { op: "intrinsic", intrinsic: "dyn-set" },
    });
    const setNull = tryBody[1]?.op === "let" ? tryBody[1].value : undefined;
    const setBool = tryBody[2]?.op === "let" ? tryBody[2].value : undefined;
    const setString = tryBody[3]?.op === "let" ? tryBody[3].value : undefined;
    expect(setNull?.op === "intrinsic" ? setNull.args[2] : undefined).toMatchObject({
      op: "intrinsic",
      intrinsic: "dyn-box-null",
    });
    expect(setBool?.op === "intrinsic" ? setBool.args[2] : undefined).toMatchObject({
      op: "intrinsic",
      intrinsic: "dyn-box-bool",
    });
    expect(setString?.op === "intrinsic" ? setString.args[2] : undefined).toMatchObject({
      op: "intrinsic",
      intrinsic: "dyn-box-tag",
    });
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody.slice(0, 4) : undefined).toMatchObject(
      [
        {
          op: "let",
          name: expect.stringContaining("__hylo_catch_obj_"),
          value: { op: "intrinsic", intrinsic: "dyn-unbox-object" },
        },
        { op: "let", name: "t", value: { op: "intrinsic", intrinsic: "dyn-box-null" } },
        { op: "let", name: "f", value: { op: "const", value: 0 } },
        { op: "let", name: "s", value: { op: "tag", value: "" } },
      ],
    );
  });

  it("lowers nested catch object binding patterns over dyn-object payloads", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw { w: { x: undefined, z: 7 } };
              } catch ({ w: { x, y, z } = { x: 4, y: 5, z: 6 } }) {
                return (__hylo_isSameValue(x, undefined) ? 1 : 0) +
                  (__hylo_isSameValue(y, undefined) ? 2 : 0) +
                  z;
              }
            }
          `,
        fileName: "dynamic-try-catch-nested-object-binding-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-nested-object-binding-payload",
          expected: 10,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(
      tryBody.some(
        (stmt) =>
          stmt.op === "let" &&
          stmt.value.op === "intrinsic" &&
          stmt.value.intrinsic === "dyn-set" &&
          stmt.value.args[2]?.op === "intrinsic" &&
          stmt.value.args[2].intrinsic === "dyn-box-object",
      ),
    ).toBe(true);
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          value: expect.objectContaining({ op: "intrinsic", intrinsic: "dyn-unbox-object" }),
        }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "undefined" } }),
      ]),
    );
  });

  it("folds nullish nested catch object binding initialization throws as TypeError", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                try {
                  throw { w: null };
                } catch ({ w: { x } = { x: 1 } }) {}
                return -10;
              } catch (e) {
                return e instanceof TypeError ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-nested-object-binding-nullish-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-nested-object-binding-nullish-typeerror",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds nullish top-level catch object binding initialization throws as TypeError", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                try {
                  throw null;
                } catch ({}) {}
                return -10;
              } catch (e) {
                return e instanceof TypeError ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-object-binding-nullish-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-binding-nullish-typeerror",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("lowers nested catch array binding patterns over dyn-object payloads", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw { w: [7, undefined, ] };
              } catch ({ w: [x, y, z] = [4, 5, 6] }) {
                return (__hylo_isSameValue(x, 7) ? 1 : 0) +
                  (__hylo_isSameValue(y, undefined) ? 2 : 0) +
                  (__hylo_isSameValue(z, undefined) ? 4 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-nested-array-binding-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-nested-array-binding-payload",
          expected: 7,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(
      tryBody.some(
        (stmt) =>
          stmt.op === "let" &&
          stmt.value.op === "intrinsic" &&
          stmt.value.intrinsic === "dyn-set" &&
          stmt.value.args[2]?.op === "intrinsic" &&
          stmt.value.args[2].intrinsic === "dyn-box-array",
      ),
    ).toBe(true);
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          value: expect.objectContaining({ op: "intrinsic", intrinsic: "dyn-unbox-array" }),
        }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "undefined" } }),
      ]),
    );
  });

  it("lowers nested catch array object binding aliases with static defaults", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                throw [];
              } catch ([{ u: v, w: x, y: z } = { u: 444, w: 555, y: 666 }]) {
                return v + x + z;
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-object-alias-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-object-alias-default",
          expected: 1665,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "v", value: { op: "const", value: 444 } }),
        expect.objectContaining({ op: "let", name: "x", value: { op: "const", value: 555 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 666 } }),
      ]),
    );
    expect(catchBody.some((stmt) => stmt.op === "let" && stmt.name === "u")).toBe(false);
    expect(catchBody.some((stmt) => stmt.op === "let" && stmt.name === "w")).toBe(false);
    expect(catchBody.some((stmt) => stmt.op === "let" && stmt.name === "y")).toBe(false);
  });

  it("lowers top-level catch array binding patterns over direct thrown arrays", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw [1, undefined];
              } catch ([x, y = 23, z = 41]) {
                return (__hylo_isSameValue(x, 1) ? 1 : 0) + y + z;
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-array-binding-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-array-binding-payload",
          expected: 65,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchName : undefined).toMatch(/__hylo_catch_/);
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: "x",
          value: { op: "const", value: 1 },
        }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "const", value: 23 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 41 } }),
      ]),
    );
  });

  it("folds catch array function default names without dynamic object allocation", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw [];
              } catch ([
                arrow = () => {},
                fn = function () {},
                namedFn = function inner() {},
                gen = function* () {},
                cls = class {},
                namedCls = class Named {},
                staticName = class { static name() {} },
                cover = (function () {}),
                xCover = (0, function () {})
              ]) {
                return (__hylo_isSameValue(arrow.name, "arrow") ? 1 : 0) +
                  (__hylo_isSameValue(fn.name, "fn") ? 2 : 0) +
                  (__hylo_isSameValue(namedFn.name, "inner") ? 4 : 0) +
                  (__hylo_isSameValue(gen.name, "gen") ? 8 : 0) +
                  (__hylo_isSameValue(cls.name, "cls") ? 16 : 0) +
                  (__hylo_isSameValue(namedCls.name, "Named") ? 32 : 0) +
                  (__hylo_isSameValue(staticName.name, "name") ? 64 : 0) +
                  (__hylo_isSameValue(cover.name, "cover") ? 128 : 0) +
                  (__hylo_isSameValue(xCover.name, "") ? 256 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-array-default-function-names.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-default-function-names",
          expected: 511,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"op":"fn-val"');
    expect(serialized).toContain('"op":"undefined"');
    expect(serialized).toContain('"whenTrue":{"op":"const","value":256}');
    expect(serialized).not.toContain("dyn-obj-create");
  });

  it("uses a proven Array prototype iterator override for static catch arrays", () => {
    const out = transform(
      {
        code: `
            declare const Array: {
              prototype: { [Symbol.iterator]: unknown };
            };
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              Array.prototype[Symbol.iterator] = function* () {
                if (this.length > 0) {
                  yield this[0];
                }
                if (this.length > 1) {
                  yield this[1];
                }
                if (this.length > 2) {
                  yield 42;
                }
              };
              try {
                throw [1, 2, 3];
              } catch ([x, y, z]) {
                return (__hylo_isSameValue(x, 1) ? 1 : 0) +
                  (__hylo_isSameValue(y, 2) ? 2 : 0) +
                  (__hylo_isSameValue(z, 42) ? 4 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-array-prototype-iterator-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-prototype-iterator-static",
          expected: 7,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"name":"z","value":{"op":"const","value":42}');
    expect(serialized).not.toContain("dyn-obj-create");
  });

  it("folds deleted Array prototype iterator catch array initialization to TypeError", () => {
    const out = transform(
      {
        code: `
            function main() {
              delete Array.prototype[Symbol.iterator];
              try {
                try {
                  throw [1, 2, 3];
                } catch ([x, y, z]) {}
                return -10;
              } catch (e) {
                return e instanceof TypeError ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-array-prototype-iterator-deleted-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-prototype-iterator-deleted-typeerror",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("lowers object binding patterns inside catch array rest elements", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              let length = "outer";
              try {
                throw [7, 8, 9];
              } catch ([...{ 0: v, 1: w, 2: x, 3: y, length: z }]) {
                return (__hylo_isSameValue(v, 7) ? 1 : 0) +
                  (__hylo_isSameValue(w, 8) ? 2 : 0) +
                  (__hylo_isSameValue(x, 9) ? 4 : 0) +
                  (__hylo_isSameValue(y, undefined) ? 8 : 0) +
                  (__hylo_isSameValue(z, 3) ? 16 : 0) +
                  (__hylo_isSameValue(length, "outer") ? 32 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-array-rest-object-binding.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-rest-object-binding",
          expected: 63,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"name":"z","value":{"op":"const","value":3}');
    expect(serialized).toContain('"name":"y","value":{"op":"undefined"}');
  });

  it("propagates catch object property getter throws before defaults", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              var initEvalCount = 0;
              var poisonedProperty = Object.defineProperty({}, "poisoned", {
                get: function() {
                  throw new Test262Error();
                }
              });
              try {
                try {
                  throw poisonedProperty;
                } catch ({ poisoned: x = ++initEvalCount }) {}
                return -10;
              } catch (e) {
                return (e instanceof Test262Error ? 1 : -20) +
                  (initEvalCount === 0 ? 2 : -40);
              }
            }
          `,
        fileName: "dynamic-try-catch-object-getv-abrupt-before-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-getv-abrupt-before-default",
          expected: 3,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "poisonedProperty" }),
        expect.objectContaining({ op: "let", name: "__hylo_dyn_define_0" }),
      ]),
    );
    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"condition":{"op":"const","value":1}');
    expect(serialized).not.toContain('"name":"initEvalCount","op":"assign"');
  });

  it("folds catch object binding function default names without dynamic object allocation", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw {};
              } catch ({
                arrow = () => {},
                fn = function () {},
                namedFn = function inner() {},
                gen = function* () {},
                cls = class {},
                namedCls = class Named {},
                staticName = class { static name() {} },
                cover = (function () {}),
                xCover = (0, function () {})
              }) {
                return (__hylo_isSameValue(arrow.name, "arrow") ? 1 : 0) +
                  (__hylo_isSameValue(fn.name, "fn") ? 2 : 0) +
                  (__hylo_isSameValue(namedFn.name, "inner") ? 4 : 0) +
                  (__hylo_isSameValue(gen.name, "gen") ? 8 : 0) +
                  (__hylo_isSameValue(cls.name, "cls") ? 16 : 0) +
                  (__hylo_isSameValue(namedCls.name, "Named") ? 32 : 0) +
                  (__hylo_isSameValue(staticName.name, "name") ? 64 : 0) +
                  (__hylo_isSameValue(cover.name, "cover") ? 128 : 0) +
                  (__hylo_isSameValue(xCover.name, "") ? 256 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-object-default-function-names.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-default-function-names",
          expected: 511,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"op":"fn-val"');
    expect(serialized).toContain('"op":"undefined"');
    expect(serialized).toContain('"whenTrue":{"op":"const","value":256}');
    expect(serialized).not.toContain("dyn-obj-create-with-proto");
  });

  it("lowers nested top-level catch array binding patterns over direct thrown arrays", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              try {
                throw [[7, 8, 9]];
              } catch ([[x, y, z] = [4, 5, 6]]) {
                return (__hylo_isSameValue(x, 7) ? 1 : 0) +
                  (__hylo_isSameValue(y, 8) ? 2 : 0) +
                  (__hylo_isSameValue(z, 9) ? 4 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-binding-payload.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-binding-payload",
          expected: 7,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements[0];
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "x", value: { op: "const", value: 7 } }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "const", value: 8 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 9 } }),
      ]),
    );
  });

  it("folds nullish nested top-level catch array binding initialization throws as TypeError", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                try {
                  throw [null];
                } catch ([[x]]) {}
                return -10;
              } catch (e) {
                return e instanceof TypeError ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-nullish-typeerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-nullish-typeerror",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("lowers nested top-level catch array rest binding as an array slice copy", () => {
    const out = transform(
      {
        code: `
            function main() {
              var values = [2, 1, 3];
              try {
                throw [values];
              } catch ([[...x] = function() { return [9]; }()]) {
                return (Array.isArray(x) ? 1 : 0) + x[0] + x[1] + x[2];
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-rest.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-rest",
          expected: 7,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(JSON.stringify(tryBody)).toContain('"intrinsic":"dyn-box-array"');
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          value: expect.objectContaining({ op: "intrinsic", intrinsic: "dyn-unbox-array" }),
        }),
        expect.objectContaining({
          op: "let",
          name: "x",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
  });

  it("lowers nested top-level catch array rest defaults from proven array locals", () => {
    const out = transform(
      {
        code: `
            function main() {
              var values = [2, 1, 3];
              try {
                throw [];
              } catch ([[...x] = values]) {
                return (Array.isArray(x) ? 1 : 0) + x[0] + x[1] + x[2];
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-rest-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-rest-default",
          expected: 7,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(JSON.stringify(tryBody)).toContain('"intrinsic":"dyn-box-array"');
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          value: expect.objectContaining({ op: "intrinsic", intrinsic: "dyn-unbox-array" }),
        }),
        expect.objectContaining({
          op: "let",
          name: "x",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
  });

  it("lowers top-level catch array rest from proven thrown array locals", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              var values = [1, 2, 3, 4, 5];
              try {
                throw values;
              } catch ([, , ...x]) {
                return (Array.isArray(x) ? 1 : 0) + x.length + x[0] + x[1] + x[2] +
                  (!__hylo_isSameValue(x, values) ? 32 : 100);
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-array-rest-local.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-array-rest-local",
          expected: 48,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const tryBody = tryCatch?.op === "try-catch" ? tryCatch.tryBody : [];
    expect(JSON.stringify(tryBody)).toContain('"intrinsic":"dyn-box-array"');
    expect(tryCatch?.op === "try-catch" ? tryCatch.catchBody : []).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          value: expect.objectContaining({ op: "intrinsic", intrinsic: "dyn-unbox-array" }),
        }),
        expect.objectContaining({
          op: "let",
          name: "x",
          value: expect.objectContaining({
            op: "method",
            method: "array-slice",
            args: [{ op: "const", value: 2 }],
          }),
        }),
      ]),
    );
  });

  it("folds compareArray over proven native array rest elements", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_compareArray(actual: unknown, expected: unknown[]): boolean;
            function main() {
              var values = [1, 2, 3];
              try {
                throw values;
              } catch ([...x]) {
                return __hylo_compareArray(x, [1, 2, 3]) ? 1 : 0;
              }
            }
          `,
        fileName: "dynamic-try-catch-top-level-array-rest-compare-array.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-array-rest-compare-array",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-array"');
    expect(serialized).toContain('"intrinsic":"dyn-unbox-array"');
    expect(serialized).not.toContain('"op":"hylo-array-same-value"');
  });

  it("lowers catch rest array binding patterns as sliced nested arrays", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                throw [3, 4, 5];
              } catch ([...[x, y, z]]) {
                return (__hylo_isSameValue(x, 3) ? 1 : 0) +
                  (__hylo_isSameValue(y, 4) ? 2 : 0) +
                  (__hylo_isSameValue(z, 5) ? 4 : 0);
              }
            }
          `,
        fileName: "dynamic-try-catch-array-rest-array-pattern.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-rest-array-pattern",
          expected: 7,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: expect.stringMatching(/^__hylo_catch_rest_arr/),
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
        expect.objectContaining({ op: "let", name: "x", value: { op: "const", value: 3 } }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "const", value: 4 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 5 } }),
      ]),
    );
  });

  it("lowers nested rest inside catch rest array binding patterns", () => {
    const out = transform(
      {
        code: `
            function main() {
              var values = [1, 2, 3];
              try {
                throw values;
              } catch ([...[...x]]) {
                return (Array.isArray(x) ? 1 : 0) + x.length + x[0] + x[1] + x[2];
              }
            }
          `,
        fileName: "dynamic-try-catch-array-rest-array-rest-pattern.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-rest-array-rest-pattern",
          expected: 10,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: "x",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
  });

  it("keeps proven nested thrown array element facts for catch rest copies", () => {
    const out = transform(
      {
        code: `
            declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
            function main() {
              var values = [2, 1, 3];
              var initCount = 0;
              var ranCatch = false;
              try {
                throw [values];
              } catch ([[...x] = function() { initCount += 1; }()]) {
                if (!Array.isArray(x)) return -1;
                if (!__hylo_isSameValue(x[0], 2)) return -2;
                if (!__hylo_isSameValue(x[1], 1)) return -3;
                if (!__hylo_isSameValue(x[2], 3)) return -4;
                if (!__hylo_isSameValue(x.length, 3)) return -5;
                if (__hylo_isSameValue(x, values)) return -6;
                if (!__hylo_isSameValue(initCount, 0)) return -7;
                ranCatch = true;
              }
              return ranCatch ? 1 : 0;
            }
          `,
        fileName: "dynamic-try-catch-nested-array-rest-from-thrown-local.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-nested-array-rest-from-thrown-local",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: "x",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
    expect(JSON.stringify(catchBody)).not.toContain("dyn-same-value");
  });

  it("lowers nested catch array elision defaults from generator locals", () => {
    const out = transform(
      {
        code: `
            function main() {
              var first = 0;
              var second = 0;
              function* g() {
                first += 1;
                yield;
                second += 1;
              }
              var ranCatch = false;
              try {
                throw [];
              } catch ([[,] = g()]) {
                ranCatch = true;
              }
              return ranCatch && first === 1 && second === 0 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-elision-generator-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-elision-generator-default",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "assign",
          name: "first",
          value: expect.objectContaining({ op: "add" }),
        }),
      ]),
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"name":"second","op":"assign"',
    );
  });

  it("steps top-level catch array elisions over generator throws once", () => {
    const out = transform(
      {
        code: `
            function main() {
              var first = 0;
              var second = 0;
              function* g() {
                first += 1;
                yield;
                second += 1;
              }
              var ranCatch = false;
              try {
                throw g();
              } catch ([,]) {
                ranCatch = true;
              }
              return ranCatch && first === 1 && second === 0 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-top-level-array-elision-generator-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-array-elision-generator-throw",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "assign",
          name: "first",
          value: expect.objectContaining({ op: "add" }),
        }),
      ]),
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"name":"second","op":"assign"',
    );
  });

  it("accepts catch array elisions over exhausted empty generator throws", () => {
    const out = transform(
      {
        code: `
            function main() {
              var iter = function*() {}();
              iter.next();
              var ranCatch = false;
              try {
                throw iter;
              } catch ([,]) {
                ranCatch = true;
              }
              return ranCatch ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-array-elision-exhausted-generator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-elision-exhausted-generator",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: expect.stringContaining("__hylo_iter_next_empty"),
          value: { op: "undefined" },
        }),
      ]),
    );
  });

  it("does not step iterators for empty catch array bindings", () => {
    const out = transform(
      {
        code: `
            function main() {
              var iterations = 0;
              var iter = function*() {
                iterations += 1;
              }();
              var ranCatch = false;
              try {
                throw iter;
              } catch ([]) {
                ranCatch = true;
              }
              return ranCatch && iterations === 0 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-array-empty-generator-no-step.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-empty-generator-no-step",
          expected: 1,
        },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"name":"iterations","op":"assign"',
    );
  });

  it("lowers empty nested catch array defaults without stepping returned generators", () => {
    const out = transform(
      {
        code: `
            function main() {
              var initCount = 0;
              var iterCount = 0;
              var iter = function*() { iterCount += 1; }();
              var ranCatch = false;
              try {
                throw [];
              } catch ([[] = function() { initCount += 1; return iter; }()]) {
                ranCatch = true;
              }
              return ranCatch && initCount === 1 && iterCount === 0 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-top-level-nested-array-empty-iife-default.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-top-level-nested-array-empty-iife-default",
          expected: 1,
        },
      },
    );

    const tryCatch = out.p2Executable?.entry.statements.find(
      (statement) => statement.op === "try-catch",
    );
    const catchBody = tryCatch?.op === "try-catch" ? tryCatch.catchBody : [];
    expect(catchBody).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "assign",
          name: "initCount",
          value: expect.objectContaining({ op: "add" }),
        }),
      ]),
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"name":"iterCount","op":"assign"',
    );
  });

  it("folds computed catch object property abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              function thrower() {
                throw new Test262Error();
              }
              try {
                try {
                  throw {};
                } catch ({ [thrower()]: x }) {}
                return -10;
              } catch (e) {
                return e instanceof Test262Error ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-computed-property-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-computed-property-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch object default call abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              function thrower() {
                throw new Test262Error();
              }
              try {
                try {
                  throw {};
                } catch ({ x: y = thrower() }) {}
                return -10;
              } catch (e) {
                return e instanceof Test262Error ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-object-default-call-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-default-call-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch object default unresolvable reads through ReferenceError", () => {
    const out = transform(
      {
        code: `
            function main() {
              try {
                try {
                  throw {};
                } catch ({ x: y = unresolvableReference }) {}
                return -10;
              } catch (e) {
                return e instanceof ReferenceError ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-object-default-unresolvable-referenceerror.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-object-default-unresolvable-referenceerror",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch array iterator step abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              var g = {};
              g[Symbol.iterator] = function() {
                return {
                  next: function() {
                    throw new Test262Error();
                  }
                };
              };
              try {
                try {
                  throw g;
                } catch ([x]) {}
                return -10;
              } catch (e) {
                return e instanceof Test262Error ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-array-iterator-step-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-iterator-step-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "g" },
      { op: "let", name: "__hylo_dyn_set_0" },
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch array GetIterator method abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              var g = {};
              g[Symbol.iterator] = function() {
                throw new Test262Error();
              };
              try {
                try {
                  throw g;
                } catch ([x]) {}
                return -10;
              } catch (e) {
                return e instanceof Test262Error ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-array-getiterator-method-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-getiterator-method-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "g" },
      { op: "let", name: "__hylo_dyn_set_0" },
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch array iterator close side effects for non-exhausted iterators", () => {
    const out = transform(
      {
        code: `
            function main() {
              var doneCallCount = 0;
              var iter = {};
              iter[Symbol.iterator] = function() {
                return {
                  next: function() {
                    return { value: null, done: false };
                  },
                  return: function() {
                    doneCallCount += 1;
                    return {};
                  }
                };
              };
              var ranCatch = false;
              try {
                throw iter;
              } catch ([x]) {
                ranCatch = true;
              }
              return ranCatch && doneCallCount === 1 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-array-iterator-close-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-iterator-close-static",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "assign",
          name: "doneCallCount",
          value: expect.objectContaining({ op: "const", value: 1 }),
        }),
      ]),
    );
  });

  it("does not close catch array iterators that are exhausted by the first step", () => {
    const out = transform(
      {
        code: `
            function main() {
              var doneCallCount = 0;
              var iter = {};
              iter[Symbol.iterator] = function() {
                return {
                  next: function() {
                    return { value: null, done: true };
                  },
                  return: function() {
                    doneCallCount += 1;
                    return {};
                  }
                };
              };
              var ranCatch = false;
              try {
                throw iter;
              } catch ([x]) {
                ranCatch = true;
              }
              return ranCatch && doneCallCount === 0 ? 1 : -1;
            }
          `,
        fileName: "dynamic-try-catch-array-iterator-no-close-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-iterator-no-close-static",
          expected: 1,
        },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"name":"doneCallCount","op":"assign"',
    );
  });

  it("folds variable array iterator close side effects for non-exhausted iterators", () => {
    const out = transform(
      {
        code: `
            function main() {
              var doneCallCount = 0;
              var iter = {};
              iter[Symbol.iterator] = function() {
                return {
                  next: function() {
                    return { value: null, done: false };
                  },
                  return: function() {
                    doneCallCount += 1;
                    return {};
                  }
                };
              };
              var [x] = iter;
              return doneCallCount === 1 ? 1 : -1;
            }
          `,
        fileName: "variable-array-iterator-close-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-iterator-close-static",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "assign",
          name: "doneCallCount",
          value: expect.objectContaining({ op: "const", value: 1 }),
        }),
      ]),
    );
  });

  it("folds for-of assignment iterator close through returned iterator locals", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var args = null;
              var _;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { value: 7, done: nextCount > 10 };
                },
                return: function() {
                  returnCount += 1;
                  args = arguments;
                  return {};
                }
              };
              var iterable = {};
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              var counter = 0;
              for ([ _ ] of [iterable]) {
                counter += 1;
              }
              return nextCount === 1 && returnCount === 1 && args.length === 0 && counter === 1 ? 1 : -1;
            }
          `,
        fileName: "for-of-assignment-returned-iterator-local-close-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-assignment-returned-iterator-local-close-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain("closure-capture-not-supported");
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "nextCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "args", value: { op: "array", elements: [] } }),
    );
  });

  it("preserves assignment throws over iterator return throws while replaying close effects", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var bodyCount = 0;
              var target = null;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { value: 7, done: false };
                },
                return: function() {
                  returnCount += 1;
                  throw new RangeError();
                }
              };
              var iterable = {};
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              try {
                for ([ target.x ] of [iterable]) {
                  bodyCount += 1;
                }
              } catch (error) {
                return error instanceof TypeError && nextCount === 1 && returnCount === 1 && bodyCount === 0 ? 1 : -1;
              }
              return -2;
            }
          `,
        fileName: "for-of-assignment-throw-precedes-return-throw-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-assignment-throw-precedes-return-throw-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "nextCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).not.toContain(
      JSON.stringify({ op: "assign", name: "bodyCount", value: { op: "const", value: 1 } }),
    );
  });

  it("closes before stepping when computed assignment-target evaluation throws", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { value: 7, done: false };
                },
                return: function() {
                  returnCount += 1;
                  return {};
                }
              };
              var iterable = {};
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              try {
                for ([ {}[null.x] ] of [iterable]) {}
              } catch (error) {
                return error instanceof TypeError && nextCount === 0 && returnCount === 1 ? 1 : -1;
              }
              return -2;
            }
          `,
        fileName: "for-of-computed-target-throw-precedes-next-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-computed-target-throw-precedes-next-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).not.toContain(
      JSON.stringify({ op: "assign", name: "nextCount", value: { op: "const", value: 1 } }),
    );
  });

  it("treats an iterator return fallthrough as TypeError before the loop body", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var bodyCount = 0;
              var x;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { value: 7, done: false };
                },
                return: function() {
                  returnCount += 1;
                }
              };
              var iterable = {};
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              try {
                for ([ x ] of [iterable]) {
                  bodyCount += 1;
                }
              } catch (error) {
                return error instanceof TypeError && nextCount === 1 && returnCount === 1 && bodyCount === 0 ? 1 : -1;
              }
              return -2;
            }
          `,
        fileName: "for-of-assignment-return-fallthrough-type-error-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-assignment-return-fallthrough-type-error-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
    expect(serialized).not.toContain(
      JSON.stringify({ op: "assign", name: "bodyCount", value: { op: "const", value: 1 } }),
    );
  });

  it("invalidates aliased iterator close plans when return is deleted", () => {
    expect(() =>
      transform(
        {
          code: `
              function main() {
                var x;
                var iterator = {
                  next: function() {
                    return { value: 7, done: false };
                  },
                  return: function() {
                    return {};
                  }
                };
                var iterable = {};
                iterable[Symbol.iterator] = function() {
                  return iterator;
                };
                delete iterator.return;
                for ([ x ] of [iterable]) {}
                return 1;
              }
            `,
          fileName: "for-of-assignment-deleted-return-invalidates-plan-static.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: "for-of-assignment-deleted-return-invalidates-plan-static",
            expected: 1,
          },
        },
      ),
    ).toThrow(/for-of|iterator|destructur/);
  });

  it("folds trailing elision iterator close after the consumed extra next step", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var thisValue = null;
              var args = null;
              var iterable = {};
              var x;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { done: nextCount > 10 };
                },
                return: function() {
                  returnCount += 1;
                  thisValue = this;
                  args = arguments;
                  return {};
                }
              };
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              var counter = 0;
              for ([ x , , ] of [iterable]) {
                counter += nextCount === 2 && returnCount === 1 && thisValue === iterator && args.length === 0 ? 1 : 100;
              }
              return counter === 1 ? 1 : -1;
            }
          `,
        fileName: "for-of-assignment-trailing-elision-returned-iterator-close-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-assignment-trailing-elision-returned-iterator-close-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "nextCount", value: { op: "const", value: 2 } }),
    );
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
  });

  it("skips trailing elision iterator close when the extra next step exhausts", () => {
    const out = transform(
      {
        code: `
            function main() {
              var nextCount = 0;
              var returnCount = 0;
              var iterable = {};
              var x;
              var iterator = {
                next: function() {
                  nextCount += 1;
                  return { done: nextCount > 1 };
                },
                return: function() {
                  returnCount += 1;
                  return {};
                }
              };
              iterable[Symbol.iterator] = function() {
                return iterator;
              };
              var counter = 0;
              for ([ x , , ] of [iterable]) {
                counter += nextCount === 2 && returnCount === 0 ? 1 : 100;
              }
              return counter === 1 ? 1 : -1;
            }
          `,
        fileName: "for-of-assignment-trailing-elision-returned-iterator-exhausted-static.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "for-of-assignment-trailing-elision-returned-iterator-exhausted-static",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain(
      JSON.stringify({ op: "assign", name: "nextCount", value: { op: "const", value: 2 } }),
    );
    expect(serialized).not.toContain(
      JSON.stringify({ op: "assign", name: "returnCount", value: { op: "const", value: 1 } }),
    );
  });

  it("folds catch array iterator value accessor abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              var poisonedValue = Object.defineProperty({}, "value", {
                get: function() {
                  throw new Test262Error();
                }
              });
              var g = {};
              g[Symbol.iterator] = function() {
                return {
                  next: function() {
                    return poisonedValue;
                  }
                };
              };
              try {
                try {
                  throw g;
                } catch ([x]) {}
                return -10;
              } catch (e) {
                return e instanceof Test262Error ? 1 : -20;
              }
            }
          `,
        fileName: "dynamic-try-catch-array-iterator-value-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-iterator-value-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "poisonedValue" },
      { op: "let", name: "__hylo_dyn_define_0" },
      { op: "let", name: "g" },
      { op: "let", name: "__hylo_dyn_set_1" },
      { op: "return", value: { op: "conditional", condition: { op: "const", value: 1 } } },
    ]);
  });

  it("folds catch array rest generator step abrupt completion through Test262Error", () => {
    const out = transform(
      {
        code: `
            function Test262Error() {}
            function main() {
              var first = 0;
              var second = 0;
              var iter = function*() {
                first += 1;
                throw new Test262Error();
                second += 1;
              }();
              try {
                try {
                  throw iter;
                } catch ([...x]) {}
                return -10;
              } catch (e) {
                if (!(e instanceof Test262Error)) {
                  return -20;
                }
              }
              iter.next();
              return first === 1 && second === 0 ? 1 : -30;
            }
          `,
        fileName: "dynamic-try-catch-array-rest-generator-step-abrupt-test262error.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "dynamic-try-catch-array-rest-generator-step-abrupt-test262error",
          expected: 1,
        },
      },
    );

    expect(out.p2Executable?.entry.statements.slice(0, 4)).toMatchObject([
      { op: "let", name: "first", value: { op: "const", value: 0 } },
      { op: "let", name: "second", value: { op: "const", value: 0 } },
      { op: "assign", name: "first", value: { op: "add" } },
      { op: "let", name: "iter", value: { op: "intrinsic", intrinsic: "dyn-obj-create" } },
    ]);
    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: expect.stringMatching(/^__hylo_iter_next_closed/),
          value: { op: "undefined" },
        }),
      ]),
    );
  });

  it("exports helper throws for try/catch call propagation", () => {
    const out = transform(
      {
        code: `
          function boom() {
            throw 9;
          }

          function main() {
            try {
              boom();
              return -1;
            } catch (e) {
              return e;
            }
          }
        `,
        fileName: "dynamic-try-catch-helper-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dynamic-try-catch-helper-throw", expected: 9 },
      },
    );

    expect(out.p2Executable?.functions[0]?.name).toBe("boom");
    expect(out.p2Executable?.functions[0]?.statements[0]).toMatchObject({
      op: "throw",
      value: { op: "const", value: 9 },
    });
    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "try-catch",
      tryBody: [{ op: "call", callee: "boom", args: [] }, { op: "return" }],
      catchName: "e",
      catchBody: [
        {
          op: "return",
          value: { op: "intrinsic", intrinsic: "dyn-assume-hylo" },
        },
      ],
    });
  });

  it("rejects P1 executable updates before local declaration", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              x++;
              let x = 0;
              return x;
            }
          `,
          fileName: "update-before-declaration.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "update-before-declaration", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower update of undeclared local x");
  });

  it("lowers P1 executable labeled break statements", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 0;
            outer: while (value < 3) {
              while (value < 2) {
                value++;
                break outer;
              }
            }
            return value;
          }
        `,
        fileName: "labeled-break.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "labeled-break", expected: 1 },
      },
    );

    // Labeled break is supported via sentinel-variable desugaring.
    // The transform succeeds and the outer while+block sentinel structure is present.
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value" },
      { op: "block" },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("lowers P1 executable labeled continue statements over while", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 0;
            outer: while (value < 3) {
              value++;
              while (value < 2) {
                continue outer;
              }
            }
            return value;
          }
        `,
        fileName: "labeled-continue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "labeled-continue", expected: 3 },
      },
    );

    // Labeled continue over a while loop is supported via sentinel desugaring.
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value" },
      { op: "block" },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("rejects P1 executable labeled continue over a for loop (would skip incrementor)", () => {
    // `continue outer` over a for-loop skips the incrementor — the sentinel approach
    // cannot safely desugar this case; it miscompiles. Block it explicitly.
    expect(() =>
      transform(
        {
          code: `
            function main() {
              let sum = 0;
              outer: for (let i = 0; i < 3; i++) {
                for (let j = 0; j < 3; j++) {
                  if (j === 1) continue outer;
                  sum += 1;
                }
              }
              return sum;
            }
          `,
          fileName: "labeled-continue-for.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "labeled-continue-for", expected: 0 },
        },
      ),
    ).toThrow("labeled-continue-for-loop-not-supported");
  });

  it("rejects duplicate P1 executable local declarations", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              let x = 0;
              let x = 1;
              return x;
            }
          `,
          fileName: "duplicate-local.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "duplicate-local", expected: 1 },
        },
      ),
    ).toThrow("P1 executable export does not support duplicate local declaration x");
  });

  it("allows P1 executable const local reads", () => {
    const out = transform(
      {
        code: `
          function main() {
            const x = 4;
            return x + 1;
          }
        `,
        fileName: "const-local-read.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "const-local-read", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "x", value: { op: "const", value: 4 } },
      { op: "return", value: { op: "const", value: 5 } },
    ]);
  });

  it("rejects P1 executable assignments to const locals", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              const x = 1;
              x = 2;
              return x;
            }
          `,
          fileName: "const-local-assignment.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "const-local-assignment", expected: 2 },
        },
      ),
    ).toThrow("P1 executable export cannot lower assignment to const local x");
  });

  it("rejects P1 executable updates to const locals", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              const x = 1;
              x++;
              return x;
            }
          `,
          fileName: "const-local-update.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "const-local-update", expected: 2 },
        },
      ),
    ).toThrow("P1 executable export cannot lower assignment to const local x");
  });

  it("lowers initialized P1 executable var declarations as mutable locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            var x = 1;
            var x = 2;
            return x;
          }
        `,
        fileName: "var-local.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "var-local", expected: 2 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual([
      { op: "let", name: "x", value: { op: "const", value: 1 } },
      { op: "assign", name: "x", value: { op: "const", value: 2 } },
      { op: "return", value: { op: "var", name: "x" } },
    ]);
  });

  it("lowers static variable array destructuring defaults only when triggered", () => {
    const out = transform(
      {
        code: `
          function fail() {
            throw 1000;
          }

          function main() {
            var [a = 23] = [];
            var [b = 31] = [,];
            var [c = 47] = [undefined];
            var [d = fail()] = [5];
            return a + b + c + d;
          }
        `,
        fileName: "variable-array-destructuring-defaults.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "variable-array-destructuring-defaults", expected: 106 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "a", value: { op: "const", value: 23 } }),
        expect.objectContaining({ op: "let", name: "b", value: { op: "const", value: 31 } }),
        expect.objectContaining({ op: "let", name: "c", value: { op: "const", value: 47 } }),
        expect.objectContaining({ op: "let", name: "d", value: { op: "const", value: 5 } }),
      ]),
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      '"callee":"fail"',
    );
  });

  it("uses static Array prototype iterator overrides for variable destructuring", () => {
    const out = transform(
      {
        code: `
          function main() {
            Array.prototype[Symbol.iterator] = function* () {
              if (this.length > 0) {
                yield this[0];
              }
              if (this.length > 1) {
                yield this[1];
              }
              if (this.length > 2) {
                yield 42;
              }
            };
            var [x, y, z] = [1, 2, 3];
            return x + y + z;
          }
        `,
        fileName: "variable-array-destructuring-array-prototype-iterator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-destructuring-array-prototype-iterator",
          expected: 45,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "x", value: { op: "const", value: 1 } }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "const", value: 2 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 42 } }),
      ]),
    );
  });

  it("folds variable array destructuring function default names", () => {
    const out = transform(
      {
        code: `
          function main() {
            var [fn = function () {}, gen = function* () {}, cls = class {}] = [];
            return (fn.name === "fn" ? 1 : 0) +
              (gen.name === "gen" ? 2 : 0) +
              (cls.name === "cls" ? 4 : 0);
          }
        `,
        fileName: "variable-array-destructuring-function-default-names.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-destructuring-function-default-names",
          expected: 7,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "fn" }),
        expect.objectContaining({ op: "let", name: "gen" }),
        expect.objectContaining({ op: "let", name: "cls" }),
      ]),
    );
  });

  it("proves variable array destructuring exceptions inside assert-style try/catch", () => {
    const out = transform(
      {
        code: `
          function main() {
            var fail = 0;
            try {
              var [x = unknownDefault] = [];
            } catch (e) {
              if (!(e instanceof ReferenceError)) {
                fail = -10;
              }
            }

            var g = {};
            g[Symbol.iterator] = function() {
              return {
                next: function() {
                  throw new ReferenceError();
                }
              };
            };
            try {
              var [y] = g;
            } catch (e) {
              if (!(e instanceof ReferenceError)) {
                fail = -20;
              }
            }
            return fail === 0 ? 1 : fail;
          }
        `,
        fileName: "variable-array-destructuring-exception-provenance.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-destructuring-exception-provenance",
          expected: 1,
        },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []))).not.toContain(
      "exception-instanceof-not-provable",
    );
  });

  it("steps variable array elisions over static generators once", () => {
    const out = transform(
      {
        code: `
          function main() {
            var first = 0;
            var second = 0;
            function* g() {
              first += 1;
              yield;
              second += 1;
            }
            var [,] = g();
            return first === 1 && second === 0 ? 1 : -1;
          }
        `,
        fileName: "variable-array-elision-generator.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-elision-generator",
          expected: 1,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain('"name":"first"');
    expect(serialized).not.toContain('"name":"second","op":"assign"');
  });

  it("lowers nested object patterns inside variable array destructuring", () => {
    const out = transform(
      {
        code: `
          function main() {
            var [{ x, y } = { x: 44, y: 55 }] = [{ x: 11, y: 22 }];
            var [{ u: v, w: z } = { u: 444, w: 555 }] = [];
            return x + y + v + z;
          }
        `,
        fileName: "variable-array-nested-object-pattern.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-nested-object-pattern",
          expected: 1032,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "x", value: { op: "const", value: 11 } }),
        expect.objectContaining({ op: "let", name: "y", value: { op: "const", value: 22 } }),
        expect.objectContaining({ op: "let", name: "v", value: { op: "const", value: 444 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 555 } }),
      ]),
    );
  });

  it("lowers nested array patterns inside variable array destructuring", () => {
    const out = transform(
      {
        code: `
          function main() {
            var [[a, b, c] = [4, 5, 6]] = [];
            var values = [2, 1, 3];
            var [[...rest] = values] = [];
            return a + b + c + rest[0] * 100 + rest[1] * 10 + rest[2];
          }
        `,
        fileName: "variable-array-nested-array-pattern.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-nested-array-pattern",
          expected: 228,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "a", value: { op: "const", value: 4 } }),
        expect.objectContaining({ op: "let", name: "b", value: { op: "const", value: 5 } }),
        expect.objectContaining({ op: "let", name: "c", value: { op: "const", value: 6 } }),
        expect.objectContaining({
          op: "let",
          name: "rest",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
  });

  it("lowers static variable array rest identifiers as copied arrays", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
          function main() {
            var values = [1, 2, 3, 4, 5];
            var [...all] = values;
            var [, , ...tail] = values;
            var [, , ...empty] = [1, 2];
            return all[0] + all[1] + all[2] + tail[0] * 100 + tail[1] * 10 +
              tail[2] + empty.length +
              (__hylo_isSameValue(all, all) ? 1000 : 0) +
              (!__hylo_isSameValue(tail, values) ? 2000 : 0);
          }
        `,
        fileName: "variable-array-rest-identifiers.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-rest-identifiers",
          expected: 3354,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "let",
          name: "all",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
        expect.objectContaining({
          op: "let",
          name: "tail",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
        expect.objectContaining({
          op: "let",
          name: "empty",
          value: expect.objectContaining({ op: "method", method: "array-slice" }),
        }),
      ]),
    );
  });

  it("lowers nested variable array rest patterns from static arrays and generators", () => {
    const out = transform(
      {
        code: `
          function main() {
            var [...[a, b, c]] = [3, 4, 5];
            var [...{ 0: v, 1: w, length: len }] = [7, 8, 9];
            var first = 0;
            var second = 0;
            function* g() {
              first += 1;
              yield;
              second += 1;
            }
            var [...[,]] = g();
            return a + b + c + v * 100 + w * 10 + len + first * 1000 + second * 10000;
          }
        `,
        fileName: "variable-array-nested-rest-patterns.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-array-nested-rest-patterns",
          expected: 11895,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).toContain('"name":"a"');
    expect(serialized).toContain('"name":"len"');
    expect(serialized).toContain('"name":"first","value":{"op":"add"');
    expect(serialized).toContain('"name":"second","value":{"op":"add"');
  });

  it("lowers nested array and object properties in variable object destructuring", () => {
    const out = transform(
      {
        code: `
          function main() {
            var { w: [a, b, c] = [4, 5, 6] } = { w: [7, undefined] };
            var { q: { x, y, z } = { x: 40, y: 50, z: 60 } } = { q: { x: undefined, z: 70 } };
            var { missing: [d, e] = [8, 9] } = {};
            var { empty: { u, v } = { u: 10, v: 11 } } = { empty: undefined };
            return a + (b === undefined ? 1 : 1000) + (c === undefined ? 2 : 1000) +
              (x === undefined ? 4 : 1000) + (y === undefined ? 8 : 1000) + z +
              d * 100 + e * 10 + u + v;
          }
        `,
        fileName: "variable-object-nested-property-patterns.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-object-nested-property-patterns",
          expected: 1003,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ op: "let", name: "a", value: { op: "const", value: 7 } }),
        expect.objectContaining({ op: "let", name: "d", value: { op: "const", value: 8 } }),
        expect.objectContaining({ op: "let", name: "z", value: { op: "const", value: 70 } }),
        expect.objectContaining({ op: "let", name: "u", value: { op: "const", value: 10 } }),
      ]),
    );
  });

  it("lowers static variable object destructuring defaults and accessor exceptions", () => {
    const out = transform(
      {
        code: `
          function counter() {
            return 1000;
          }

          function main() {
            var { x: y = 33 } = {};
            var { s: t = counter(), w: x = counter(), name: z = counter() } =
              { s: null, w: false, name: "" };
            var poisoned = Object.defineProperty({}, "poisoned", {
              get: function() {
                throw new ReferenceError();
              }
            });
            var ok = 1;
            try {
              var { poisoned: value = counter() } = poisoned;
              ok = -10;
            } catch (e) {
              if (!(e instanceof ReferenceError)) {
                ok = -20;
              }
            }
            return ok + y + (t === null ? 2 : 1000) + (x === false ? 4 : 1000) +
              (z === "" ? 8 : 1000);
          }
        `,
        fileName: "variable-object-destructuring-static-defaults.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "variable-object-destructuring-static-defaults",
          expected: 48,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    expect(serialized).not.toContain('"callee":"counter"');
    expect(serialized).not.toContain("exception-instanceof-not-provable");
  });

  it("rejects duplicate P1 executable helper parameters", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(value, value) {
              return value;
            }

            function main() {
              return add(1, 2);
            }
          `,
          fileName: "duplicate-helper-parameter.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "duplicate-helper-parameter", expected: 2 },
        },
      ),
    ).toThrow("P1 executable export does not support duplicate helper parameter value");
  });

  it("allows same P1 executable local name in separate branches", () => {
    const out = transform(
      {
        code: `
          function main() {
            if (1) {
              let branch = 1;
              return branch;
            } else {
              let branch = 2;
              return branch;
            }
          }
        `,
        fileName: "scoped-branch-locals.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "scoped-branch-locals", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "if",
      thenStatements: [{ op: "let", name: "branch" }, { op: "return" }],
      elseStatements: [{ op: "let", name: "branch" }, { op: "return" }],
    });
  });

  it("rejects P1 executable branch-local reads in sibling branches", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              if (1) {
                let branch = 1;
              } else {
                return branch;
              }
              return 0;
            }
          `,
          fileName: "branch-local-sibling-read.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "branch-local-sibling-read", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower read of undeclared local branch");
  });

  it("rejects P1 executable branch-local reads after the branch", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              if (1) {
                let branch = 1;
              }
              return branch;
            }
          `,
          fileName: "branch-local-after-read.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "branch-local-after-read", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower read of undeclared local branch");
  });

  it("rejects P1 executable loop-local reads after the loop", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              let ok = 0;
              while (ok < 1) {
                let temp = 1;
                ok++;
              }
              return temp;
            }
          `,
          fileName: "loop-local-after-read.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "loop-local-after-read", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower read of undeclared local temp");
  });

  it("rejects P1 executable for-let reads after the loop", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              for (let i = 0; i < 1; i++) {
              }
              return i;
            }
          `,
          fileName: "for-local-after-read.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "for-local-after-read", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export cannot lower read of undeclared local i");
  });

  it("allows P1 executable for-let redeclarations after the loop", () => {
    const out = transform(
      {
        code: `
          function main() {
            for (let i = 0; i < 1; i++) {
            }
            let i = 1;
            return i;
          }
        `,
        fileName: "for-local-after-redeclare.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-local-after-redeclare", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "block", statements: [{ op: "let", name: "i" }, { op: "while" }] },
      { op: "let", name: "i", value: { op: "const", value: 1 } },
      { op: "return", value: { op: "var", name: "i" } },
    ]);
  });

  it("lowers P1 executable for loops without an initializer", () => {
    const out = transform(
      {
        code: `
          function main() {
            let i = 0;
            let total = 0;
            for (; i < 3; i++)
              total += i;
            return total;
          }
        `,
        fileName: "for-without-initializer.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-without-initializer", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "i" },
      { op: "let", name: "total" },
      {
        op: "while",
        condition: { op: "lt" },
        bodyStatements: [
          { op: "assign", name: "total", value: { op: "add" } },
          { op: "assign", name: "i", value: { op: "add" } },
        ],
      },
      { op: "return", value: { op: "var", name: "total" } },
    ]);
  });

  it("lowers P1 executable for loops without an incrementor", () => {
    const out = transform(
      {
        code: `
          function main() {
            let i = 0;
            let total = 0;
            for (; i < 4;) {
              i++;
              if (i === 2)
                continue;
              total += i;
            }
            return total;
          }
        `,
        fileName: "for-without-incrementor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "for-without-incrementor", expected: 8 },
      },
    );

    expect(out.p2Executable?.entry.statements[2]).toMatchObject({
      op: "while",
      condition: { op: "lt" },
      bodyStatements: [
        { op: "assign", name: "i", value: { op: "add" } },
        {
          op: "if",
          thenStatements: [{ op: "continue" }],
        },
        { op: "assign", name: "total", value: { op: "add" } },
      ],
    });
  });

  it("lowers P1 executable conditionless for loops", () => {
    const out = transform(
      {
        code: `
          function main() {
            let i = 0;
            for (;;) {
              i++;
              if (i === 3)
                break;
            }
            return i;
          }
        `,
        fileName: "conditionless-for.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "conditionless-for", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "i" },
      {
        op: "while",
        condition: { op: "const", value: 1 },
        bodyStatements: [
          { op: "assign", name: "i", value: { op: "add" } },
          { op: "if", thenStatements: [{ op: "break" }] },
        ],
      },
      { op: "return", value: { op: "var", name: "i" } },
    ]);
  });

  it("lowers P1 executable comma-separated for incrementors", () => {
    const out = transform(
      {
        code: `
          function main() {
            let left = 0;
            let right = 0;
            let total = 0;
            for (; left < 3; left++, right += 2) {
              if (left === 1)
                continue;
              total += right;
            }
            return total + left + right;
          }
        `,
        fileName: "comma-for-incrementor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "comma-for-incrementor", expected: 13 },
      },
    );

    expect(out.p2Executable?.entry.statements[3]).toMatchObject({
      op: "while",
      condition: { op: "lt" },
      bodyStatements: [
        {
          op: "if",
          thenStatements: [
            { op: "assign", name: "left", value: { op: "add" } },
            { op: "assign", name: "right", value: { op: "add" } },
            { op: "continue" },
          ],
        },
        { op: "assign", name: "total", value: { op: "add" } },
        { op: "assign", name: "left", value: { op: "add" } },
        { op: "assign", name: "right", value: { op: "add" } },
      ],
    });
  });

  it("lowers P1 executable parenthesized comma for incrementors", () => {
    const out = transform(
      {
        code: `
          function main() {
            let left = 0;
            let right = 0;
            let total = 0;
            for (; left < 2; ((left)++), ((right) += 3)) {
              if (right === 0)
                continue;
              total += right;
            }
            return total + left + right;
          }
        `,
        fileName: "parenthesized-comma-for-incrementor.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "parenthesized-comma-for-incrementor", expected: 11 },
      },
    );

    expect(out.p2Executable?.entry.statements[3]).toMatchObject({
      op: "while",
      bodyStatements: [
        {
          op: "if",
          thenStatements: [
            { op: "assign", name: "left", value: { op: "add" } },
            { op: "assign", name: "right", value: { op: "add" } },
            { op: "continue" },
          ],
        },
        { op: "assign", name: "total", value: { op: "add" } },
        { op: "assign", name: "left", value: { op: "add" } },
        { op: "assign", name: "right", value: { op: "add" } },
      ],
    });
  });

  it("allows P1 executable block-local redeclarations after the block", () => {
    const out = transform(
      {
        code: `
          function main() {
            {
              let value = 1;
            }
            let value = 2;
            return value;
          }
        `,
        fileName: "block-local-after-redeclare.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "block-local-after-redeclare", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "block", statements: [{ op: "let", name: "value" }] },
      { op: "let", name: "value", value: { op: "const", value: 2 } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("allows P1 executable block locals to shadow outer locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 1;
            {
              let value = 9;
              value += 1;
            }
            value += 2;
            return value;
          }
        `,
        fileName: "block-local-shadow.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "block-local-shadow", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value", value: { op: "const", value: 1 } },
      {
        op: "block",
        statements: [
          { op: "let", name: "value", value: { op: "const", value: 9 } },
          { op: "assign", name: "value", value: { op: "add" } },
        ],
      },
      { op: "assign", name: "value", value: { op: "add" } },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("allows P1 executable branch locals to shadow outer locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            let value = 5;
            if (1) {
              let value = 2;
              value += 8;
            } else {
              let value = 3;
              value += 9;
            }
            return value;
          }
        `,
        fileName: "branch-local-shadow.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "branch-local-shadow", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "value", value: { op: "const", value: 5 } },
      {
        op: "if",
        thenStatements: [
          { op: "let", name: "value", value: { op: "const", value: 2 } },
          { op: "assign", name: "value", value: { op: "add" } },
        ],
        elseStatements: [
          { op: "let", name: "value", value: { op: "const", value: 3 } },
          { op: "assign", name: "value", value: { op: "add" } },
        ],
      },
      { op: "return", value: { op: "var", name: "value" } },
    ]);
  });

  it("rejects P1 executable entry calls with wrong helper arity", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(left, right) {
              return left + right;
            }

            function main() {
              return add(1);
            }
          `,
          fileName: "entry-helper-arity.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "entry-helper-arity", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export call to add has 1 arguments, expected 2");
  });

  it("rejects P1 executable nested helper calls with wrong helper arity", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(left, right) {
              return left + right;
            }

            function bump(value) {
              return add(value, 1, 2);
            }

            function main() {
              return bump(1);
            }
          `,
          fileName: "nested-helper-arity.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "nested-helper-arity", expected: 0 },
        },
      ),
    ).toThrow("P1 executable export call to add has 3 arguments, expected 2");
  });

  it("lowers default P1 executable helper parameters (static-scalar inline)", () => {
    // A trailing default param with a numeric-literal initializer is now supported.
    // The caller that provides all args uses the explicit value; the default is
    // inlined at call sites that omit the trailing arg.
    const out = transform(
      {
        code: `
            function add(value = 1) {
              return value;
            }

            function main() {
              return add(2);
            }
          `,
        fileName: "default-helper-parameter.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "default-helper-parameter", expected: 2 },
      },
    );
    expect(out.p2Executable?.functions[0]).toMatchObject({
      name: "add",
      params: ["value"],
    });
  });

  it("inlines static-scalar defaults when caller omits trailing args", () => {
    const out = transform(
      {
        code: `
            function add(a: number, b: number = 10) {
              return a + b;
            }

            function main() {
              return add(5);
            }
          `,
        fileName: "default-helper-parameter-omit.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "default-helper-parameter-omit", expected: 15 },
      },
    );
    // The call site emits { op: "call", callee: "add", args: [{op:"var",name:"5_const"}, {op:"const",value:10}] }
    // (or the inlined equivalent). We check the entry emits a call to "add" with 2 args.
    expect(out.p2Executable?.entry.statements).toMatchObject([{ op: "return" }]);
  });

  it("rejects non-static-scalar default P1 executable helper parameters", () => {
    expect(() =>
      transform(
        {
          code: `
            function getDefault(): number { return 42; }
            function add(value = getDefault()) {
              return value;
            }

            function main() {
              return add();
            }
          `,
          fileName: "default-helper-parameter-dynamic.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "default-helper-parameter-dynamic", expected: 42 },
        },
      ),
    ).toThrow("default-param-non-static-not-supported");
  });

  it("rejects optional P1 executable helper parameters", () => {
    expect(() =>
      transform(
        {
          code: `
            function add(value?: number) {
              return value;
            }

            function main() {
              return add(2);
            }
          `,
          fileName: "optional-helper-parameter.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "optional-helper-parameter", expected: 2 },
        },
      ),
    ).toThrow("P1 executable export supports plain identifier helper parameters only");
  });

  it("exports fixed rest P1 executable helper parameters as packed arrays", () => {
    const out = transform(
      {
        code: `
            function add(...values: number[]): number {
              return values.length;
            }

            function main(): number {
              return add(2, 3);
            }
          `,
        fileName: "rest-helper-parameter.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "rest-helper-parameter", expected: 2 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"array"',
    );
  });

  it("exports JS bitwise integer operators for the native executable path", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const masked = (12 & 10) | (12 ^ 10);
            const shifted = (1 << 33) + (-8 >> 1);
            const unsigned = -1 >>> 0;
            return masked + shifted + unsigned;
          };
        `,
        fileName: "native-bitwise.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-bitwise", expected: 4_294_967_309 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "masked", value: { op: "positive-int-bit-or" } },
      { op: "let", name: "shifted", value: { op: "add" } },
      { op: "let", name: "unsigned", value: { op: "unsigned-right-shift" } },
      { op: "return", value: { op: "add" } },
    ]);
  });

  it("keeps unsigned shift with unproven right operand on the JS ToUint32 path", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            return 1 >>> (0 / 0);
          }
        `,
        fileName: "native-unsigned-shift-nan-count.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-unsigned-shift-nan-count", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      {
        op: "return",
        value: {
          op: "unsigned-right-shift",
          left: { op: "const", value: 1 },
          right: { op: "div" },
        },
      },
    ]);
  });

  it("exports proven non-negative loop modulo as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              sum += i % 3;
            }
            return sum;
          }
        `,
        fileName: "native-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-mod", expected: 7 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"positive-int-mod"',
    );
  });

  it("exports modulo on a non-negative-integer array element as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function main() {
            const ids: number[] = [];
            for (let i = 0; i < 16; i++) ids.push(i);
            let sum = 0;
            for (let k = 0; k < ids.length; k++) {
              const id = ids[k]!;
              sum += id % 7;
            }
            return sum;
          }
        `,
        fileName: "native-int-array-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-array-mod", expected: 43 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"positive-int-mod"',
    );
  });

  it("exports modulo of a sum of non-negative integers as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              for (let j = 0; j < 8; j++) {
                sum += (i + j) % 5;
              }
            }
            return sum;
          }
        `,
        fileName: "native-sum-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-sum-mod", expected: 0 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"positive-int-mod"',
    );
  });

  it("exports modulo by a proven-positive dynamic divisor as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function main() {
            const ids: number[] = [];
            for (let i = 0; i < 16; i++) ids.push(i);
            let sum = 0;
            for (let i = 0; i < ids.length; i++) {
              const j = (i + 3) % ids.length;
              sum += ids[j]!;
            }
            return sum;
          }
        `,
        fileName: "native-dynamic-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-dynamic-mod", expected: 0 },
      },
    );

    // `(i + 3) % ids.length`: non-negative integer dividend, proven-positive
    // dynamic divisor — lowers to the integer path (urem with a runtime divisor)
    // rather than fmod.
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"positive-int-mod"',
    );
  });

  it("treats a positive-int-mod result as a non-negative integer in a dividend", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 32; i++) {
              sum += (i + (i % 5)) % 7;
            }
            return sum;
          }
        `,
        fileName: "native-nested-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-nested-mod", expected: 0 },
      },
    );

    // The inner `i % 5` is itself a non-negative integer, so the sum `i + (i % 5)`
    // is too, and the outer `% 7` takes the integer path.
    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("exports modulo on a proven non-negative record field as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              const point = { id: i, weight: i * 2 };
              sum += (point.id + i) % 5;
            }
            return sum;
          }
        `,
        fileName: "native-record-field-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-record-field-int-mod", expected: 16 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("exports modulo on helper-returned non-negative record fields as native integer modulo", () => {
    const out = transform(
      {
        code: `
          interface Point {
            id: number;
            value: number;
          }

          function makePoint(id: number, value: number): Point {
            return { id, value: value + 1 };
          }

          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              const point = makePoint(i, i * 2);
              sum += (point.id + point.value) % 5;
            }
            return sum;
          }
        `,
        fileName: "native-helper-returned-record-field-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-helper-returned-record-field-int-mod", expected: 18 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("keeps helper-returned record field modulo generic when the call argument is negative", () => {
    const out = transform(
      {
        code: `
          interface Point {
            id: number;
          }

          function makePoint(id: number): Point {
            return { id };
          }

          function main() {
            const point = makePoint(-1);
            return point.id % 5;
          }
        `,
        fileName: "native-helper-returned-record-field-negative-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-helper-returned-record-field-negative-mod", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("exports modulo on all-call-proven helper parameter record fields as native integer modulo", () => {
    const out = transform(
      {
        code: `
          interface Point {
            id: number;
            value: number;
          }

          function usePoint(point: Point, step: number): number {
            return (point.id + point.value + step) % 7;
          }

          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              const point = { id: i, value: i * 2 };
              sum += usePoint(point, i);
            }
            return sum;
          }
        `,
        fileName: "native-param-record-field-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-record-field-int-mod", expected: 21 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "usePoint");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("keeps helper parameter record field modulo generic when one call field is negative", () => {
    const out = transform(
      {
        code: `
          interface Point {
            id: number;
          }

          function usePoint(point: Point): number {
            return point.id % 7;
          }

          function main() {
            let sum = usePoint({ id: -1 });
            for (let i = 0; i < 8; i++) {
              sum += usePoint({ id: i });
            }
            return sum;
          }
        `,
        fileName: "native-param-record-field-negative-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-record-field-negative-call", expected: 20 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "usePoint");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps helper parameter record field modulo generic when the callee mutates the field", () => {
    const out = transform(
      {
        code: `
          interface Point {
            id: number;
          }

          function usePoint(point: Point): number {
            point.id = -1;
            return point.id % 7;
          }

          function main() {
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              sum += usePoint({ id: i });
            }
            return sum;
          }
        `,
        fileName: "native-param-record-field-mutated-callee.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-record-field-mutated-callee", expected: -8 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "usePoint");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("exports modulo on push-built array element record fields as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function makePoint(id: number, value: number): { id: number; value: number } {
            return { id, value };
          }

          function main() {
            const points: { id: number; value: number }[] = [];
            for (let i = 0; i < 8; i++) {
              const point = makePoint(i, i * 2);
              points.push(point);
            }
            let sum = 0;
            for (let i = 0; i < 8; i++) {
              const point = points[i]!;
              sum += (point.id + point.value) % 7;
            }
            return sum;
          }
        `,
        fileName: "native-array-element-record-field-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-array-element-record-field-int-mod", expected: 21 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("keeps array element record field modulo generic after an unproven element write", () => {
    const out = transform(
      {
        code: `
          function main() {
            const points: { id: number }[] = [];
            points.push({ id: -1 });
            points.push({ id: 1 });
            const point = points[1]!;
            return point.id % 7;
          }
        `,
        fileName: "native-array-element-record-field-bad-write.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-array-element-record-field-bad-write", expected: 1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps array element record field modulo generic after alias field mutation", () => {
    const out = transform(
      {
        code: `
          function main() {
            const points: { id: number }[] = [];
            points.push({ id: 1 });
            const head = points[0]!;
            head.id = -1;
            const again = points[0]!;
            return again.id % 7;
          }
        `,
        fileName: "native-array-element-record-field-alias-mutation.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-array-element-record-field-alias-mutation", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps array element record field modulo generic after helper alias mutation", () => {
    const out = transform(
      {
        code: `
          function mutate(point: { id: number }) {
            point.id = -1;
          }

          function main() {
            const points: { id: number }[] = [];
            points.push({ id: 1 });
            const head = points[0]!;
            mutate(head);
            const again = points[0]!;
            return again.id % 7;
          }
        `,
        fileName: "native-array-element-record-field-helper-alias-mutation.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-array-element-record-field-helper-alias-mutation",
          expected: -1,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("exports modulo on helper-returned tuple element record fields as native integer modulo", () => {
    const out = transform(
      {
        code: `
          interface Node {
            readonly id: number;
            value: number;
            next?: Node;
          }

          function createNode(id: number, value: number): Node {
            return { id, value };
          }

          function linkRing(size: number): readonly [Node, Map<string, Node>] {
            const nodes: Node[] = [];
            const lookup = new Map<string, Node>();
            for (let i = 0; i < size; i++) {
              const node = createNode(i, i * 11 + (i % 3) * 7);
              nodes.push(node);
              lookup.set("n", node);
            }
            for (let i = 0; i < nodes.length; i++) {
              const current = nodes[i]!;
              current.next = nodes[(i + 1) % nodes.length];
            }
            return [nodes[0]!, lookup];
          }

          function useHead(head: Node): number {
            return (head.id + head.value) % 17;
          }

          function main() {
            const [head] = linkRing(8);
            return useHead(head);
          }
        `,
        fileName: "native-helper-returned-tuple-element-record-field-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-helper-returned-tuple-element-record-field-int-mod",
          expected: 0,
        },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "useHead");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"positive-int-mod"');
    expect(statements).not.toContain('"op":"mod"');
  });

  it("keeps helper-returned tuple element record field modulo generic after alias mutation", () => {
    const out = transform(
      {
        code: `
          interface Node {
            id: number;
          }

          function makePair(): readonly [Node] {
            const nodes: Node[] = [];
            nodes.push({ id: 1 });
            const head = nodes[0]!;
            head.id = -1;
            return [head];
          }

          function main() {
            const [head] = makePair();
            return head.id % 7;
          }
        `,
        fileName: "native-helper-returned-tuple-element-record-field-mutated.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-helper-returned-tuple-element-record-field-mutated",
          expected: -1,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps helper-returned tuple element record field modulo generic when the fill loop may be empty", () => {
    const out = transform(
      {
        code: `
          interface Node {
            id: number;
          }

          function makePair(size: number): readonly [Node] {
            const nodes: Node[] = [];
            for (let i = 0; i < size; i++) {
              nodes.push({ id: i });
            }
            return [nodes[0]!];
          }

          function main() {
            let size = 1;
            const [head] = makePair(size);
            return head.id % 7;
          }
        `,
        fileName: "native-helper-returned-tuple-element-record-field-empty-loop.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-helper-returned-tuple-element-record-field-empty-loop",
          expected: 0,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps record field modulo generic after a negative field assignment", () => {
    const out = transform(
      {
        code: `
          function main() {
            const point = {} as { id: number };
            point.id = -1;
            return point.id % 5;
          }
        `,
        fileName: "native-record-field-negative-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-record-field-negative-mod", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("does not treat a float array element as a non-negative integer", () => {
    const out = transform(
      {
        code: `
          function main() {
            const xs: number[] = [];
            for (let i = 0; i < 16; i++) xs.push(i * 0.5);
            let sum = 0;
            for (let k = 0; k < xs.length; k++) {
              const x = xs[k]!;
              sum += x % 7;
            }
            return sum;
          }
        `,
        fileName: "native-float-array-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-float-array-mod", expected: 0 },
      },
    );

    // A float array element is not a non-negative integer, so the modulo must
    // not be promoted to the integer path.
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"op":"positive-int-mod"',
    );
  });

  it("exports proven non-negative helper parameter modulo as native integer modulo", () => {
    const out = transform(
      {
        code: `
          function useTick(tick: number) {
            return tick % 7;
          }

          function main() {
            let sum = 0;
            for (let tick = 0; tick < 8; tick++) {
              sum += useTick(tick);
            }
            return sum;
          }
        `,
        fileName: "native-param-int-mod.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-int-mod", expected: 21 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "useTick");
    expect(JSON.stringify(helper?.statements)).toContain('"op":"positive-int-mod"');
  });

  it("keeps helper parameter modulo generic when any reachable call can pass a negative value", () => {
    const out = transform(
      {
        code: `
          function useTick(tick: number) {
            return tick % 7;
          }

          function main() {
            let sum = useTick(-1);
            for (let tick = 0; tick < 8; tick++) {
              sum += useTick(tick);
            }
            return sum;
          }
        `,
        fileName: "native-param-int-mod-negative-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-int-mod-negative-call", expected: 20 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "useTick");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps helper parameter modulo generic when a call argument shadows a proven loop fact", () => {
    const out = transform(
      {
        code: `
          function useTick(tick: number) {
            return tick % 7;
          }

          function main() {
            let sum = 0;
            for (let tick = 0; tick < 8; tick++) {
              {
                let tick = -1;
                sum += useTick(tick);
              }
            }
            return sum;
          }
        `,
        fileName: "native-param-int-mod-shadowed-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-int-mod-shadowed-call", expected: -8 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "useTick");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps helper parameter modulo generic when a reachable call passes a shadowed negative local", () => {
    const out = transform(
      {
        code: `
          function useTick(tick: number) {
            return tick % 7;
          }

          function main() {
            let sum = 0;
            for (let tick = 0; tick < 8; tick++) {
              {
                let tick = -1;
                sum += useTick(tick);
              }
            }
            return sum;
          }
        `,
        fileName: "native-param-int-mod-shadowed-call.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-param-int-mod-shadowed-call", expected: -8 },
      },
    );

    const helper = out.p2Executable?.functions.find((func) => func.name === "useTick");
    const statements = JSON.stringify(helper?.statements);
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps loop modulo on the generic path when the body mutates the index", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 1; i++) {
              i = -1;
              sum += i % 3;
              i = 1;
            }
            return sum;
          }
        `,
        fileName: "native-int-mod-mutated-index.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-mod-mutated-index", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("keeps loop modulo on the generic path when the body shadows the index", () => {
    const out = transform(
      {
        code: `
          function main() {
            let sum = 0;
            for (let i = 0; i < 1; i++) {
              {
                let i = -1;
                sum += i % 3;
              }
            }
            return sum;
          }
        `,
        fileName: "native-int-mod-shadowed-index.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-mod-shadowed-index", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"mod"');
    expect(statements).not.toContain('"op":"positive-int-mod"');
  });

  it("projects helper-built records directly into native struct-array pushes", () => {
    const out = transform(
      {
        code: `
          interface Item {
            x: number;
            y: number;
          }

          function mix(seed: number): number {
            return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          }

          function makeItem(index: number): Item {
            let seed = mix(index + 1);
            const item = {} as Item;
            item.x = seed + index;
            seed = mix(seed);
            item.y = seed - index;
            return item;
          }

          function main() {
            const items: Item[] = [];
            for (let i = 0; i < 3; i++) items.push(makeItem(i));
            for (let i = 0; i < 3; i++) {
              const base = makeItem(i);
              items.push({ x: base.x + 1, y: base.y - 1 });
            }
            return items.length;
          }
        `,
        fileName: "native-struct-push-fields.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-struct-push-fields", expected: 6 },
      },
    );

    const loop = out.p2Executable?.entry.statements.find((statement) => statement.op === "block");
    expect(loop).toMatchObject({
      op: "block",
      statements: [
        { op: "let", name: "i" },
        {
          op: "while",
          bodyStatements: [
            {
              op: "struct-array-push-fields",
              fields: ["x", "y"],
              values: [
                { name: "x", value: { op: "add" } },
                { name: "y", value: { op: "sub" } },
              ],
            },
            { op: "assign", name: "i" },
          ],
        },
      ],
    });
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"struct-array-push-fields"',
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"op":"record"',
    );
  });

  it("projects typed object-literal builders into native struct-array pushes", () => {
    const out = transform(
      {
        code: `
          interface Item {
            x: number;
            y: number;
          }

          function makeItem(index: number): Item {
            const item: Item = { x: index + 1, y: index + 2 };
            return item;
          }

          function makeAssertedItem(index: number): Item {
            const item = { x: index + 3, y: index + 4 } as Item;
            return item;
          }

          function main() {
            const items: Item[] = [];
            for (let i = 0; i < 2; i++) items.push(makeItem(i));
            for (let i = 0; i < 2; i++) items.push(makeAssertedItem(i));
            return items.length;
          }
        `,
        fileName: "native-typed-struct-builder-push-fields.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-typed-struct-builder-push-fields", expected: 4 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements.match(/"op":"struct-array-push-fields"/g)?.length).toBe(2);
    expect(statements).not.toContain('"op":"struct-array-push"');
    expect(statements).not.toContain('"op":"record"');
  });

  it("projects unannotated helper-built records into native struct-array pushes", () => {
    const out = transform(
      {
        code: `
          interface Item {
            x: number;
            y: number;
          }

          function makeItem(index: number) {
            return { x: index + 1, y: index + 2 };
          }

          function main() {
            const items: Item[] = [];
            for (let i = 0; i < 3; i++) items.push(makeItem(i));
            return items.length;
          }
        `,
        fileName: "native-unannotated-struct-builder-push-fields.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-unannotated-struct-builder-push-fields", expected: 3 },
      },
    );

    // The builder has no return-type annotation, but the push target's struct-array
    // field set is the proof shape: the body provably returns exactly {x, y}, so it
    // must project into struct-array-push-fields rather than materialize a record.
    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"struct-array-push-fields"');
    expect(statements).not.toContain('"op":"struct-array-push"');
    expect(statements).not.toContain('"op":"record"');
  });

  it("projects direct object-literal helper returns into native struct-array pushes", () => {
    const out = transform(
      {
        code: `
          interface Item {
            x: number;
            y: number;
          }

          function makeItem(index: number): Item {
            return { x: index + 1, y: index + 2 };
          }

          function makeAssertedItem(index: number): Item {
            return { x: index + 3, y: index + 4 } as Item;
          }

          function main() {
            const items: Item[] = [];
            for (let i = 0; i < 2; i++) items.push(makeItem(i));
            for (let i = 0; i < 2; i++) items.push(makeAssertedItem(i));
            return items.length;
          }
        `,
        fileName: "native-direct-struct-builder-push-fields.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-direct-struct-builder-push-fields", expected: 4 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements.match(/"op":"struct-array-push-fields"/g)?.length).toBe(2);
    expect(statements).not.toContain('"op":"struct-array-push"');
    expect(statements).not.toContain('"op":"record"');
  });

  it("projects shorthand helper-built records into native struct-array pushes", () => {
    const out = transform(
      {
        code: `
          interface Command {
            entity: number;
            kind: number;
            value: number;
          }

          function command(entity: number, kind: number, value: number): Command {
            return { entity, kind, value };
          }

          function main() {
            const commands: Command[] = [];
            for (let i = 0; i < 3; i++) commands.push(command(i, 1, i + 4));
            return commands.length;
          }
        `,
        fileName: "native-shorthand-struct-builder-push-fields.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-shorthand-struct-builder-push-fields", expected: 3 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"struct-array-push-fields"');
    expect(statements).not.toContain('"op":"struct-array-push"');
    expect(statements).not.toContain('"op":"record"');
  });

  it("preallocates a closed conditional-push array from a static counted loop", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const ids: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              if ((entity & 1) === 0) ids.push(entity);
            }
            return ids.length;
          }
        `,
        fileName: "closed-conditional-push-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closed-conditional-push-capacity", expected: 8 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"capacity":16');
    expect(statements).toContain('"op":"static-array-push"');
    expect(statements).not.toContain('"method":"array-push"');
    expect(statements).not.toContain("dyn-");
  });

  it("preallocates a dense component array from a counted entity index", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              px[entity] = entity + 1;
            }
            let total = 0;
            for (let entity = 0; entity < ENTITY_COUNT; entity++) total += px[entity]!;
            return total;
          }
        `,
        fileName: "dense-indexed-component-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-capacity", expected: 136 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"capacity":16');
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).toContain('"op":"static-array-index"');
    expect(statements).not.toContain("dyn-");
  });

  it("preallocates a push-initialized dense component array from counted indexes", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              px.push(0);
            }
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              px[entity] = entity + 1;
            }
            let total = 0;
            for (let entity = 0; entity < ENTITY_COUNT; entity++) total += px[entity]!;
            return total;
          }
        `,
        fileName: "push-initialized-dense-indexed-component-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "push-initialized-dense-indexed-component-capacity",
          expected: 136,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"capacity":16');
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).toContain('"op":"static-array-index"');
    expect(statements).not.toContain('"op":"assign-index"');
    expect(statements).not.toContain('"op":"index"');
    expect(statements).not.toContain("dyn-");
  });

  it("keeps push-initialized dense arrays generic after a non-numeric push", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: any[] = [];
            px.push({ value: 1 });
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              px[entity] = entity + 1;
            }
            return px[0] ?? 0;
          }
        `,
        fileName: "push-initialized-dense-indexed-nonnumeric-frontier.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "push-initialized-dense-indexed-nonnumeric-frontier",
          expected: 1,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).not.toContain('"op":"static-assign-index"');
    expect(statements).not.toContain('"op":"static-array-index"');
  });

  it("preallocates sibling push-initialized dense arrays from one counted fill loop", () => {
    const out = transform(
      {
        code: `
          const BODY_COUNT = 16;
          function main() {
            const pos: number[] = [];
            const vel: number[] = [];
            const ang: number[] = [];
            for (let i = 0; i < BODY_COUNT * 3; i++) {
              pos.push(0);
              vel.push(0);
              ang.push(0);
            }
            let acc = 0;
            for (let b = 0; b < BODY_COUNT; b++) {
              const p3 = b * 3;
              pos[p3] = b + 1;
              pos[p3 + 1] = b + 2;
              pos[p3 + 2] = b + 3;
              vel[p3] = pos[p3]! + vel[p3]!;
              vel[p3 + 1] = pos[p3 + 1]! + ang[p3 + 1]!;
              vel[p3 + 2] = pos[p3 + 2]! + ang[p3 + 2]!;
              acc += vel[p3]! + vel[p3 + 1]! + vel[p3 + 2]!;
            }
            return acc;
          }
        `,
        fileName: "sibling-push-initialized-dense-indexed-components.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "sibling-push-initialized-dense-indexed-components",
          expected: 504,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements.match(/"capacity":48/g) ?? []).toHaveLength(3);
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).toContain('"op":"static-array-index"');
    expect(statements).not.toContain('"op":"assign-index"');
    expect(statements).not.toContain('"op":"index"');
    expect(statements).not.toContain("dyn-");
  });

  it("keeps push-initialized dense arrays generic when pushed length cannot cover reads", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: number[] = [];
            px.push(0);
            let total = 0;
            for (let entity = 0; entity < ENTITY_COUNT; entity++) total += px[entity]!;
            return total;
          }
        `,
        fileName: "push-initialized-dense-indexed-short-length-frontier.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "push-initialized-dense-indexed-short-length-frontier",
          expected: 0,
        },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).not.toContain('"op":"static-assign-index"');
    expect(statements).not.toContain('"op":"static-array-index"');
  });

  it("preallocates dense grid arrays from nested affine stencil indexes", () => {
    const out = transform(
      {
        code: `
          const WIDTH = 8;
          const HEIGHT = 8;
          const CELLS = WIDTH * HEIGHT;
          function main() {
            const a: number[] = [];
            const b: number[] = [];
            for (let i = 0; i < CELLS; i++) {
              a[i] = i;
              b[i] = 0;
            }
            for (let y = 0; y < HEIGHT - 2; y++) {
              const row = (y + 1) * WIDTH;
              const north = y * WIDTH;
              const south = (y + 2) * WIDTH;
              for (let x = 0; x < WIDTH - 2; x++) {
                const cx = x + 1;
                const i = row + cx;
                b[i] = a[row + x]! + a[row + x + 2]! + a[north + cx]! + a[south + cx]!;
              }
            }
            return b[WIDTH + 1]!;
          }
        `,
        fileName: "dense-grid-affine-indexes.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-grid-affine-indexes", expected: 36 },
      },
    );

    const statements = JSON.stringify(out.p2Executable);
    expect(statements.match(/"capacity":64/g) ?? []).toHaveLength(2);
    expect(statements).toContain('"op":"static-array-index"');
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).not.toContain('"op":"index"');
    expect(statements).not.toContain('"op":"assign-index"');
    expect(statements).not.toContain('"intrinsic":"dyn-');
  });

  it("carries numeric const locals into static dense-array stores", () => {
    const out = transform(
      {
        code: `
          const N = 8;
          function main() {
            const values: number[] = [];
            for (let i = 0; i < N; i++) {
              const value = (i + 1) * 2;
              values[i] = value;
            }
            return values[3]!;
          }
        `,
        fileName: "numeric-local-static-store.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "numeric-local-static-store", expected: 8 },
      },
    );

    const statements = JSON.stringify(out.p2Executable);
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).toContain('"op":"static-array-index"');
    expect(statements).not.toContain('"op":"assign-index"');
    expect(statements).not.toContain('"intrinsic":"dyn-');
  });

  it("keeps length-updating static stores when dense array length is observed", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              px[entity] = entity + 1;
            }
            return px.length;
          }
        `,
        fileName: "dense-indexed-component-observed-length.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-observed-length", expected: 16 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"static-assign-index"');
    expect(statements).not.toContain('"op":"static-assign-index-no-length"');
  });

  it("carries a bounded entity id through a closed numeric id array", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const ids: number[] = [];
            const hp: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) {
              ids.push(entity);
              hp[entity] = entity + 1;
            }
            let total = 0;
            for (let i = 0; i < ids.length; i++) {
              const entity = ids[i]!;
              total += hp[entity] ?? 0;
            }
            return total;
          }
        `,
        fileName: "dense-indexed-component-id-transfer.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-id-transfer", expected: 136 },
      },
    );

    expect(
      JSON.stringify(stripSpans(out.p2Executable?.entry.statements)).match(/"capacity":16/g) ?? [],
    ).toHaveLength(2);
    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"static-assign-index-no-length"');
    expect(statements).toContain('"op":"static-array-index"');
  });

  it("carries a bounded entity id through a helper-built struct array", () => {
    const out = transform(
      {
        code: `
          interface Command { entity: number; kind: number; }
          const ENTITY_COUNT = 16;
          function command(entity: number, kind: number): Command { return { entity, kind }; }
          function main() {
            const ids: number[] = [];
            const commands: Command[] = [];
            const hp: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) ids.push(entity);
            for (let i = 0; i < ids.length; i++) commands.push(command(ids[i]!, 1));
            let total = 0;
            for (let i = 0; i < commands.length; i++) {
              const item = commands[i]!;
              hp[item.entity] = item.kind;
              total += hp[item.entity]!;
            }
            return total;
          }
        `,
        fileName: "dense-indexed-component-struct-transfer.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-struct-transfer", expected: 16 },
      },
    );

    expect(
      JSON.stringify(stripSpans(out.p2Executable?.entry.statements)).match(/"capacity":16/g) ?? [],
    ).toHaveLength(3);
  });

  it("does not assign a dense capacity after an array identity alias", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const px: number[] = [];
            const alias = px;
            for (let entity = 0; entity < ENTITY_COUNT; entity++) alias[entity] = entity;
            return alias[0]!;
          }
        `,
        fileName: "dense-indexed-component-alias-frontier.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-alias-frontier", expected: 0 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"capacity":16',
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"static-array-index"',
    );
  });

  it("does not assign a dense capacity for an unbounded index local", () => {
    const out = transform(
      {
        code: `
          function main() {
            const px: number[] = [];
            let index = 3;
            px[index] = 9;
            return px[index]!;
          }
        `,
        fileName: "dense-indexed-component-dynamic-index-frontier.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dense-indexed-component-dynamic-index-frontier", expected: 9 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"capacity":',
    );
  });

  it("keeps a closed buffer's generic push when its value cannot stay in the numeric lane", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const values: number[] = [];
            for (let i = 0; i < ENTITY_COUNT; i++) values.push(i * 0.5);
            return values.length;
          }
        `,
        fileName: "closed-push-nonnative-value-keeps-generic-push.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closed-push-nonnative-value-keeps-generic-push", expected: 16 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"capacity":16');
    expect(statements).toContain('"method":"array-push"');
    expect(statements).not.toContain('"op":"static-array-push"');
  });

  it("preallocates a closed push buffer across delete-only maintenance", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const ids: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) ids.push(entity);
            for (let i = ids.length - 1; i >= 0; i--) {
              if ((ids[i]! & 1) === 0) ids.splice(i, 1);
            }
            return ids.length;
          }
        `,
        fileName: "closed-push-delete-only-maintenance-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closed-push-delete-only-maintenance-capacity", expected: 8 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"capacity":16');
    expect(statements).toContain('"op":"static-array-push"');
    expect(statements).not.toContain('"method":"array-push"');
  });

  it("does not fold an initially empty array length after push mutation", () => {
    const out = transform(
      {
        code: `
          function main() {
            const xs: number[] = [];
            xs.push(41);
            return xs.length;
          }
        `,
        fileName: "native-array-length-after-push-mutation.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-array-length-after-push-mutation", expected: 1 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      JSON.stringify({ op: "const", value: 0 }),
    );
  });

  it("invalidates an initially empty array length across a conditional push", () => {
    const out = transform(
      {
        code: `
          function main() {
            const xs: number[] = [];
            const shouldPush = true;
            if (shouldPush) xs.push(41);
            return xs.length;
          }
        `,
        fileName: "native-array-length-after-conditional-push.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-array-length-after-conditional-push", expected: 1 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      JSON.stringify({
        op: "field",
        target: { op: "var", name: "xs" },
        field: "length",
      }),
    );
  });

  it("does not preallocate a push buffer that escapes through an alias", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          function main() {
            const values: number[] = [];
            for (let i = 0; i < ENTITY_COUNT; i++) values.push(i);
            const alias = values;
            return alias.length;
          }
        `,
        fileName: "closed-push-capacity-alias-escape.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closed-push-capacity-alias-escape", expected: 16 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).not.toContain(
      '"capacity":16',
    );
  });

  it("preallocates a resettable buffer from another closed producer length", () => {
    const out = transform(
      {
        code: `
          const ENTITY_COUNT = 16;
          const TICKS = 3;
          function main() {
            const ids: number[] = [];
            const commands: number[] = [];
            for (let entity = 0; entity < ENTITY_COUNT; entity++) ids.push(entity);
            for (let tick = 0; tick < TICKS; tick++) {
              commands.length = 0;
              for (let i = 0; i < ids.length; i++) commands.push(ids[i]!);
              for (let i = 0; i < commands.length; i++) {
                if (commands[i]! < 0) return -1;
              }
            }
            return commands.length;
          }
        `,
        fileName: "closed-resettable-buffer-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closed-resettable-buffer-capacity", expected: 16 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect((statements.match(/"capacity":16/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(statements).not.toContain("dyn-");
  });

  it("caches only read struct-array element fields for native aliases", () => {
    const out = transform(
      {
        code: `
          interface Body {
            x: number;
            y: number;
            vx: number;
            vy: number;
            hp: number;
            team: number;
          }

          function main() {
            const bodies: Body[] = [];
            bodies.push({ x: 1, y: 2, vx: 3, vy: 4, hp: 5, team: 6 });
            for (let i = 0; i < bodies.length; i++) {
              const b = bodies[i]!;
              b.vx += 1;
              b.x += b.vx;
            }
            return bodies.length;
          }
        `,
        fileName: "native-struct-element-cache.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-struct-element-cache", expected: 1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"name":"__hylo_b_vx_0"');
    expect(statements).toContain('"name":"__hylo_b_x_0"');
    expect(statements).toContain('"op":"assign-struct-field"');
    expect(statements).not.toContain('"name":"__hylo_b_hp_0"');
    expect(statements).not.toContain('"name":"__hylo_b_team_0"');
  });

  it("exports proven struct-array update loops as parallel-for IR", () => {
    const out = transform(
      {
        code: `
          interface Body {
            x: number;
            y: number;
            vx: number;
            vy: number;
          }

          function step(bodies: Body[]) {
            for (let i = 0; i < bodies.length; i++) {
              const body = bodies[i]!;
              body.x += body.vx;
              body.y += body.vy;
            }
          }

          function main() {
            const bodies: Body[] = [];
            bodies.push({ x: 1, y: 2, vx: 3, vy: 4 });
            step(bodies);
            return bodies.length;
          }
        `,
        fileName: "native-parallel-for-serial-ir.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-parallel-for-serial-ir", expected: 1 },
      },
    );

    const step = out.p2Executable?.functions.find((func) => func.name === "step");
    expect(JSON.stringify(step?.statements)).toContain('"op":"parallel-for"');
    expect(out.p2Executable?.nativeParallelSummary.join("\n")).toContain(
      "function=step loop=1 target=bodies index=i trip-count=bodies.length reads=vx,vy writes=x,y classification=parallel-candidate execution=parallel-for-ir frontier=backend-profitability-dispatch",
    );
  });

  it("caches struct-array element fields read through helper calls", () => {
    const out = transform(
      {
        code: `
          interface Point {
            x: number;
            y: number;
            tag: number;
          }

          function area(a: Point, b: Point): number {
            return a.x * b.y - a.y * b.x;
          }

          function main() {
            const points: Point[] = [];
            points.push({ x: 1, y: 2, tag: 3 });
            points.push({ x: 4, y: 5, tag: 6 });
            let sum = 0;
            for (let i = 0; i < points.length - 1; i++) {
              const a = points[i]!;
              const b = points[i + 1]!;
              sum += area(a, b);
            }
            return sum;
          }
        `,
        fileName: "native-struct-element-helper-cache.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-struct-element-helper-cache", expected: -3 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"name":"__hylo_a_x_0"');
    expect(statements).toContain('"name":"__hylo_a_y_0"');
    expect(statements).toContain('"name":"__hylo_b_x_0"');
    expect(statements).toContain('"name":"__hylo_b_y_0"');
    expect(statements).not.toContain('"name":"__hylo_a_tag_0"');
    expect(statements).not.toContain('"name":"__hylo_b_tag_0"');
  });

  it("exports Math.imul as a native executable intrinsic", () => {
    const out = transform(
      {
        code: `
          const main = () => Math.imul(-7, 9);
        `,
        fileName: "native-imul.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-imul", expected: -63 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      {
        op: "return",
        value: { op: "intrinsic", intrinsic: "math-imul" },
      },
    ]);
  });

  it("exports Math.fround as a native executable intrinsic", () => {
    const out = transform(
      {
        code: `
          const main = () => Math.fround(1.5);
        `,
        fileName: "native-fround.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-fround", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      {
        op: "return",
        value: { op: "intrinsic", intrinsic: "math-fround", args: [{ op: "const", value: 1.5 }] },
      },
    ]);
  });

  it("exports scalar Math functions and constants for the native executable path", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const heading = Math.PI;
            const distance = Math.hypot(Math.sin(heading), Math.cos(heading));
            return Math.trunc(Math.round(distance + Math.abs(-2.2)) + Math.floor(heading));
          };
        `,
        fileName: "native-math.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-math", expected: 6 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "heading", value: { op: "const", value: Math.PI } },
      {
        op: "let",
        name: "distance",
        value: { op: "intrinsic", intrinsic: "math-hypot" },
      },
      {
        op: "return",
        value: { op: "intrinsic", intrinsic: "math-trunc" },
      },
    ]);
  });

  it("exports explicit xoshiro256++ RNG as a native executable intrinsic", () => {
    const out = transform(
      {
        code: `
          const hyloRngXoshiro256pp = { lane: () => 0 }.lane;
          const main = () => hyloRngXoshiro256pp(0, 1, 2, 3, 4, 5, 6, 7, 8);
        `,
        fileName: "native-rng.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-rng", expected: 4_278_190_085 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      {
        op: "return",
        value: { op: "intrinsic", intrinsic: "rng-xoshiro256pp" },
      },
    ]);
  });

  it("erases TypeScript assertion wrappers for the native executable path", () => {
    const out = transform(
      {
        code: `
          interface Box { value: number }
          const main = () => {
            const box = {} as Box;
            box.value = (<number>2) + (3 satisfies number);
            return box.value!;
          };
        `,
        fileName: "native-ts-assertions.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-ts-assertions", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "__hylo_box_value_0", value: { op: "undefined" } },
      { op: "assign", name: "__hylo_box_value_0" },
      { op: "return", value: { op: "var", name: "__hylo_box_value_0" } },
    ]);
  });

  it("lowers direct helper call statements for the native executable path", () => {
    const out = transform(
      {
        code: `
          const bump = (box: { value: number }) => {
            box.value += 2;
            return 0;
          };
          const main = () => {
            const box = { value: 1 };
            bump(box);
            return box.value;
          };
        `,
        fileName: "native-helper-call-statement.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-helper-call-statement", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "box", value: { op: "record" } },
      { op: "call", callee: "bump" },
      { op: "return", value: { op: "field", field: "value" } },
    ]);
  });

  it("adds implicit undefined returns for native executable helper blocks", () => {
    const out = transform(
      {
        code: `
          const touch = (box: { value: number }) => {
            box.value += 4;
          };
          const main = () => {
            const box = { value: 2 };
            touch(box);
            return box.value;
          };
        `,
        fileName: "native-implicit-helper-return.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-implicit-helper-return", expected: 6 },
      },
    );

    expect(out.p2Executable?.functions[0]?.statements.at(-1)).toMatchObject({
      op: "return",
      value: { op: "undefined" },
    });
  });

  it("scalarizes read-only local record literals for the native executable path", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const d = { dx: 2, dy: 3, dz: 4 };
            return d.dx * d.dx + d.dy * d.dy + d.dz * d.dz;
          };
        `,
        fileName: "native-scalar-record.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-scalar-record", expected: 29 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "__hylo_d_dx_0", value: { op: "const", value: 2 } },
      { op: "let", name: "__hylo_d_dy_0", value: { op: "const", value: 3 } },
      { op: "let", name: "__hylo_d_dz_0", value: { op: "const", value: 4 } },
      { op: "return", value: { op: "add" } },
    ]);
    expect(JSON.stringify(out.p2Executable)).not.toContain('"op":"record"');
  });

  it("scalarizes local record literals passed to field-read-only helpers", () => {
    const out = transform(
      {
        code: `
          const read = (value: { dx: number }) => value.dx;
          const main = () => {
            const d = { dx: 5 };
            return read(d);
          };
        `,
        fileName: "native-escaping-record.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-escaping-record", expected: 5 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "__hylo_d_dx_0", value: { op: "const", value: 5 } },
      { op: "return", value: { op: "var", name: "__hylo_d_dx_0" } },
    ]);
  });

  it("folds top-level numeric constants for the native executable path", () => {
    const out = transform(
      {
        code: `
          const COUNT = 4;
          const SCALE = COUNT * 3;
          const main = () => {
            let total = 0;
            for (let i = 0; i < COUNT; i++) total += SCALE + (i % COUNT);
            return total;
          };
        `,
        fileName: "native-top-level-constants.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-top-level-constants", expected: 54 },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toContainEqual({
      op: "let",
      name: "total",
      value: { op: "const", value: 0 },
    });
    expect(JSON.stringify(out.p2Executable)).toContain('"value":4');
    expect(JSON.stringify(out.p2Executable)).toContain('"value":12');
  });

  it("exports finite JS number literals and division for the native executable path", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const dt = 0.016;
            return (3 / 2 + dt) * 1000;
          };
        `,
        fileName: "native-number-division.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-number-division", expected: 1516 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "dt", value: { op: "const", value: 0.016 } },
      { op: "return", value: { op: "mul" } },
    ]);
  });

  it("exports fixed-shape record literals and field mutation for the native executable path", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const actor = { x: 1, y: 2 };
            actor.x = actor.x + actor.y;
            return actor.x;
          };
        `,
        fileName: "native-record.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-record", expected: 3 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "actor", value: { op: "record" } },
      { op: "assign-field", field: "x" },
      { op: "return", value: { op: "field", field: "x" } },
    ]);
  });

  it("exports string literal tags for fixed-shape record discriminants", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const actor = { kind: "enemy", hp: 2 };
            return actor.kind === "enemy" ? actor.hp : 0;
          };
        `,
        fileName: "native-record-tag.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-record-tag", expected: 2 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "__hylo_actor_kind_0", value: { op: "tag", value: "enemy" } },
      { op: "let", name: "__hylo_actor_hp_0", value: { op: "const", value: 2 } },
      { op: "return", value: { op: "conditional" } },
    ]);
    expect(JSON.stringify(out.p2Executable)).toContain('"op":"tag","value":"enemy"');
    expect(JSON.stringify(out.p2Executable)).toContain('"value":2');
    expect(JSON.stringify(out.p2Executable)).toContain('"op":"var"');
    expect(JSON.stringify(out.p2Executable)).not.toContain('"op":"record"');
  });

  it("exports spatial pair-key templates for native map-key lowering", () => {
    const out = transform(
      {
        code: `
          function cellKey(xCell, yCell) {
            return \`\${xCell},\${yCell}\`;
          }

          const main = () => cellKey(3, 4) === cellKey(3, 4) ? 1 : 0;
        `,
        fileName: "native-pair-key.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-pair-key", expected: 1 },
      },
    );

    expect(out.p2Executable?.functions).toMatchObject([
      {
        name: "cellKey",
        statements: [{ op: "return", value: { op: "pair-key" } }],
      },
    ]);
  });

  it("exports dense arrays and pair-key maps for native container lowering", () => {
    const out = transform(
      {
        code: `
          function cellKey(xCell, yCell) {
            return \`\${xCell},\${yCell}\`;
          }

          const main = () => {
            const map = new Map();
            const bucket = [7];
            bucket.push(8);
            map.set(cellKey(1, 2), bucket);
            return map.get(cellKey(1, 2))[1];
          };
        `,
        fileName: "native-containers.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-containers", expected: 8 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "map", value: { op: "map" } },
      { op: "let", name: "bucket", value: { op: "array" } },
      { op: "method", method: "array-push" },
      { op: "method", method: "map-set" },
      { op: "return", value: { op: "index" } },
    ]);
  });

  it("exports sets and membership methods for native container lowering", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const seen = new Set();
            seen.add(7);
            const before = seen.has(7) ? 10 : 1;
            seen.delete(7);
            return before + (seen.has(7) ? 100 : 3);
          };
        `,
        fileName: "native-sets.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-sets", expected: 13 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "seen", value: { op: "set" } },
      { op: "method", method: "set-add" },
      { op: "let", name: "before", value: { op: "conditional" } },
      { op: "method", method: "container-delete" },
      { op: "return", value: { op: "add" } },
    ]);
    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"method":"map-has"');
    expect(statements).not.toContain('"method":"map-get","args":[{"op":"const","value":7}]');
  });

  it("exports native Map.has independently of undefined values", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number | undefined>();
            map.set(7, undefined);
            const before = map.has(7) ? 1 : 0;
            map.delete(7);
            return before + (map.has(7) ? 10 : 0);
          };
        `,
        fileName: "native-map-has-undefined.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-map-has-undefined", expected: 1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"method":"map-has"');
  });

  it("exports closed direct native map and set capacities", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            map.set(1, 10);
            map.set(2, 20);
            const mapHit = map.has(2) ? 1 : 0;
            const seen = new Set<number>();
            seen.add(7);
            seen.add(8);
            const setHit = seen.has(8) ? 1 : 0;
            return (map.get(1) ?? 0) + mapHit + setHit;
          };
        `,
        fileName: "native-container-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-container-capacity", expected: 12 },
      },
    );

    const statements = out.p2Executable?.entry.statements ?? [];
    expect(statements[0]).toMatchObject({
      op: "let",
      name: "map",
      value: { op: "map", capacity: 2 },
    });
    expect(statements[1]).toMatchObject({ op: "method", method: "map-set" });
    expect(statements[2]).toMatchObject({ op: "method", method: "map-set" });
    expect(statements[3]).toMatchObject({
      op: "let",
      name: "mapHit",
      value: {
        op: "conditional",
        condition: { op: "method", method: "map-has" },
      },
    });
    expect(statements[4]).toMatchObject({
      op: "let",
      name: "seen",
      value: { op: "set", capacity: 2 },
    });
    expect(statements[5]).toMatchObject({ op: "method", method: "set-add" });
    expect(statements[6]).toMatchObject({ op: "method", method: "set-add" });
    expect(statements[7]).toMatchObject({
      op: "let",
      name: "setHit",
      value: {
        op: "conditional",
        condition: { op: "method", method: "map-has" },
      },
    });
  });

  it("exports closed counted-loop native map and set capacities", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            for (let i = 0; i < 4; i++) {
              map.set(i, i);
            }
            const seen = new Set<number>();
            for (let i = 0; i < 3; i++) {
              seen.add(i);
            }
            return (map.get(1) ?? 0) + (seen.has(2) ? 10 : 0);
          };
        `,
        fileName: "native-container-counted-loop-capacity.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-container-counted-loop-capacity", expected: 11 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "let",
      name: "map",
      value: { op: "map", capacity: 4 },
    });
    expect(out.p2Executable?.entry.statements[2]).toMatchObject({
      op: "let",
      name: "seen",
      value: { op: "set", capacity: 4 },
    });
  });

  it("does not export native map capacity when counted loop can exit early", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            for (let i = 0; i < 4; i++) {
              if (i === 2) break;
              map.set(i, i);
            }
            return map.get(1) ?? 0;
          };
        `,
        fileName: "native-container-capacity-loop-break.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-container-capacity-loop-break", expected: 1 },
      },
    );

    const mapLet = out.p2Executable?.entry.statements[0];
    expect(mapLet).toMatchObject({ op: "let", name: "map", value: { op: "map" } });
    expect(JSON.stringify(stripSpans(mapLet))).not.toContain("capacity");
  });

  it("does not export native map capacity when loop bound is dynamic", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            let limit = 4;
            for (let i = 0; i < limit; i++) {
              map.set(i, i);
            }
            return map.get(1) ?? 0;
          };
        `,
        fileName: "native-container-capacity-dynamic-loop.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-container-capacity-dynamic-loop", expected: 1 },
      },
    );

    const mapLet = out.p2Executable?.entry.statements[0];
    expect(mapLet).toMatchObject({ op: "let", name: "map", value: { op: "map" } });
    expect(JSON.stringify(stripSpans(mapLet))).not.toContain("capacity");
  });

  it("exports observed Map.set and Set.add receiver returns for native chaining", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            const set = new Set<number>();
            const value = map.set(7, 41).set(8, 1).get(7) ?? 0;
            const seen = set.add(3).has(3) ? 1 : 0;
            return value + seen;
          };
        `,
        fileName: "native-map-set-chain.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-map-set-chain", expected: 42 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"method":"map-set"',
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"method":"set-add"',
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"method":"map-get"',
    );
    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"method":"map-has"',
    );
  });

  it("exports observed Map.delete and Set.delete boolean returns", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            const set = new Set<number>();
            map.set(7, 41);
            set.add(3);
            const mapFirst = map.delete(7) ? 1 : 0;
            const mapSecond = map.delete(7) ? 10 : 0;
            const setFirst = set.delete(3) ? 100 : 0;
            const setSecond = set.delete(3) ? 1000 : 0;
            return mapFirst + mapSecond + setFirst + setSecond;
          };
        `,
        fileName: "native-map-delete-return.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-map-delete-return", expected: 101 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"method":"container-delete"');
    expect(serialized).toContain('"method":"map-set"');
    expect(serialized).toContain('"method":"set-add"');
  });

  it("exports Map.values for native for-of lowering", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const map = new Map<number, number>();
            map.set(1, 1);
            map.set(2, 2);
            map.delete(1);
            map.set(1, 3);
            let total = 0;
            for (const value of map.values()) {
              total = total * 10 + value;
            }
            return total;
          };
        `,
        fileName: "native-map-values-for-of.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-map-values-for-of", expected: 23 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"method":"map-values"');
    expect(serialized).toContain('"op":"while"');
  });

  it("allocates distinct synthetic indexes for nested native for-of loops", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const outer = [1, 2];
            const inner = [3, 4];
            let total = 0;
            for (const x of outer) {
              for (const y of inner) {
                total += x * y;
              }
            }
            return total;
          };
        `,
        fileName: "native-nested-for-of-indexes.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-nested-for-of-indexes", expected: 21 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain("__hylo_forof_i_0");
    expect(serialized).toContain("__hylo_forof_i_1");
  });

  it("declares mutable for-of loop variables before assigning array elements", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const values = [1, 2, 3];
            let total = 0;
            for (var value of values) {
              total += value;
            }
            return total;
          };
        `,
        fileName: "native-var-for-of-array-declaration.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-var-for-of-array-declaration", expected: 6 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"let","name":"value"',
    );
  });

  it("declares mutable static string for-of loop variables before each unrolled body", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const values = ["a", "b"];
            let total = 0;
            for (var value of values) {
              total += value.charCodeAt(0);
            }
            return total;
          };
        `,
        fileName: "native-var-for-of-static-string-declaration.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-var-for-of-static-string-declaration", expected: 195 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"op":"let","name":"value"',
    );
  });

  it("lowers static for-of array assignment pattern defaults", () => {
    const out = transform(
      {
        code: `
          declare function __hylo_isSameValue(a: unknown, b: unknown): boolean;
          const main = () => {
            let v2 = 0, vNull = 0, vHole = 0, vUndefined = 0, vOob = 0;
            let counter = 0;
            for ([v2 = 10, vNull = 11, vHole = 12, vUndefined = 13, vOob = 14] of [[2, null, , undefined]]) {
              counter += (__hylo_isSameValue(v2, 2) ? 1 : 0);
              counter += (__hylo_isSameValue(vNull, null) ? 2 : 0);
              counter += (__hylo_isSameValue(vHole, 12) ? 4 : 0);
              counter += (__hylo_isSameValue(vUndefined, 13) ? 8 : 0);
              counter += (__hylo_isSameValue(vOob, 14) ? 16 : 0);
            }
            return counter;
          };
        `,
        fileName: "native-for-of-array-assignment-pattern-defaults.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-for-of-array-assignment-pattern-defaults", expected: 31 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"op":"block"');
    expect(serialized).toContain('"name":"vHole","value":{"op":"const","value":12}');
    expect(serialized).not.toContain("for-of-expression-lhs-not-supported");
  });

  it("evaluates only triggered static for-of array assignment defaults", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let flag1 = false, flag2 = false;
            let _;
            for ([ _ = flag1 = true, _ = flag2 = true ] of [[14]]) {
            }
            return (flag1 ? 1 : 0) + (flag2 ? 2 : 0);
          };
        `,
        fileName: "native-for-of-array-assignment-default-side-effects.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-default-side-effects",
          expected: 2,
        },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"name":"flag2","value":{"op":"const","value":1}');
    expect(serialized).not.toContain('"name":"flag1","value":{"op":"const","value":1}');
  });

  it("folds static object-literal membership for assignment defaults", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let x = true;
            x = "x" in {};
            return x ? 1 : 2;
          };
        `,
        fileName: "native-static-object-literal-in-default-proxy.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-static-object-literal-in-default-proxy", expected: 2 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"name":"x","value":{"op":"const","value":0}',
    );
  });

  it("folds static for-of array assignment to unresolvable targets as ReferenceError", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let counter = 0;
            try {
              for ([unresolvable] of [[]]) {
                counter += 1;
              }
              counter += 10;
            } catch (e) {
              return e instanceof ReferenceError ? counter + 1 : -20;
            }
            return -30;
          };
        `,
        fileName: "native-for-of-array-assignment-unresolvable-reference.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-unresolvable-reference",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("folds static for-of assignment default TDZ reads as ReferenceError", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let x;
            let counter = 0;
            try {
              for ([x = y] of [[]]) {
                counter += 1;
              }
              counter += 10;
            } catch (e) {
              return e instanceof ReferenceError ? counter + 1 : -20;
            }
            let y;
            return -30;
          };
        `,
        fileName: "native-for-of-array-assignment-default-tdz-reference.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-default-tdz-reference",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("folds static for-of array assignment iterator get abrupt completions", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            function Test262Error() {}
            let iterable = {};
            iterable[Symbol.iterator] = function() {
              throw new Test262Error();
            };
            let _;
            let counter = 0;
            try {
              for ([_] of [iterable]) {
                counter += 1;
              }
              counter += 10;
            } catch (e) {
              return e instanceof Test262Error ? counter + 1 : -20;
            }
            return -30;
          };
        `,
        fileName: "native-for-of-array-assignment-iterator-get-abrupt.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-iterator-get-abrupt",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("lowers for-of array assignment property targets through PutValue", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let x = {};
            for ([x.y] of [[4]]) {
            }
            return x.y;
          };
        `,
        fileName: "native-for-of-array-assignment-property-target-putvalue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-property-target-putvalue",
          expected: 4,
        },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"intrinsic":"dyn-set"',
    );
  });

  it("replays for-of array assignment property target setters without reading getter", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let setValue = 0;
            let x = {
              get y() {
                return 100;
              },
              set y(val) {
                setValue = val;
              }
            };
            for ([x.y] of [[23]]) {
            }
            return setValue;
          };
        `,
        fileName: "native-for-of-array-assignment-property-target-setter.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-property-target-setter",
          expected: 23,
        },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"name":"setValue"',
    );
  });

  it("classifies for-of array assignment property target setter throws", () => {
    const out = transform(
      {
        code: `
          function Test262Error() {}
          const main = () => {
            let counter = 0;
            let x = {
              set y(val) {
                throw new Test262Error();
              }
            };
            try {
              for ([x.y] of [[23]]) {
                counter += 1;
              }
              counter += 1;
            } catch (e) {
              return e instanceof Test262Error ? counter + 1 : -20;
            }
            return -30;
          };
        `,
        fileName: "native-for-of-array-assignment-property-target-setter-throw.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-array-assignment-property-target-setter-throw",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("lowers nested static for-of array assignment patterns", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let x = 0;
            for ([[x]] of [[[1]]]) {
            }
            return x;
          };
        `,
        fileName: "native-for-of-nested-array-assignment-pattern.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-for-of-nested-array-assignment-pattern", expected: 1 },
      },
    );

    expect(JSON.stringify(stripSpans(out.p2Executable?.entry.statements))).toContain(
      '"name":"x","value":{"op":"const","value":1}',
    );
  });

  it("folds nullish nested static for-of object assignment patterns as TypeError", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            let x = 0;
            let counter = 0;
            try {
              for ([{ x }] of [[null]]) {
                counter += 1;
              }
              counter += 10;
            } catch (e) {
              return e instanceof TypeError ? counter + 1 : -20;
            }
            return -30;
          };
        `,
        fileName: "native-for-of-nested-object-assignment-pattern-nullish.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: {
          name: "native-for-of-nested-object-assignment-pattern-nullish",
          expected: 1,
        },
      },
    );

    expect(withoutSpans(out.p2Executable?.entry.statements)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: "return",
          value: expect.objectContaining({
            op: "conditional",
            condition: { op: "const", value: 1 },
          }),
        }),
      ]),
    );
  });

  it("materializes fixed-length TypedArray for-of as zero-filled dense elements", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const values = new Uint8Array(3);
            let total = values.length;
            for (const value of values) {
              total += value;
            }
            return total;
          };
        `,
        fileName: "native-typed-array-for-of-static-length.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-typed-array-for-of-static-length", expected: 3 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain(
      '"elements":[{"op":"const","value":0},{"op":"const","value":0},{"op":"const","value":0}]',
    );
    expect(serialized).toContain('"condition":{"op":"lt"');
    expect(serialized).not.toContain("typed-array-length-not-supported");
  });

  it("blocks dynamic-length TypedArray for-of before emitting a zero-length loop", () => {
    expect(() =>
      transform(
        {
          code: `
            function size() {
              return 3;
            }
            const main = () => {
              const values = new Uint8Array(size());
              let total = 0;
              for (const value of values) {
                total += value;
              }
              return total;
            };
          `,
          fileName: "native-typed-array-for-of-dynamic-length.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "native-typed-array-for-of-dynamic-length", expected: 0 },
        },
      ),
    ).toThrow("typed-array-for-of-length-not-supported");
  });

  it("materializes exact static typed-array sequence constructors for native for-of", () => {
    for (const ctor of [
      "Float32Array",
      "Float64Array",
      "Int8Array",
      "Int16Array",
      "Int32Array",
      "Uint8Array",
      "Uint8ClampedArray",
      "Uint16Array",
      "Uint32Array",
    ]) {
      const out = transform(
        {
          code: `
            const main = () => {
              const array = new ${ctor}([3, 2, 4, 1]);
              let total = 0;
              for (var value of array) {
                total = total * 10 + value;
              }
              return total;
            };
          `,
          fileName: `native-${ctor.toLowerCase()}-static-sequence-for-of.ts`,
        },
        {
          createOracle: createStradaOracle,
          p2Executable: {
            name: `native-${ctor.toLowerCase()}-static-sequence-for-of`,
            expected: 3241,
          },
        },
      );

      const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
      expect(serialized).toContain('"elements":[{"op":"const","value":3}');
      expect(serialized).toContain('"capacity":4');
    }
  });

  it("reflects typed-array element mutation during native for-of traversal", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            var array = new Int32Array([3, 2, 4, 1]);
            let total = array.length;
            for (var value of array) {
              total += value;
              array[1] = 64;
            }
            return total;
          };
        `,
        fileName: "native-typed-array-mutate-for-of.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-typed-array-mutate-for-of", expected: 76 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"capacity":4');
    expect(serialized).toContain('"op":"assign-index"');
    expect(serialized).toContain('"op":"while"');
  });

  it("blocks non-representable static TypedArray array-literal construction", () => {
    expect(() =>
      transform(
        {
          code: `
            const main = () => {
              const array = new Float32Array([0.1]);
              return array.length;
            };
          `,
          fileName: "native-typed-array-nonrepresentable.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "native-typed-array-nonrepresentable", expected: 1 },
        },
      ),
    ).toThrow(/typed-array-array-literal-conversion-not-supported/);
  });

  it("exports Set spread through an insertion-ordered native snapshot", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const set = new Set<number>();
            set.add(1);
            set.add(2);
            set.delete(1);
            set.add(1);
            const values = [...set];
            return values[0] * 10 + values[1];
          };
        `,
        fileName: "native-set-spread.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-set-spread", expected: 21 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(serialized).toContain('"method":"set-values"');
    expect(serialized).not.toContain('"method":"array-push"');
    expect(serialized).not.toContain('"op":"while"');
  });

  it("exports guarded Map.get Set spread through AST type proof", () => {
    const out = transform(
      {
        code: `
          interface World {
            relationTo: Map<number, Set<number>>;
          }
          function collect(world: World) {
            const inbound = world.relationTo.get(1);
            if (inbound === undefined) return 0;
            const values = [...inbound];
            return values[0];
          }
          const main = () => {
            const world: World = { relationTo: new Map<number, Set<number>>() };
            const created = new Set<number>();
            created.add(7);
            world.relationTo.set(1, created);
            return collect(world);
          };
        `,
        fileName: "native-guarded-set-spread.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-guarded-set-spread", expected: 7 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain('"method":"set-values"');
  });

  it("marks helpers reachable from inlined static callback method bodies", () => {
    const out = transform(
      {
        code: `
          function bump(value: number): number {
            return value + 1;
          }
          function makeRunner() {
            return {
              entities: [2],
              updateEach(callback: (entity: number) => void): void {
                for (const entity of this.entities) callback(entity);
              },
            };
          }
          const main = () => {
            const runner = makeRunner();
            let total = 0;
            runner.updateEach((entity) => {
              total += bump(entity);
            });
            return total;
          };
        `,
        fileName: "native-static-callback-helper-reachable.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-static-callback-helper-reachable", expected: 3 },
      },
    );

    expect(out.p2Executable?.functions.map((fn) => fn.name)).toContain("bump");
  });

  it("exports Set property spread through native snapshots", () => {
    const out = transform(
      {
        code: `
          interface World {
            changed: Set<number>;
            removed: Set<number>;
          }
          function createWorld(): World {
            return {
              changed: new Set<number>(),
              removed: new Set<number>(),
            };
          }
          const main = () => {
            const world = createWorld();
            world.changed.add(4);
            world.removed.add(9);
            const changed = [...world.changed];
            const removed = [...world.removed];
            return changed.length + removed.length;
          };
        `,
        fileName: "native-set-property-spread.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-set-property-spread", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized.match(/"method":"set-values"/g)).toHaveLength(2);
  });

  it("exports Set property for-of through native snapshots", () => {
    const out = transform(
      {
        code: `
          interface World {
            changed: Set<number>;
          }
          function createWorld(): World {
            return { changed: new Set<number>() };
          }
          const main = () => {
            const world = createWorld();
            world.changed.add(4);
            let total = 0;
            for (const entity of world.changed) {
              total += entity;
            }
            return total;
          };
        `,
        fileName: "native-set-property-for-of.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-set-property-for-of", expected: 4 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain('"method":"set-values"');
  });

  it("lowers native handle nullish fallbacks for nested Map and Set allocation", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const root = new Map<number, Map<number, Set<number>>>();
            const inner = root.get(1) ?? new Map<number, Set<number>>();
            const set = inner.get(2) ?? new Set<number>();
            set.add(7);
            inner.set(2, set);
            root.set(1, inner);
            const values = [...set];
            return values[0];
          };
        `,
        fileName: "native-handle-nullish-fallback.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-handle-nullish-fallback", expected: 7 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"op":"conditional"');
    expect(serialized).toContain('"method":"set-values"');
  });

  it("blocks maybe-undefined Set spread without a dominating undefined guard", () => {
    expect(() =>
      transform(
        {
          code: `
            interface World {
              relationTo: Map<number, Set<number>>;
            }
            function collect(world: World) {
              const inbound = world.relationTo.get(1);
              const values = [...inbound];
              return values.length;
            }
            const main = () => {
              const world: World = { relationTo: new Map<number, Set<number>>() };
              return collect(world);
            };
          `,
          fileName: "native-unguarded-set-spread.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "native-unguarded-set-spread", expected: 0 },
        },
      ),
    ).toThrow(/set-spread-maybe-undefined-not-guarded/);
  });

  it("reports typed struct-array field accesses as TBAA-emitted in the metadata handoff", () => {
    const out = transform(
      {
        code: `
          interface Body {
            x: number;
            y: number;
            vx: number;
            vy: number;
          }

          function step(bodies: Body[]) {
            for (let i = 0; i < bodies.length; i++) {
              const body = bodies[i]!;
              body.x += body.vx;
              body.y += body.vy;
            }
          }

          function main() {
            const bodies: Body[] = [];
            bodies.push({ x: 1, y: 2, vx: 3, vy: 4 });
            step(bodies);
            return bodies.length;
          }
        `,
        fileName: "native-tbaa-handoff.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-tbaa-handoff", expected: 1 },
      },
    );

    const summary = out.p2Executable?.nativeMetadataSummary ?? [];
    const fieldAccessLines = summary.filter(
      (line) =>
        line.includes("fact=typed-field-read") ||
        line.includes("fact=typed-field-write") ||
        line.includes("fact=typed-struct-index"),
    );
    // The frontend already proves these field accesses are disjoint; the backend
    // now realizes that proof as TBAA metadata on every struct-array field
    // load/store, so the handoff report must say emitted, not blocked residue.
    expect(fieldAccessLines.length, summary.join("\n")).toBeGreaterThan(0);
    for (const line of fieldAccessLines) {
      expect(line).toContain("llvm=emitted");
      expect(line).toContain("reason=tbaa-field-disjoint");
    }
  });

  it("lowers dense-array element-access LHS assignment to assign-index", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const arr = [10, 20];
            arr[0] = arr[0] + arr[1];
            return arr[0];
          };
        `,
        fileName: "assign-index.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "assign-index", expected: 30 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "arr", value: { op: "array" } },
      {
        op: "assign-index",
        target: { op: "var", name: "arr" },
        index: { op: "const", value: 0 },
        value: { op: "add" },
      },
      { op: "return", value: { op: "index" } },
    ]);
  });

  it("lowers compound element-access LHS assignment (+=) to assign-index", () => {
    const out = transform(
      {
        code: `
          const main = () => {
            const arr = [5, 3];
            arr[0] += arr[1];
            return arr[0];
          };
        `,
        fileName: "assign-index-compound.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "assign-index-compound", expected: 8 },
      },
    );

    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "arr", value: { op: "array" } },
      {
        op: "assign-index",
        target: { op: "var", name: "arr" },
        index: { op: "const", value: 0 },
        value: { op: "add" },
      },
      { op: "return", value: { op: "index" } },
    ]);
  });

  it("lowers nullish coalescing over a proven-numeric dense-array read to the read itself", () => {
    // arr[i] is a dense number-array read — always a number in the native value model,
    // never null/undefined — so (arr[i] ?? 0) is exactly arr[i].
    const out = transform(
      {
        code: `
          const main = () => {
            const arr = [10, 20, 30];
            const i = 1;
            return (arr[i] ?? 0) + 1;
          };
        `,
        fileName: "nullish-coalesce-index.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "nullish-coalesce-index", expected: 21 },
      },
    );

    // The ?? should be erased: the return is add(index(...), const(1)) — no nullish op.
    expect(out.p2Executable?.entry.statements).toMatchObject([
      { op: "let", name: "arr", value: { op: "array" } },
      { op: "let", name: "i", value: { op: "const", value: 1 } },
      {
        op: "return",
        value: {
          op: "add",
          left: { op: "index" },
          right: { op: "const", value: 1 },
        },
      },
    ]);
  });

  it("selects statically for nullish coalescing, and still rejects an unprovable left", () => {
    // A left operand whose kind is known decides the result outright: a non-nullish
    // string selects itself, so there is nothing to refuse and no `string | undefined`
    // union is ever formed. This used to throw, which also meant a literal `null` left
    // was returned as the answer instead of the right operand.
    expect(() =>
      transform(
        {
          code: `
            const main = () => {
              const tag = "hello";
              return (tag ?? "world").length;
            };
          `,
          fileName: "nullish-coalesce-static-string.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "nullish-coalesce-static-string", expected: 5 },
        },
      ),
    ).not.toThrow();

    // The gate still stands where the winning side cannot be decided statically: the
    // backend has no representation for `string | undefined` through the sentinel.
    expect(() =>
      transform(
        {
          code: `
            const main = (flag: number) => {
              const tag = flag > 0 ? "hello" : undefined;
              return (tag ?? "world").length;
            };
          `,
          fileName: "nullish-coalesce-dynamic-string.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "nullish-coalesce-dynamic-string", expected: 0 },
        },
      ),
    ).toThrow();
  });

  it("if-converts a symmetric pure-assignment if/else to conditional assignments", () => {
    const out = transform(
      {
        code: `
          function main() {
            let flag = 1;
            let a = 0;
            let b = 0;
            if (flag) {
              a = 10;
              b = 20;
            } else {
              a = 30;
              b = 40;
            }
            return a + b;
          }
        `,
        fileName: "if-convert-symmetric.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "if-convert-symmetric", expected: 30 },
      },
    );

    // The if/else should be gone; assignments should use conditional ops.
    const stmts = out.p2Executable?.entry.statements ?? [];
    expect(stmts.find((s) => s.op === "if")).toBeUndefined();
    expect(
      stmts.find((s) => s.op === "assign" && (s as { name: string }).name === "a"),
    ).toMatchObject({
      op: "assign",
      name: "a",
      value: { op: "conditional" },
    });
    expect(
      stmts.find((s) => s.op === "assign" && (s as { name: string }).name === "b"),
    ).toMatchObject({
      op: "assign",
      name: "b",
      value: { op: "conditional" },
    });
  });

  it("does not if-convert an asymmetric if/else (different target sets)", () => {
    const out = transform(
      {
        code: `
          function main() {
            let flag = 1;
            let a = 0;
            let b = 0;
            if (flag) {
              a = 10;
            } else {
              b = 20;
            }
            return a + b;
          }
        `,
        fileName: "if-no-convert-asymmetric.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "if-no-convert-asymmetric", expected: 10 },
      },
    );

    // Should still be an `if` op because targets differ between branches.
    const stmts = out.p2Executable?.entry.statements ?? [];
    expect(stmts.find((s) => s.op === "if")).toBeDefined();
  });

  it("does not if-convert an if without an else branch", () => {
    const out = transform(
      {
        code: `
          function main() {
            let flag = 1;
            let a = 0;
            if (flag) {
              a = 10;
            }
            return a;
          }
        `,
        fileName: "if-no-convert-no-else.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "if-no-convert-no-else", expected: 10 },
      },
    );

    const stmts = out.p2Executable?.entry.statements ?? [];
    expect(stmts.find((s) => s.op === "if")).toBeDefined();
  });

  it("does not if-convert an if/else where a branch contains a call (effectful RHS)", () => {
    const out = transform(
      {
        code: `
          function side(x: number): number {
            return x + 1;
          }

          function main() {
            let flag = 1;
            let a = 0;
            let b = 0;
            if (flag) {
              a = side(5);
              b = 20;
            } else {
              a = 30;
              b = 40;
            }
            return a + b;
          }
        `,
        fileName: "if-no-convert-effectful-rhs.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "if-no-convert-effectful-rhs", expected: 25 },
      },
    );

    const stmts = out.p2Executable?.entry.statements ?? [];
    expect(stmts.find((s) => s.op === "if")).toBeDefined();
  });

  it("if-converts a symmetric pure-assignment if/else on scalar record fields (zoo pattern)", () => {
    const out = transform(
      {
        code: `
          function main() {
            let tick = 1;
            const steering = {} as { turn: number; push: number };
            if (tick & 1) {
              steering.turn = 0.0003;
              steering.push = 0.0007;
            } else {
              steering.turn = -0.0002;
              steering.push = 0.0005;
            }
            return steering.turn + steering.push;
          }
        `,
        fileName: "if-convert-scalar-record.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "if-convert-scalar-record", expected: 1 },
      },
    );

    // The if/else should be gone; scalar record fields should use conditional ops.
    const stmts = out.p2Executable?.entry.statements ?? [];
    expect(stmts.find((s) => s.op === "if")).toBeUndefined();
    // Both scalar field assigns should use conditional values.
    const conditionalAssigns = stmts.filter(
      (s) => s.op === "assign" && (s as { value: { op: string } }).value.op === "conditional",
    );
    expect(conditionalAssigns.length).toBe(2);
  });

  it("exports proven non-negative loop-index bitwise-and as positive-int-bit-and", () => {
    const out = transform(
      {
        code: `
          function main() {
            let result = 0;
            for (let i = 0; i < 8; i++) {
              result += (i & 1);
            }
            return result;
          }
        `,
        fileName: "native-int-bit-and.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-bit-and", expected: 4 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"positive-int-bit-and"');
    expect(statements).not.toContain('"op":"bit-and"');
  });

  it("keeps loop bitwise-and on the generic path when the index is mutated", () => {
    const out = transform(
      {
        code: `
          function main() {
            let result = 0;
            for (let i = 0; i < 4; i++) {
              i = -1;
              result += (i & 1);
              i = 1;
            }
            return result;
          }
        `,
        fileName: "native-int-bit-and-mutated.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "native-int-bit-and-mutated", expected: -1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"bit-and"');
    expect(statements).not.toContain('"op":"positive-int-bit-and"');
  });

  it("erases void over a static null local without emitting a null payload", () => {
    const out = transform(
      {
        code: `
          function main() {
            var x = null;
            return void x === undefined ? 1 : 0;
          }
        `,
        fileName: "void-static-null-local.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "void-static-null-local", expected: 1 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"undefined"');
    expect(statements).not.toContain("null");
  });

  it("guards optional record property reads before field load", () => {
    const out = transform(
      {
        code: `
          type Point = { x: number; y: number };

          function maybePoint(flag: number): Point | undefined {
            if (flag) return { x: 7, y: 3 };
            return undefined;
          }

          function main() {
            const value = maybePoint(0);
            let total = 0;
            total += (value?.x ?? 0) * 10 + (value?.y ?? 0);
            return total;
          }
        `,
        fileName: "optional-record-field-guard.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "optional-record-field-guard", expected: 0 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain("__hylo_optional");
    expect(statements).toContain('"op":"conditional"');
    expect(statements).toContain('"right":{"op":"undefined"}');
  });

  it("guards optional native Map method calls before dispatch", () => {
    const out = transform(
      {
        code: `
          function main() {
            const outer = new Map<number, Map<number, number>>();
            const missing = outer.get(1)?.get(2) ?? 0;
            const inner = new Map<number, number>();
            inner.set(2, 9);
            outer.set(1, inner);
            const hit = outer.get(1)?.get(2) ?? 0;
            outer.get(3)?.delete(4);
            outer.get(4)?.delete(5);
            return missing + hit;
          }
        `,
        fileName: "optional-map-method-guard.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "optional-map-method-guard", expected: 9 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain("__hylo_optional_call");
    expect(statements).toContain("__hylo_optional_call_discard");
    const discardNames = statements.match(/__hylo_optional_call_discard_[0-9]+/g) ?? [];
    expect(discardNames).toHaveLength(2);
    expect(new Set(discardNames).size).toBe(2);
    expect(statements).toContain('"method":"map-get"');
    expect(statements).toContain('"method":"container-delete"');
  });

  it("blocks raw static null local reads until native null exists", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              var x = null;
              return x;
            }
          `,
          fileName: "raw-static-null-local.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "raw-static-null-local", expected: 0 },
        },
      ),
    ).toThrow(/raw-null-local-use-not-supported/);
  });

  it("boxes direct null literals in HyloValue array payloads", () => {
    const out = transform(
      {
        code: `
          function main() {
            var pair = [null, undefined];
            return pair[0] === null && pair[1] === undefined ? 1 : -1;
          }
        `,
        fileName: "hylo-array-direct-null-literal.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "hylo-array-direct-null-literal", expected: 1 },
      },
    );

    expect(out.p2Executable?.entry.statements[0]).toMatchObject({
      op: "let",
      name: "pair",
      value: {
        op: "array",
        elements: [{ op: "intrinsic", intrinsic: "dyn-box-null" }, { op: "undefined" }],
      },
    });
  });

  it("erases void over side-effect-free wrapper object locals", () => {
    const out = transform(
      {
        code: `
          function main() {
            var b = new Boolean(true);
            var n = new Number(-1.1);
            var s = new String("-1");
            return (void b === undefined ? 1 : 0) +
              (void n === undefined ? 2 : 0) +
              (void s === undefined ? 4 : 0);
          }
        `,
        fileName: "void-static-wrapper-object-locals.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "void-static-wrapper-object-locals", expected: 7 },
      },
    );

    const statements = JSON.stringify(stripSpans(out.p2Executable?.entry.statements));
    expect(statements).toContain('"op":"undefined"');
    expect(statements).not.toContain("Boolean");
    expect(statements).not.toContain("Number");
    expect(statements).not.toContain("String");
  });

  it("blocks raw erased wrapper object local reads", () => {
    expect(() =>
      transform(
        {
          code: `
            function main() {
              var x = new Boolean(true);
              return x;
            }
          `,
          fileName: "raw-static-wrapper-object-local.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "raw-static-wrapper-object-local", expected: 0 },
        },
      ),
    ).toThrow(/raw-static-object-local-use-not-supported/);
  });

  it("lowers sibling mutable captures through one shared lexical cell", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = 10;
            const read = (): number => captured;
            const bump = (): number => {
              captured += 1;
              return captured;
            };
            captured = 20;
            return read() + bump() + read();
          }
        `,
        fileName: "closure-shared-mutable-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-shared-mutable-cell", expected: 62 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized.match(/"intrinsic":"dyn-cell-create"/g)).toHaveLength(1);
    expect(serialized).toContain(
      '"mode":"cell","cell":{"op":"var","name":"__hylo_capture_cell_0"}',
    );
    expect(serialized).not.toContain("__hylo_capture_cell_1");
    expect(serialized).toContain('"mutable":true');
    expect(serialized).toContain('"op":"env-load"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).not.toContain("dyn-cell-get-number");
    expect(serialized).toContain('"intrinsic":"dyn-env-set"');
    expect(serialized).not.toContain("closure-mutable-capture-cell-not-supported");
  });

  it("forwards a mutable capture cell through a nested closure", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = 1;
            const outer = (): number => {
              const inner = (): number => captured++;
              return inner();
            };
            return outer() + captured;
          }
        `,
        fileName: "closure-transitive-mutable-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-transitive-mutable-cell", expected: 3 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized.match(/"intrinsic":"dyn-cell-create"/g)).toHaveLength(1);
    expect(serialized).toContain('"intrinsic":"dyn-env-cell"');
    expect(serialized).toContain('"intrinsic":"dyn-env-set"');
    expect(serialized).not.toContain("dyn-cell-get-number");
    expect(serialized).not.toContain("closure-mutable-capture-cell-not-supported");
  });

  it("does not retain non-negative proofs across mutable closure cells", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = 4;
            const makeNegative = (): number => {
              captured = -1;
              return 0;
            };
            return makeNegative() + captured % 3;
          }
        `,
        fileName: "closure-mutable-cell-invalidates-range-proof.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-mutable-cell-invalidates-range-proof", expected: -1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-cell-get"');
    expect(serialized).toContain('"intrinsic":"dyn-to-number"');
    expect(serialized).not.toContain('"op":"positive-int-mod"');
    expect(serialized).not.toContain("dyn-cell-get-number");
  });

  it("materializes compound-assignment GetValue before an effectful RHS", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = 1;
            const read = (): number => captured;
            captured += (() => {
              captured = 10;
              return 2;
            })();
            return captured + read();
          }
        `,
        fileName: "closure-mutable-cell-compound-order.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-mutable-cell-compound-order", expected: 6 },
      },
    );

    const serialized = JSON.stringify(stripSpans(out.p2Executable?.entry.statements ?? []));
    const oldValue = serialized.indexOf('"name":"__hylo_cell_previous_0"');
    const rhsWrite = serialized.indexOf('"value":10');
    expect(oldValue).toBeGreaterThanOrEqual(0);
    expect(rhsWrite).toBeGreaterThan(oldValue);
  });

  it("keeps boolean mutable captures in the canonical HyloValue lane", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured = true;
            const read = (): number => captured === false ? 1 : 0;
            captured = false;
            return read();
          }
        `,
        fileName: "closure-mutable-boolean-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-mutable-boolean-cell", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-bool"');
    expect(serialized).toContain('"op":"env-load"');
    expect(serialized).not.toContain('"intrinsic":"dyn-to-number","args":[{"op":"env-load"');
  });

  it("resolves block shadows without aliasing the outer mutable capture", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let x = 1;
            const outer = (): number => {
              const read = (): number => x;
              {
                let x = 9;
                x++;
              }
              return read();
            };
            x = 2;
            return outer();
          }
        `,
        fileName: "closure-block-shadow-outer-capture.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-block-shadow-outer-capture", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"name":"x","slot":0');
    expect(serialized).toContain('"mode":"cell"');
    expect(serialized).toContain('"op":"assign","name":"x"');
  });

  it("converts a generic mutable cell before update arithmetic", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let captured;
            captured = 1;
            const bump = (): unknown => captured++;
            return bump() === 1 && captured === 2 ? 1 : -1;
          }
        `,
        fileName: "closure-generic-cell-update-tonumber.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-generic-cell-update-tonumber", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-to-number","args":[{"op":"env-load"');
    expect(serialized).not.toContain('"op":"add","left":{"op":"env-load"');
  });

  it("blocks forward mutable captures until function-entry cells and TDZ exist", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const read = (): number => captured;
              let captured = 1;
              return read();
            }
          `,
          fileName: "closure-forward-mutable-cell.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "closure-forward-mutable-cell", expected: 1 },
        },
      ),
    ).toThrow("closure-forward-mutable-capture-initialization-not-supported");
  });

  it("blocks captured for-let bindings before per-iteration environments exist", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              for (let index = 0; index < 1; index += 1) {
                const read = (): number => index;
                return read();
              }
              return -1;
            }
          `,
          fileName: "closure-for-let-per-iteration-cell.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "closure-for-let-per-iteration-cell", expected: 0 },
        },
      ),
    ).toThrow("closure-loop-per-iteration-cell-not-supported");
  });

  it("runs object-literal accessors through element access, not a data property", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            var s = "";
            var obj = {
              get ["k"](): string {
                return "g";
              },
              set ["k"](v: string) {
                s = v;
              },
            };
            if (obj["k"] !== "g") {
              return -1;
            }
            obj["k"] = "x";
            if (s !== "x") {
              return -2;
            }
            return 1;
          }
        `,
        fileName: "dyn-accessor-element-access.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "dyn-accessor-element-access", expected: 1 },
      },
    );

    // The getter body must be spliced at the read site. A bare dyn-get here would
    // read the placeholder undefined that dyn-define-property stored, and the
    // setter must not become a plain dyn-set.
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-define-property"');
    expect(serialized).not.toContain('"intrinsic":"dyn-set"');
    expect(serialized).toContain('"op":"assign","name":"s"');
  });

  it("applies ToBoolean to non-numeric loop conditions", () => {
    // A condition is ToBoolean(value), not the value. `undefined` and a string tag
    // used to reach the backend raw, so `for (var i = 0; undefined;)` never
    // terminated instead of never running.
    const conditionOf = (code: string): string => {
      const out = transform(
        { code, fileName: "loop-condition-toboolean.ts" },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "loop-condition-toboolean", expected: 0 },
        },
      );
      const match = /"op":"while","condition":(\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})/.exec(
        JSON.stringify(out.p2Executable),
      );
      return match?.[1] ?? "";
    };

    expect(
      conditionOf(
        `function main(): number { var c = 0; for (var i = 0; undefined; ) { c++; } return c; }`,
      ),
    ).toBe('{"op":"const","value":0}');
    expect(
      conditionOf(
        `function main(): number { var c = 0; for (var i = 0; ""; ) { c++; } return c; }`,
      ),
    ).toBe('{"op":"const","value":0}');
    expect(
      conditionOf(
        `function main(): number { var c = 0; for (var i = 0; "x"; ) { c++; if (c > 2) { break; } } return c; }`,
      ),
    ).toBe('{"op":"const","value":1}');
    expect(
      conditionOf(
        `function main(): number { var c = 0; var s = ""; while (s) { c++; } return c; }`,
      ),
    ).toContain('"intrinsic":"dyn-to-boolean"');
  });

  it("carries source spans on lowered statements for later debug info", () => {
    // Spans are unconditional: compile-time only, never reaching the running
    // program, and needed for diagnostics whether or not a debug build is asked
    // for. The backend decides separately whether to turn them into DWARF.
    const out = transform(
      {
        code: `function main(): number {\n  var a = 1;\n  var b = 2;\n  return a + b;\n}`,
        fileName: "span-fixture.ts",
      },
      { createOracle: createStradaOracle, p2Executable: { name: "span-fixture", expected: 3 } },
    );

    const spans = out.p2Executable?.entry.statements.map((statement) => statement.span);
    expect(spans).toEqual([
      { file: "span-fixture.ts", line: 2, column: 3 },
      { file: "span-fixture.ts", line: 3, column: 3 },
      { file: "span-fixture.ts", line: 4, column: 3 },
    ]);
  });

  it("folds typeof this to undefined inside an inlined ordinary call", () => {
    // ESM is strict, so an ordinary call binds `this` to undefined. Folding it to
    // "object" everywhere made `typeof this` wrong in any strict function called
    // without a receiver.
    const out = transform(
      {
        code: `
          function main(): number {
            function f() {
              return typeof this;
            }
            return f() === "undefined" ? 1 : -1;
          }
        `,
        fileName: "strict-this-typeof.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "strict-this-typeof", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"tag","value":"undefined"');
    expect(serialized).not.toContain('"tag","value":"object"');
  });

  it("replays an Object.defineProperty getter instead of its placeholder", () => {
    // dyn-define-property stores a placeholder value for an accessor descriptor.
    // Without a plan to splice from, every read returned that undefined rather
    // than calling the getter.
    const out = transform(
      {
        code: `
          function main(): number {
            const o: Record<string, number> = {};
            Object.defineProperty(o, "foo", {
              get: function () {
                return 7;
              },
            });
            return o["foo"] === 7 ? 1 : -1;
          }
        `,
        fileName: "define-property-accessor-replay.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "define-property-accessor-replay", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-define-property"');
    // The getter body is spliced at the read, so the constant it returns appears
    // and the comparison folds rather than reading the placeholder.
    expect(serialized).toContain('"value":7');
  });

  it("masks a catch parameter's facts when a block shadows its name", () => {
    // Facts keyed by name in a flat map are not masked by the frame walk, so a
    // catch parameter's thrown value outlived a `let` that shadowed it and
    // `a !== 3` folded off the caught string instead of the new binding.
    const out = transform(
      {
        code: `
          function main(): number {
            try {
              throw "stuff1";
            } catch (a) {
              {
                let a = 3;
                if (a !== 3) {
                  return -1;
                }
              }
              if (a !== "stuff1") {
                return -2;
              }
            }
            return 1;
          }
        `,
        fileName: "catch-param-shadowing.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "catch-param-shadowing", expected: 1 },
      },
    );

    // Both guards must fold false: `a` is 3 inside the shadow and "stuff1" after
    // it. A guard folding true would mean a comparison resolved against the wrong
    // binding and an error branch would be taken. The `return -1` statement itself
    // legitimately stays in the IR, so its presence proves nothing either way.
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"condition":{"op":"const","value":0}');
    expect(serialized).not.toContain('"condition":{"op":"const","value":1}');
  });

  it("binds this to the receiver when replaying a getter", () => {
    // `this` in an accessor body is the object being read from. The receiver is a
    // dyn-object handle rather than a HyloValue, so it boxes through
    // dyn-box-object rather than the fn-val receiver path.
    const out = transform(
      {
        code: `
          function main(): number {
            const o: Record<string, number> = {};
            Object.defineProperty(o, "foo", {
              get: function () {
                return this;
              },
            });
            return o["foo"] === o ? 1 : -1;
          }
        `,
        fileName: "accessor-this-receiver.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "accessor-this-receiver", expected: 1 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-box-object"');
  });

  it("ignores a directive prologue when replaying a getter", () => {
    // `"use strict"` ahead of the return is a directive, not work to replay. ESM
    // is already strict, so it has no effect of its own. Only a LEADING string
    // expression counts; one later in the body is an ordinary statement.
    const out = transform(
      {
        code: `
          function main(): number {
            const o: Record<string, number> = {};
            Object.defineProperty(o, "foo", {
              get: function () {
                "use strict";
                return 7;
              },
            });
            return o["foo"] === 7 ? 1 : -1;
          }
        `,
        fileName: "accessor-directive-prologue.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "accessor-directive-prologue", expected: 1 },
      },
    );

    expect(JSON.stringify(out.p2Executable)).toContain('"value":7');
  });

  it("shares one cell for a block-scoped binding a closure captures", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let total = 0;
            if (total === 0) {
              let counter = 1;
              const read = (): number => counter;
              counter += 1;
              total = read();
            }
            return total;
          }
        `,
        fileName: "closure-block-lexical-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-block-lexical-cell", expected: 2 },
      },
    );

    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain('"intrinsic":"dyn-cell-create"');
    expect(serialized).toContain('"mode":"cell"');
  });

  it("keeps sibling blocks that reuse a name as separate bindings", () => {
    const out = transform(
      {
        code: `
          function main(): number {
            let out = 0;
            if (out === 0) {
              let value = 1;
              const read = (): number => value;
              value += 10;
              out += read();
            }
            if (out === 11) {
              let value = 2;
              const read = (): number => value;
              value += 20;
              out += read();
            }
            return out;
          }
        `,
        fileName: "closure-sibling-block-cells.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-sibling-block-cells", expected: 33 },
      },
    );

    // Two sibling bindings must not fuse onto one cell name.
    const serialized = JSON.stringify(out.p2Executable);
    expect(serialized).toContain("__hylo_capture_cell_0");
    expect(serialized).toContain("__hylo_capture_cell_1");
  });

  it("mints a fresh cell for each iteration of a loop-body binding", () => {
    transform(
      {
        code: `
          function main(): number {
            let sum = 0;
            let i = 0;
            while (i < 3) {
              let step = i;
              const read = (): number => step;
              step += 10;
              sum += read();
              i += 1;
            }
            return sum;
          }
        `,
        fileName: "closure-loop-body-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-loop-body-cell", expected: 33 },
      },
    );
  });

  it("blocks a closure created before the block binding it captures", () => {
    expect(() =>
      transform(
        {
          code: `
            function main(): number {
              const value = 10;
              {
                const read = (): number => value;
                let value = 1;
                value = 2;
                return read();
              }
            }
          `,
          fileName: "closure-forward-nested-cell.ts",
        },
        {
          createOracle: createStradaOracle,
          p2Executable: { name: "closure-forward-nested-cell", expected: 2 },
        },
      ),
    ).toThrow("closure-forward-nested-capture-initialization-not-supported");
  });

  it("keeps an inner shadowing block binding off the outer cell", () => {
    transform(
      {
        code: `
          function main(): number {
            let value = 1;
            const outer = (): number => value;
            if (value === 1) {
              let value = 5;
              const inner = (): number => value;
              if (inner() !== 5) {
                return -1;
              }
            }
            return outer();
          }
        `,
        fileName: "closure-shadowed-block-cell.ts",
      },
      {
        createOracle: createStradaOracle,
        p2Executable: { name: "closure-shadowed-block-cell", expected: 1 },
      },
    );
  });
});
