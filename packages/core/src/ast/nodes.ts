// The AST seam: hylo's own node shapes, so the lowering does not read
// TypeScript's. See docs/architecture.md.
//
// Two properties matter more than completeness:
//
//   1. `span` is a field on every node, not a side table. Part III needs a
//      per-statement {file,line,column} threaded into DILocation, and the IR
//      already carries one; carrying it here means the debugger work is
//      plumbing rather than a new lookup path.
//   2. `Unsupported` is what makes the migration incremental. Any node shape not
//      mirrored yet converts to `Unsupported` rather than failing, so a consumer
//      moves onto the seam before the seam covers the whole language. Consumers
//      already treat unrecognised forms conservatively -- that is the sound
//      default this codebase is built on -- so an unmirrored node behaves
//      exactly as an unrecognised one always did.
//
// THE LIMIT OF (2), AND IT IS SHARP. `Unsupported` carries no children, and
// `FunctionExpression` and `ArrowFunction` carry no body. That is safe for a
// JUDGEMENT consumer, which asks "is this true of this expression" and treats
// what it cannot see as the conservative answer -- `isProvablyPure` returns
// impure and is correct. It is NOT safe for a SEARCH consumer, which asks "find
// every X in this tree": an unmirrored node hides its children, so the search
// silently under-reports, and under-reporting looks exactly like a clean result.
//
// So: a judgement consumer may move onto the seam today. A search consumer
// (`analysis/material-slots.ts` scanning a whole file, `analysis/references.ts`
// walking for symbol uses) must wait for the statement mirror and a complete
// walker. Do not migrate one before then, and do not "fix" this by bolting
// children onto `Unsupported` while function bodies are still missing: that buys
// the appearance of completeness and not the fact of it.
//
// This file has no TypeScript import and must never gain one.

