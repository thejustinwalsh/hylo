import type { Pass } from "./pass.ts";
import type { Assumptions } from "./analysis/evidence.ts";
import { createShapeStabilizationPass } from "./passes/shape-stabilization.ts";
import { createCommandBufferSroaPass } from "./passes/command-buffer-sroa.ts";
import { createScratchElisionPass } from "./passes/scratch-elision.ts";
import { createLoopBoundCachePass } from "./passes/loop-bound-cache.ts";
import { numericLoopVersioningPass } from "./passes/numeric-loop-versioning.ts";
import { loopUnrollPass } from "./passes/loop-unroll.ts";
import { inlinePass } from "./passes/inline.ts";
import { hoistReusePass } from "./passes/hoist-reuse.ts";
import { simplifyPass } from "./passes/simplify.ts";

/**
 * The pipeline, built on what the caller promises about the program. Each
 * pass rewrites only what the code and these promises prove.
 */
export function optimizationPassesAssuming(assumptions: Assumptions): readonly Pass[] {
  return Object.freeze([
    createShapeStabilizationPass(assumptions),
    createCommandBufferSroaPass(assumptions),
    createScratchElisionPass(assumptions),
    createLoopBoundCachePass(assumptions),
    loopUnrollPass,
    inlinePass,
    hoistReusePass,
    simplifyPass,
  ]);
}

/**
 * The JavaScript optimization pipeline exercised by the game workload and host
 * adapters. It assumes nothing, so it is safe on code it has never seen.
 */
export const defaultOptimizationPasses: readonly Pass[] = optimizationPassesAssuming({});

export type OptimizeTarget = "bun-aot" | "hermes-static" | "hermes-bytecode";

export interface TargetOptimization {
  readonly passes: readonly Pass[];
  readonly three: boolean;
}

const off: TargetOptimization = Object.freeze({ passes: Object.freeze([]), three: false });

/** Native bundler defaults. Enable a pass for a target after measuring a gain on that runtime. */
export const targetPasses: Readonly<Record<OptimizeTarget, TargetOptimization>> = Object.freeze({
  "bun-aot": off,
  "hermes-static": Object.freeze({
    passes: Object.freeze([numericLoopVersioningPass]),
    three: false,
  }),
  "hermes-bytecode": off,
});
