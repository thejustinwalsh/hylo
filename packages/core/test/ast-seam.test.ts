import { describe, expect, it } from "vitest";
import { isProvablyPure, opaquePropertyFacts } from "../src/ast/index.ts";
import type {
  Expression,
  PropertyAccessExpression,
  PropertyFacts,
  Span,
} from "../src/ast/index.ts";

// Stage 0's exit criterion, demonstrated: this file imports no parser and no
// TypeScript. The AST is written by hand, as data. If that stops being possible,
// the seam has leaked.
//
// docs/architecture.md

const span: Span = { file: "hand-built.ts", line: 1, column: 1 };

const id = (text: string): Expression => ({ kind: "Identifier", text, span });
const num = (text: string): Expression => ({ kind: "NumericLiteral", text, span });
const member = (object: Expression, name: string): PropertyAccessExpression => ({
  kind: "PropertyAccessExpression",
  expression: object,
  name,
  span,
});

/** Every member read is a plain data property. */
const allDataProperties: PropertyFacts = { isDataPropertyAccess: () => true };

describe("the AST seam", () => {
  it("builds and evaluates a rule with no parser at all", () => {
    // a - b
    const expr: Expression = {
      kind: "BinaryExpression",
      operator: "-",
      left: id("a"),
      right: id("b"),
      span,
    };
    expect(isProvablyPure(expr, opaquePropertyFacts)).toBe(true);
  });

  it("carries a span on every node, which is what Part III needs", () => {
    const node = member(id("v"), "x");
    expect(node.span.line).toBe(1);
    expect(node.span.file).toBe("hand-built.ts");
  });
});

describe("isProvablyPure on the seam", () => {
  it("accepts literals, bindings, `this` and closures", () => {
    for (const pure of [
      num("1"),
      id("a"),
      { kind: "StringLiteral", text: "s", span } as Expression,
      { kind: "BooleanLiteral", value: true, span } as Expression,
      { kind: "NullLiteral", span } as Expression,
      { kind: "ThisExpression", span } as Expression,
      { kind: "ArrowFunction", span } as Expression,
      { kind: "FunctionExpression", span } as Expression,
    ]) {
      expect(isProvablyPure(pure, opaquePropertyFacts)).toBe(true);
    }
  });

  it("rejects the operators that mutate or dispatch to user code", () => {
    // `in` and `instanceof` reach Symbol.hasInstance and proxy traps; assignment
    // mutates; comma is excluded.
    for (const operator of ["in", "instanceof", "assign", ","] as const) {
      const expr: Expression = {
        kind: "BinaryExpression",
        operator,
        left: id("a"),
        right: id("b"),
        span,
      };
      expect(isProvablyPure(expr, opaquePropertyFacts)).toBe(false);
    }
  });

  it("rejects a prefix `++`, which mutates, and accepts `-`, which does not", () => {
    const bump: Expression = {
      kind: "PrefixUnaryExpression",
      operator: "++",
      operand: id("i"),
      span,
    };
    const negate: Expression = {
      kind: "PrefixUnaryExpression",
      operator: "-",
      operand: id("i"),
      span,
    };
    expect(isProvablyPure(bump, opaquePropertyFacts)).toBe(false);
    expect(isProvablyPure(negate, opaquePropertyFacts)).toBe(true);
  });

  it("sees through parentheses and type-only wrappers", () => {
    const wrapped: Expression = {
      kind: "TypeOnlyExpression",
      spelling: "as",
      expression: { kind: "ParenthesizedExpression", expression: num("1"), span },
      span,
    };
    expect(isProvablyPure(wrapped, opaquePropertyFacts)).toBe(true);
  });

  it("turns a property read on the property fact, in both directions", () => {
    // This is the one query syntax cannot answer, and the whole reason the fact
    // is a provider rather than a call to a checker.
    const read = member(id("v"), "x");
    expect(isProvablyPure(read, allDataProperties)).toBe(true);
    expect(isProvablyPure(read, opaquePropertyFacts)).toBe(false);
  });

  it("stays impure when the object of a pure read is itself impure", () => {
    const read = member({ kind: "Unsupported", description: "CallExpression", span }, "x");
    expect(isProvablyPure(read, allDataProperties)).toBe(false);
  });

  it("accepts an object literal of pure initializers and shorthand", () => {
    const literal: Expression = {
      kind: "ObjectLiteralExpression",
      properties: [
        { kind: "PropertyAssignment", initializer: num("1"), span },
        { kind: "ShorthandPropertyAssignment", name: "y", span },
      ],
      span,
    };
    expect(isProvablyPure(literal, opaquePropertyFacts)).toBe(true);
  });

  it("rejects a spread, a method, a getter or a setter in an object literal", () => {
    for (const prop of [
      { kind: "SpreadElement" as const, expression: id("o"), span },
      { kind: "UnsupportedMember" as const, span },
    ]) {
      const literal: Expression = {
        kind: "ObjectLiteralExpression",
        properties: [prop],
        span,
      };
      expect(isProvablyPure(literal, opaquePropertyFacts)).toBe(false);
    }
  });

  it("rejects a spread inside an array literal but accepts pure elements", () => {
    const pure: Expression = {
      kind: "ArrayLiteralExpression",
      elements: [num("1"), id("a")],
      span,
    };
    const spread: Expression = {
      kind: "ArrayLiteralExpression",
      elements: [{ kind: "SpreadElement", expression: id("xs"), span }],
      span,
    };
    expect(isProvablyPure(pure, opaquePropertyFacts)).toBe(true);
    expect(isProvablyPure(spread, opaquePropertyFacts)).toBe(false);
  });

  it("treats an unmirrored node as effectful, which is what makes the migration safe", () => {
    // Any shape the seam does not model yet arrives as Unsupported and behaves
    // exactly as an unrecognised node always did: presumed effectful. It also
    // names the construct, so a consumer can report an exact blocking predicate.
    const call: Expression = { kind: "Unsupported", description: "CallExpression", span };
    expect(isProvablyPure(call, opaquePropertyFacts)).toBe(false);
    expect(call.description).toBe("CallExpression");
  });
});
