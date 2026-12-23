// Facts the seam cannot answer from syntax alone.
//
// The seam is a syntax tree, and almost everything the frontend asks is a
// syntax question. This file holds the exceptions, and today there is exactly
// one. See docs/architecture.md.
//
// No TypeScript import here, and never one: the point is that a consumer
// depends on the QUESTION, not on who answers it.

import type { PropertyAccessExpression } from "./nodes.ts";

export interface PropertyFacts {
  /**
   * Does this property access read a plain data property, rather than a getter
   * or setter? Purity turns on it, because reading an accessor runs user code.
   *
   * This is the one query in the frontend that syntax cannot answer: resolving
   * the member `b` in `a.b` needs the type of `a`. Under the TypeScript adapter
   * the checker answers it. A parser with a binder and no types cannot, and the
   * cost of that was measured, not guessed: forcing this to `false` takes the
   * optimization contract's inline statement-prefix fixture from applied=1 to
   * applied=0 and fails four unit tests, because property-read purity is what
   * lets the inliner hoist an argument into a temp instead of declining.
   *
   * **Answer `false` when unsure.** Unknown means impure, which is the sound
   * direction and the spec-9.2 default the purity rule is built on. An
   * implementation that cannot tell is correct, just less useful.
   *
   * Where this is heading: whether a property is a data property or an accessor
   * is a SHAPE question, and shape is what `shape-stabilization` and
   * `field-state` already compute. Stage 1b should take this over from the
   * checker, which removes the frontend's last type dependency.
   */
  isDataPropertyAccess(node: PropertyAccessExpression): boolean;
}

/**
 * The sound answer when nothing can resolve members: everything is opaque.
 * Useful for unit tests on a hand-built AST, and it is exactly how a
 * binder-only parser would behave.
 */
export const opaquePropertyFacts: PropertyFacts = {
  isDataPropertyAccess: () => false,
};
