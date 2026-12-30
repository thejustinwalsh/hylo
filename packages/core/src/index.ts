// @hylo/core provides analysis, transforms and executable IR for the host adapters.
// Choose passes explicitly. The default pipeline only lowers and emits.
export type { TypeOracle, OracleFactory } from "./oracle.ts";
export type { DecisionRecord } from "./decision.ts";
export type { ProofTrace } from "./analysis/proof.ts";
export type { ModuleGraph, ModuleGraphEdge } from "./analysis/module-graph.ts";
export { buildModuleGraph } from "./analysis/module-graph.ts";
export type { Artifact } from "./artifact.ts";
export { recordDecision, siteOf } from "./artifact.ts";
export type { Pass } from "./pass.ts";
export { identityPass } from "./pass.ts";
export {
  defaultOptimizationPasses,
  optimizationPassesAssuming,
  targetPasses,
} from "./default-passes.ts";
export type { OptimizeTarget, TargetOptimization } from "./default-passes.ts";
export type { Assumptions } from "./analysis/evidence.ts";
export { lower } from "./lower.ts";
export { emit } from "./emit.ts";
export type { EmitOutput, EmitResult } from "./emit.ts";
export { transform } from "./transform.ts";
export type {
  TransformInput,
  TransformOptions,
  TransformResult,
  TransformRoundTiming,
  TransformTiming,
} from "./transform.ts";
export { buildP2FactExport, P2_FACTS_SCHEMA_VERSION, p2FactKind } from "./p2-facts.ts";
export type { P2CandidateFact, P2FactExport, P2FactKind, P2RoundFact } from "./p2-facts.ts";
export {
  buildShaderFactExport,
  projectShaderWorklist,
  SHADER_FACTS_SCHEMA_VERSION,
} from "./shader-facts.ts";
export type {
  ClosureDecl,
  DiscoveredMaterial,
  DiscoveredMaterialSlot,
  ShaderCandidateFact,
  ShaderFactExport,
  ShaderWorklist,
} from "./shader-facts.ts";
export { buildP1ExecutableExport, FRONTEND_PROGRAM_SCHEMA_VERSION } from "./p2-executable.ts";
export type {
  P1ExecutableExport,
  P1ExecutableExportOptions,
  P1ExecutableExpr,
  P1ExecutableStmt,
} from "./p2-executable.ts";
export type {
  HyloAppShellConfig,
  HyloMainWindow,
  HyloMainWindowOptions,
  HyloProjectConfig,
  HyloResizeEdge,
  HyloResolvedAppShellConfig,
  HyloResolvedProjectConfig,
  HyloResolvedWindowOptions,
  HyloWindowEventName,
  HyloWindowFrame,
  HyloWindowSize,
} from "./app-shell.ts";
export {
  DEFAULT_HYLO_WINDOW_OPTIONS,
  defineHyloConfig,
  resolveHyloProjectConfig,
} from "./app-shell.ts";
export * as analysis from "./analysis/index.ts";
export { scratchElisionPass } from "./passes/scratch-elision.ts";
export { shapeStabilizationPass } from "./passes/shape-stabilization.ts";
export { loopUnrollPass } from "./passes/loop-unroll.ts";
export { numericLoopVersioningPass } from "./passes/numeric-loop-versioning.ts";
export { loopBoundCachePass } from "./passes/loop-bound-cache.ts";
export { inlinePass } from "./passes/inline.ts";
export { hoistReusePass } from "./passes/hoist-reuse.ts";
export { simplifyPass } from "./passes/simplify.ts";
export { commandBufferSroaPass } from "./passes/command-buffer-sroa.ts";
export { shaderAotGatePass } from "./passes/shader-aot-gate.ts";
export type { HyloConfig, SimdTypeDecl } from "./config.ts";
export {
  DEFAULT_SBBV_VERSION_BUDGET,
  DEFAULT_EXCLUDE,
  DEFAULT_SIMD_TYPES,
  globToRegExp,
  hasIgnoreDirective,
  isDeclarationInput,
  readHyloConfig,
  resolveConfig,
  shouldTransform,
} from "./config.ts";
export { selectModulePasses } from "./module-passes.ts";
