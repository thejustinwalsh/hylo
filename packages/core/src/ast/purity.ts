// Provably-pure predicate, per spec section 9.2, on the AST seam.
//
// This is the same rule that lived in analysis/purity.ts against TypeScript's
// AST, moved onto hylo's own nodes. It is the first consumer on the seam and it
// is the demonstration of Stage 0's exit criterion: this file imports no
// parser, so the rule can be exercised against a hand-built AST.
//
// The rule itself is unchanged. An expression is pure only when every part of
// it is over a closed set of known-pure operations and known-pure data. The
// sound default is effectful: opaque user or library code is treated as having
// side effects until a proof or summary makes it transparent. That is what
// protects effectful value-shaped DSLs like TSL from being moved, reused, or
// elided.

import type { Expression } from "./nodes.ts";
import type { PropertyFacts } from "./facts.ts";
import type { BinaryOperator, PrefixOperator } from "./nodes.ts";

// Operators that never run user code: they compare identity or pick an operand.
const QUIET_BINARY_OPERATORS = new Set<BinaryOperator>(["===", "!==", "&&", "||", "??"]);

// Operators that convert an object operand by calling its `valueOf` or
// `toString`, and that can throw on a bigint or a symbol. They are pure only
// over operands known to be plain primitives.
// Deliberately excluded: assignment forms (they mutate), `instanceof` and `in`
// (they dispatch to Symbol.hasInstance / proxy traps and are reflective), and
// the comma operator.
const COERCING_BINARY_OPERATORS = new Set<BinaryOperator>([
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>",
]);

// `++` and `--` are excluded: they mutate their operand. `!` converts nothing.
const COERCING_PREFIX_OPERATORS = new Set<PrefixOperator>(["+", "-", "~"]);

/**
 * Is `node` provably free of side effects and safe to move, reuse, or elide?
 * Evaluating it runs no user code and cannot throw. Unknown forms are
 * proof-blocked as impure until a rule or summary covers them.
 */
export function isProvablyPure(node: Expression, facts: PropertyFacts): boolean {
  switch (node.kind) {
    // A literal or a closure has no side effect.
    case "NumericLiteral":
    case "BigIntLiteral":
    case "StringLiteral":
    case "NoSubstitutionTemplateLiteral":
    case "RegularExpressionLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
    case "FunctionExpression":
    case "ArrowFunction":
      return true;

    // Reading a binding has no side effect, but it throws before the
    // binding is initialized.
    case "Identifier":
    case "ThisExpression":
      return facts.isReadable(node);

    case "ParenthesizedExpression":
    case "TypeOnlyExpression":
      // `(x)`, `x as T`, `<T>x`, `x!`, `x satisfies T`: no runtime effect of
      // their own.
      return isProvablyPure(node.expression, facts);

    case "PrefixUnaryExpression":
      if (node.operator === "!") return isProvablyPure(node.operand, facts);
      return (
        COERCING_PREFIX_OPERATORS.has(node.operator) &&
        isProvablyPure(node.operand, facts) &&
        facts.isPlainPrimitive(node.operand)
      );

    case "BinaryExpression":
      if (!isProvablyPure(node.left, facts) || !isProvablyPure(node.right, facts)) return false;
      if (QUIET_BINARY_OPERATORS.has(node.operator)) return true;
      return (
        COERCING_BINARY_OPERATORS.has(node.operator) &&
        facts.isPlainPrimitive(node.left) &&
        facts.isPlainPrimitive(node.right)
      );

    case "ConditionalExpression":
      return (
        isProvablyPure(node.condition, facts) &&
        isProvablyPure(node.whenTrue, facts) &&
        isProvablyPure(node.whenFalse, facts)
      );

    case "PropertyAccessExpression":
      // Pure only if the object is pure AND the read hits a data property of
      // an object that is certainly there, not a getter, a proxy or null.
      return isProvablyPure(node.expression, facts) && facts.isDataPropertyAccess(node);

    case "ObjectLiteralExpression":
      return node.properties.every((prop) => {
        if (prop.kind === "PropertyAssignment") return isProvablyPure(prop.initializer, facts);
        if (prop.kind === "ShorthandPropertyAssignment") return facts.isReadable(prop);
        // Spread, methods, getters, setters: impure or reflective.
        return false;
      });

    case "ArrayLiteralExpression":
      return node.elements.every((el) => el.kind !== "SpreadElement" && isProvablyPure(el, facts));

    // Calls, new, await, yield, tagged templates, element access, templates
    // with substitutions, a spread outside a literal, and every shape the seam
    // does not mirror yet: presumed effectful.
    case "SpreadElement":
    case "Unsupported":
      return false;
  }
}