/** Where a node came from. Carried on every node; see (1) above. */
export interface Span {
  readonly file: string;
  /** 1-based, to match what a debugger and a human both expect. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
}

export interface NodeBase {
  readonly span: Span;
}

/**
 * Binary operators, spelled as source text. A closed set: the parser cannot
 * produce one that is not here, so a consumer switching on it is total.
 */
export type BinaryOperator =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "**"
  | "<"
  | ">"
  | "<="
  | ">="
  | "=="
  | "!="
  | "==="
  | "!=="
  | "&&"
  | "||"
  | "??"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | ">>>"
  | "in"
  | "instanceof"
  | ","
  // Assignment forms, kept as one arm because every consumer on the seam so far
  // treats them alike: they mutate.
  //
  // The first consumer that needs them split is already known:
  // `analysis/material-slots.ts` matches `<obj>.<slot> = <expr>` on the plain
  // `=` specifically, and would wrongly match `+=` against this arm. Split it
  // into "=" and the compound forms in the commit that migrates that file, not
  // before. Note that migrating it needs the statement mirror anyway, for the
  // reason in the header.
  | "assign";

export type PrefixOperator = "+" | "-" | "~" | "!" | "++" | "--";

export interface Identifier extends NodeBase {
  readonly kind: "Identifier";
  readonly text: string;
}

export interface NumericLiteral extends NodeBase {
  readonly kind: "NumericLiteral";
  readonly text: string;
}

export interface BigIntLiteral extends NodeBase {
  readonly kind: "BigIntLiteral";
  readonly text: string;
}

export interface StringLiteral extends NodeBase {
  readonly kind: "StringLiteral";
  readonly text: string;
}

/** A template with no substitutions. A template WITH them is not this. */
export interface NoSubstitutionTemplateLiteral extends NodeBase {
  readonly kind: "NoSubstitutionTemplateLiteral";
  readonly text: string;
}

export interface RegularExpressionLiteral extends NodeBase {
  readonly kind: "RegularExpressionLiteral";
  readonly text: string;
}

export interface BooleanLiteral extends NodeBase {
  readonly kind: "BooleanLiteral";
  readonly value: boolean;
}

export interface NullLiteral extends NodeBase {
  readonly kind: "NullLiteral";
}

export interface ThisExpression extends NodeBase {
  readonly kind: "ThisExpression";
}

/**
 * A function-valued expression. The body is not mirrored yet: no consumer on
 * the seam reads it, and mirroring a body it never looks at would be shape
 * invented ahead of need.
 */
export interface FunctionExpression extends NodeBase {
  readonly kind: "FunctionExpression";
}

export interface ArrowFunction extends NodeBase {
  readonly kind: "ArrowFunction";
}

export interface ParenthesizedExpression extends NodeBase {
  readonly kind: "ParenthesizedExpression";
  readonly expression: Expression;
}

/**
 * `x as T`, `<T>x`, `x!`, `x satisfies T`. One node because they are one thing
 * to every consumer: a type-level wrapper with no runtime effect. The specific
 * spelling is kept for a consumer that needs it later.
 */
export interface TypeOnlyExpression extends NodeBase {
  readonly kind: "TypeOnlyExpression";
  readonly spelling: "as" | "type-assertion" | "non-null" | "satisfies";
  readonly expression: Expression;
}

export interface PrefixUnaryExpression extends NodeBase {
  readonly kind: "PrefixUnaryExpression";
  readonly operator: PrefixOperator;
  readonly operand: Expression;
}

export interface BinaryExpression extends NodeBase {
  readonly kind: "BinaryExpression";
  readonly operator: BinaryOperator;
  readonly left: Expression;
  readonly right: Expression;
}

export interface ConditionalExpression extends NodeBase {
  readonly kind: "ConditionalExpression";
  readonly condition: Expression;
  readonly whenTrue: Expression;
  readonly whenFalse: Expression;
}

export interface PropertyAccessExpression extends NodeBase {
  readonly kind: "PropertyAccessExpression";
  readonly expression: Expression;
  /** The member name as written. Not resolved: see `PropertyFacts`. */
  readonly name: string;
}

export interface PropertyAssignment extends NodeBase {
  readonly kind: "PropertyAssignment";
  readonly initializer: Expression;
}

export interface ShorthandPropertyAssignment extends NodeBase {
  readonly kind: "ShorthandPropertyAssignment";
  readonly name: string;
}

/** A spread, in either an object or an array literal. */
export interface SpreadElement extends NodeBase {
  readonly kind: "SpreadElement";
  readonly expression: Expression;
}

/** Anything else an object literal can hold: methods, getters, setters. */
export interface UnsupportedMember extends NodeBase {
  readonly kind: "UnsupportedMember";
}

export type ObjectLiteralMember =
  | PropertyAssignment
  | ShorthandPropertyAssignment
  | SpreadElement
  | UnsupportedMember;

export interface ObjectLiteralExpression extends NodeBase {
  readonly kind: "ObjectLiteralExpression";
  readonly properties: readonly ObjectLiteralMember[];
}

export interface ArrayLiteralExpression extends NodeBase {
  readonly kind: "ArrayLiteralExpression";
  readonly elements: readonly (Expression | SpreadElement)[];
}

/**
 * A node shape the seam does not mirror yet. `description` is the source
 * construct's name, so a consumer that reports a blocking predicate can name it
 * exactly rather than saying "unknown" -- which is the difference the contract's
 * proof-frontier rule asks for.
 */
export interface Unsupported extends NodeBase {
  readonly kind: "Unsupported";
  readonly description: string;
}

export type Expression =
  | Identifier
  | NumericLiteral
  | BigIntLiteral
  | StringLiteral
  | NoSubstitutionTemplateLiteral
  | RegularExpressionLiteral
  | BooleanLiteral
  | NullLiteral
  | ThisExpression
  | FunctionExpression
  | ArrowFunction
  | ParenthesizedExpression
  | TypeOnlyExpression
  | PrefixUnaryExpression
  | BinaryExpression
  | ConditionalExpression
  | PropertyAccessExpression
  | ObjectLiteralExpression
  | ArrayLiteralExpression
  | SpreadElement
  | Unsupported;

export type AnyNode = Expression | ObjectLiteralMember;
