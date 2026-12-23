import { describe, expect, it } from "vitest";
import { createStradaOracle } from "@hylo/oracle-strada";
import { transform } from "../src/transform.ts";

function lowerExecutable(code: string, name: string, expected = 0) {
  return transform(
    { code, fileName: `${name}.ts` },
    {
      createOracle: createStradaOracle,
      p2Executable: { name, expected },
    },
  ).p2Executable;
}

describe("P2 executable subset gate", () => {
  it("passes the supported closed scalar surface", () => {
    const executable = lowerExecutable(
      `
        export function main(): number {
          let total = 0;
          const scale = 3;
          for (let i = 0; i < 5; i += 1) {
            total += i * scale;
          }
          return total;
        }
      `,
      "p2-subset-supported-scalar-loop",
      30,
    );

    expect(executable?.entry.statements.length).toBeGreaterThan(0);
    expect(JSON.stringify(executable)).not.toContain("dyn-call");
  });

  it("rejects entry parameters with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(value: number): number {
            return value;
          }
        `,
        "p2-subset-entry-param",
      ),
    ).toThrow("P1 executable export requires entry main to have no parameters");
  });

  it("packs fixed rest helper arguments into an array parameter", () => {
    const executable = lowerExecutable(
      `
          function take(...values: number[]): number {
            return values.length;
          }

          export function main(): number {
            return take(1, 2);
          }
        `,
      "p2-subset-rest-helper-param",
    );

    expect(JSON.stringify(executable.entry.statements)).toContain('"op":"array"');
  });

  it("rejects non-loop labels with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            done: return 1;
          }
        `,
        "p2-subset-non-loop-label",
      ),
    ).toThrow(
      'labeled-non-loop-not-supported: label "done" targets a non-loop statement (ReturnStatement)',
    );
  });

  it("rejects debugger statements with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            debugger;
            return 1;
          }
        `,
        "p2-subset-debugger",
      ),
    ).toThrow("debugger-statement-not-supported");
  });

  it("rejects regular expression literals with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            const pattern = /hot-path/;
            return pattern ? 1 : 0;
          }
        `,
        "p2-subset-regex-literal",
      ),
    ).toThrow("unsupported P1 executable expression kind RegularExpressionLiteral");
  });

  it("rejects uninitialized const declarations with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            const value: number;
            return value;
          }
        `,
        "p2-subset-uninitialized-const",
      ),
    ).toThrow("P1 executable export supports initialized const declarations only");
  });

  it("passes supported switch statements without fallthrough", () => {
    const executable = lowerExecutable(
      `
        export function main(): number {
          switch (1) {
            case 1:
              return 1;
            default:
              return 0;
          }
        }
      `,
      "p2-subset-switch",
      1,
    );

    expect(JSON.stringify(executable.entry.statements)).toContain('"op":"if"');
  });

  it("rejects member update expressions with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            const values = [1];
            values[0]++;
            return values[0];
          }
        `,
        "p2-subset-member-update",
      ),
    ).toThrow("P1 executable export supports identifier update expressions only");
  });

  it("rejects spread calls without static length proof with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          function add(left: number, right: number): number {
            return left + right;
          }

          export function main(): number {
            const values = [1, 2];
            return add(...values);
          }
        `,
        "p2-subset-spread-call",
      ),
    ).toThrow("spread-call-args-no-static-length");
  });

  it("rejects helper calls with too many arguments with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          function add(left: number, right: number): number {
            return left + right;
          }

          export function main(): number {
            return add(1, 2, 3);
          }
        `,
        "p2-subset-helper-arity",
      ),
    ).toThrow("P1 executable export call to add has 3 arguments, expected 2");
  });

  it("rejects unresolved helper calls with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            return missing(1);
          }
        `,
        "p2-subset-unknown-helper",
      ),
    ).toThrow("P1 executable export cannot lower call to unknown helper missing");
  });

  it("folds typeof on a declared class to function, and an unknown name to undefined", () => {
    // A class declaration is elided from the IR and creates no local binding, so this
    // read it as unresolvable and folded `typeof C` to "undefined". Compared against
    // "function" that became a confident false rather than a frontier.
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value as Record<string, unknown>)
                .filter(([key]) => key !== "span")
                .map(([key, entry]) => [key, strip(entry)]),
            )
          : value;

    const declaredClass = lowerExecutable(
      `
        export function main(): number {
          class C {}
          return typeof C === "function" ? 1 : 0;
        }
      `,
      "p2-subset-typeof-declared-class",
      1,
    );
    expect(JSON.stringify(strip(declaredClass.entry.statements))).toContain(
      '"condition":{"op":"const","value":1}',
    );

    const unknownName = lowerExecutable(
      `
        export function main(): number {
          return typeof notDeclaredAnywhere === "undefined" ? 1 : 0;
        }
      `,
      "p2-subset-typeof-unknown-name",
      1,
    );
    expect(JSON.stringify(strip(unknownName.entry.statements))).toContain(
      '"condition":{"op":"const","value":1}',
    );
  });

  it("treats an uninitialized let as undefined, and forgets that once it is assigned", () => {
    // `let x;` and `let x = undefined;` bind the same value, but only the second used to
    // record the undefined kind. Without it the boxing helper fell through to a default
    // that treats a local as numeric, so comparing against undefined was false.
    const strip = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(strip)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value as Record<string, unknown>)
                .filter(([key]) => key !== "span")
                .map(([key, entry]) => [key, strip(entry)]),
            )
          : value;

    const uninitialized = lowerExecutable(
      `
        export function main(): number {
          let x;
          return x === undefined ? 1 : 0;
        }
      `,
      "p2-subset-uninitialized-let-is-undefined",
      1,
    );
    expect(JSON.stringify(strip(uninitialized.entry.statements))).toContain(
      '"condition":{"op":"const","value":1}',
    );

    // The kind fact must not outlive the assignment that replaces it. If it did, this
    // would fold the comparison the wrong way and turn a passing shape into a wrong
    // answer -- the exact failure this fix must not introduce.
    const reassigned = lowerExecutable(
      `
        export function main(): number {
          let x;
          x = 5;
          return x === undefined ? 1 : 0;
        }
      `,
      "p2-subset-assigned-let-is-not-undefined",
      0,
    );
    expect(JSON.stringify(strip(reassigned.entry.statements))).toContain(
      '"condition":{"op":"const","value":0}',
    );
  });

  it("refuses a class static block declaring a name that exists outside it", () => {
    // The block has its own variable and lexical environments. Lowered as an ordinary
    // block it aliases the outer binding and overwrites it, and the overwritten value
    // was then folded into a confident wrong answer at the next comparison.
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            let value = 1;
            class C {
              static {
                let value = 2;
              }
            }
            return value;
          }
        `,
        "p2-subset-static-block-shadow",
      ),
    ).toThrow(
      "P1 executable export does not support class-static-block-declaration-shadows-outer-binding-not-supported",
    );
  });

  it("still lowers a class static block whose declarations do not exist outside it", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            let value = 1;
            class C {
              static {
                let inner = 2;
              }
            }
            return value;
          }
        `,
        "p2-subset-static-block-no-shadow",
      ),
    ).not.toThrow();
  });

  it("refuses a for-of over a Map or Set whose body mutates the collection", () => {
    // The values snapshot this loop lowers to is taken once before the loop and
    // cannot observe a deletion or insertion made during traversal, which silently
    // produced a wrong iteration count rather than a frontier.
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            const seen = new Set<number>();
            seen.add(0);
            seen.add(1);
            let count = 0;
            for (const x of seen) {
              seen.delete(1);
              count += x;
            }
            return count;
          }
        `,
        "p2-subset-for-of-set-mutated",
      ),
    ).toThrow("P1 executable export does not support for-of-collection-mutated-during-traversal");
  });

  it("still lowers a for-of over a Set whose body leaves the collection alone", () => {
    expect(() =>
      lowerExecutable(
        `
          export function main(): number {
            const seen = new Set<number>();
            seen.add(0);
            seen.add(1);
            let count = 0;
            for (const x of seen) {
              count += x;
            }
            return count;
          }
        `,
        "p2-subset-for-of-set-unmutated",
      ),
    ).not.toThrow();
  });

  it("rejects duplicate helper declarations with an exact diagnostic", () => {
    expect(() =>
      lowerExecutable(
        `
          function helper(): number {
            return 1;
          }

          function helper(): number {
            return 2;
          }

          export function main(): number {
            return helper();
          }
        `,
        "p2-subset-duplicate-helper",
      ),
    ).toThrow("P1 executable export does not support duplicate helper declaration helper");
  });
});
