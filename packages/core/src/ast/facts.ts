// Facts the seam cannot answer from syntax alone.
//
// The seam is a syntax tree, and almost everything the frontend asks is a
// syntax question. This file holds the exceptions. See docs/architecture.md.
//
// No TypeScript import here, and never one: the point is that a consumer
// depends on the QUESTION, not on who answers it.
//
// Every answer must rest on evidence in the code, never on a declared type. A
// type can be wrong, and untyped or minified code declares none. **Answer
// `false` when unsure.** Unknown means effectful, which is the sound direction
// and the spec-9.2 default the purity rule is built on.

import type {
  Expression,
  Identifier,
  PropertyAccessExpression,
  ShorthandPropertyAssignment,
  ThisExpression,
} from "./nodes.ts";

export interface PropertyFacts {
  /**
   * Does this access read a plain data property of an object that is certainly
   * there? Reading a getter or a proxy runs user code, and reading a property
   * of null throws. A declared type proves neither absent. The TypeScript
   * adapter accepts a property that a local object literal defines, on an
   * object that never leaves its binding.
   */
  isDataPropertyAccess(node: PropertyAccessExpression): boolean;

  /**
   * Is reading this name certain not to throw? A `let`, `const` or class
   * binding throws until its declaration has run, and `this` throws in a
   * derived constructor before `super()`.
   */
  isReadable(node: Identifier | ShorthandPropertyAssignment | ThisExpression): boolean;

  /**
   * Does this expression always give a number, string, boolean, null or
   * undefined? An operator on such values calls no `valueOf` or `toString`
   * and cannot throw.
   */
  isPlainPrimitive(node: Expression): boolean;
}

function isLiteralPrimitive(node: Expression): boolean {
  switch (node.kind) {
    case "NumericLiteral":
    case "StringLiteral":
    case "NoSubstitutionTemplateLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
      return true;
    case "ParenthesizedExpression":
    case "TypeOnlyExpression":
      return isLiteralPrimitive(node.expression);
    case "PrefixUnaryExpression":
      return node.operator !== "++" && node.operator !== "--" && isLiteralPrimitive(node.operand);
    default:
      return false;
  }
}

/**
 * The sound answer when nothing can resolve a name or a member: only a
 * literal is known. Useful for unit tests on a hand-built AST, and it is
 * exactly how a parser with no binder would behave.
 */
export const opaquePropertyFacts: PropertyFacts = {
  isDataPropertyAccess: () => false,
  isReadable: () => false,
  isPlainPrimitive: isLiteralPrimitive,
};
