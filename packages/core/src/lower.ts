import type { TypeOracle } from "./oracle.ts";
import type { Artifact } from "./artifact.ts";
import type { HyloConfig } from "./config.ts";
import { resolveConfig } from "./config.ts";
import { computeNoTransformNodes } from "./analysis/no-transform.ts";
import { buildModuleGraph } from "./analysis/module-graph.ts";

/**
 * Wrap the oracle's compilation as an Artifact. In Unit 1 lowering is a wrap:
 * the typed AST plus the oracle plus an empty decision collector. Sugar lowering
 * and normalization land in later units; doing them now, before a pass needs the
 * normalized form, would be speculative.
 */
export function lower(
  oracle: TypeOracle,
  config: Partial<HyloConfig> = {},
  options: { readonly optimizationRound?: number } = {},
): Artifact {
  const sourceFile = oracle.getSourceFile();
  const resolvedConfig = resolveConfig(config);
  return {
    program: oracle.program,
    sourceFile,
    oracle,
    noTransformNodes: computeNoTransformNodes(sourceFile, oracle.checker, resolvedConfig),
    moduleGraph: buildModuleGraph(oracle.program, sourceFile),
    optimizationRound: options.optimizationRound ?? 1,
    decisions: [],
  };
}
