// The AST seam. See docs/architecture.md.
//
// Consumers import node types, the facts they need, and rules written against
// them. The TypeScript adapter is deliberately NOT re-exported here: importing
// it should look like what it is, a step across the boundary.

export type * from "./nodes.ts";
export type { PropertyFacts } from "./facts.ts";
export { opaquePropertyFacts } from "./facts.ts";
export { isProvablyPure } from "./purity.ts";
