import * as ts from "typescript";

// Tier-3 developer assertions (spec section 10, tier 3). Where the analysis cannot
// prove a precondition but the developer knows it holds, a leading-comment directive
// asserts it and a pass may apply aggressively. The directive is `@hylo` followed
// by space-separated tokens, in a line or block comment immediately preceding the
// node:
//
//   // @hylo local
//   const scratch = makeThing()
//
//   /* @hylo local pure */
//
// An assertion is scoped to the node it annotates. This is the honest, opt-in form
// of trusting domain knowledge: nothing is assumed, the developer states it.

const DIRECTIVE = /@hylo\b([^*\n]*)/g;

export const HYLO_ACTION_TOKENS = [
  "inline",
  "sroa",
  "unroll",
  "optimize",
  "simplify",
  "no-transform",
  "dsl",
] as const;

export const HYLO_ASSERTION_TOKENS = [
  "local",
  "reuse",
  "monomorphic",
  "stable",
  "no-retain",
  "stable-length",
] as const;

export type HyloActionToken = (typeof HYLO_ACTION_TOKENS)[number];
export type HyloAssertionToken = (typeof HYLO_ASSERTION_TOKENS)[number];

export interface HyloDirectiveSet {
  /** Every token after `@hylo`, including unknown future tokens. */
  readonly tokens: ReadonlySet<string>;
  /** Manual transform requests. These request proof attempts, not unsound rewrites. */
  readonly actions: ReadonlySet<HyloActionToken>;
  /** Tier-3 precondition assertions. Passes must record these in decision evidence. */
  readonly assertions: ReadonlySet<HyloAssertionToken>;
  /** Tokens not in the current action/assertion vocabulary. Preserved for lint/docs. */
  readonly unknown: ReadonlySet<string>;
}

function tokenSet<T extends string>(tokens: readonly T[]): ReadonlySet<string> {
  return new Set(tokens);
}

const ACTION_TOKEN_SET = tokenSet(HYLO_ACTION_TOKENS);
const ASSERTION_TOKEN_SET = tokenSet(HYLO_ASSERTION_TOKENS);

function collectTokens(node: ts.Node, sourceFile: ts.SourceFile): Set<string> {
  const text = sourceFile.getFullText();
  const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
  const tokens = new Set<string>();
  for (const range of ranges) {
    const comment = text.slice(range.pos, range.end);
    DIRECTIVE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = DIRECTIVE.exec(comment)) !== null) {
      for (const token of match[1]!.trim().split(/\s+/)) {
        if (token.length > 0) tokens.add(token);
      }
    }
  }
  return tokens;
}

/** Structured `@hylo` directives on the leading comments of `node`. */
export function getDirectives(node: ts.Node, sourceFile: ts.SourceFile): HyloDirectiveSet {
  const tokens = collectTokens(node, sourceFile);
  const actions = new Set<HyloActionToken>();
  const assertions = new Set<HyloAssertionToken>();
  const unknown = new Set<string>();
  for (const token of tokens) {
    if (ACTION_TOKEN_SET.has(token)) {
      actions.add(token as HyloActionToken);
    } else if (ASSERTION_TOKEN_SET.has(token)) {
      assertions.add(token as HyloAssertionToken);
    } else {
      unknown.add(token);
    }
  }
  return { tokens, actions, assertions, unknown };
}

/** The set of raw directive tokens on the leading comments of `node` (may be empty). */
export function getAssertions(node: ts.Node, sourceFile: ts.SourceFile): Set<string> {
  return new Set(getDirectives(node, sourceFile).tokens);
}

/** Convenience: does `node` carry the given `@hylo` action token? */
export function hasAction(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  token: HyloActionToken,
): boolean {
  return getDirectives(node, sourceFile).actions.has(token);
}

/** Convenience: does `node` carry the given `@hylo` assertion token? */
export function hasAssertion(node: ts.Node, sourceFile: ts.SourceFile, token: string): boolean {
  return getAssertions(node, sourceFile).has(token);
}
