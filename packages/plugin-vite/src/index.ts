// Per-module transform for Vite and Rollup. The host retains the full module ID
// for callbacks. The TypeScript oracle needs a filename ending in the real extension.
import type { Plugin } from "vite";
import type {
  DecisionRecord,
  HyloConfig,
  P2FactExport,
  Pass,
  TransformOptions,
  TransformTiming,
} from "@hylo/core";
import {
  defaultOptimizationPasses,
  isDeclarationInput,
  hasIgnoreDirective,
  resolveConfig,
  shouldTransform,
  transform,
  selectModulePasses,
} from "@hylo/core";
import { createStradaOracle } from "@hylo/oracle-strada";

export interface HyloPluginOptions {
  /** Collect isolated TypeScript startup code for a Static Hermes build. */
  readonly onTypedScript?: (code: string) => void;
  /** Scope config (include/exclude globs, per-dependency opt-in). Spec 12.4. */
  readonly config?: Partial<HyloConfig>;
  /** The JavaScript optimization pipeline. Pass [] to emit with no optimization. */
  readonly passes?: readonly Pass[];
  /** Leave modules with no applied rewrites to the host loader and its source maps. */
  readonly preserveUnchanged?: boolean;
  /** Optimization scheduling strategy. Defaults to the core single-pass path. */
  readonly strategy?: TransformOptions["strategy"];
  /** Maximum rounds when strategy is "fixpoint". */
  readonly maxRounds?: number;
  /** Called per transformed file with the decisions its passes recorded. */
  readonly onDecisions?: (fileName: string, decisions: readonly DecisionRecord[]) => void;
  /** Called per transformed file with compiler timing for observability. */
  readonly onTimings?: (fileName: string, timings: TransformTiming) => void;
  /** Called per transformed file with the P2 compiler-readiness fact packet. */
  readonly onP2Facts?: (fileName: string, facts: P2FactExport) => void;
}

// JSX and asset requests belong to their host loaders.
const TRANSFORMABLE = /\.m?[jt]s$/;
const ASSET_QUERY = /[?&](?:raw|url|worker|sharedworker)(?:[=&]|$)/;

export function hylo(options: HyloPluginOptions = {}): Plugin {
  const config = resolveConfig(options.config);
  const passes = options.passes ?? defaultOptimizationPasses;

  return {
    name: "hylo",
    enforce: "pre",
    transform(code, id) {
      const fileName = id.split(/[?#]/, 1)[0]!;
      if (!TRANSFORMABLE.test(fileName) || isDeclarationInput(fileName) || ASSET_QUERY.test(id))
        return null;
      if (!shouldTransform(fileName, config)) return null;
      if (hasIgnoreDirective(code)) return null;
      const selected = selectModulePasses(
        { code, fileName },
        {
          createOracle: createStradaOracle,
          config,
          passes,
          onTypedScript: options.onTypedScript,
        },
      );
      if (
        options.preserveUnchanged &&
        selected.every((pass) => pass.mayApply?.(code, fileName) === false)
      )
        return null;

      const result = transform(
        { code, fileName },
        {
          createOracle: createStradaOracle,
          config,
          passes: selected,
          ...(options.strategy ? { strategy: options.strategy } : {}),
          ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
        },
      );
      if (options.onDecisions && result.decisions.length > 0) {
        options.onDecisions(id, result.decisions);
      }
      if (options.onTimings) options.onTimings(id, result.timings);
      if (options.onP2Facts) options.onP2Facts(id, result.p2Facts);
      if (options.preserveUnchanged && !result.decisions.some(({ status }) => status === "applied"))
        return null;
      return { code: result.code, map: result.map ?? null };
    },
  };
}
