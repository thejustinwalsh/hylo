import type { Pass } from "./pass.ts";
import { shapeStabilizationPass } from "./passes/shape-stabilization.ts";
import { commandBufferSroaPass } from "./passes/command-buffer-sroa.ts";
import { scratchElisionPass } from "./passes/scratch-elision.ts";
import { loopBoundCachePass } from "./passes/loop-bound-cache.ts";
import { loopUnrollPass } from "./passes/loop-unroll.ts";
import { inlinePass } from "./passes/inline.ts";
import { hoistReusePass } from "./passes/hoist-reuse.ts";
import { simplifyPass } from "./passes/simplify.ts";

/** The JavaScript optimization pipeline exercised by the game workload and host adapters. */
export const defaultOptimizationPasses: readonly Pass[] = Object.freeze([
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionPass,
  loopBoundCachePass,
  loopUnrollPass,
  inlinePass,
  hoistReusePass,
  simplifyPass,
]);
