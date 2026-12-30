// Bun owns parsing for excluded files and JSX. Hylo transforms plain JS and TS
// in onLoad, with the same pass options as the Vite adapter.
import type { BunPlugin } from "bun";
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
  selectModulePasses,
  shouldTransform,
  transform,
} from "@hylo/core";
import { createStradaOracle } from "@hylo/oracle-strada";

const FILTER = /\.m?[jt]s$/;

export interface HyloBunOptions {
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

/** Build a Bun plugin with an explicit pipeline, scope config, and/or sink. */
export function hyloBun(options: HyloBunOptions = {}): BunPlugin {
  const config = resolveConfig(options.config);
  const passes = options.passes ?? defaultOptimizationPasses;
  return {
    name: "hylo",
    setup(build) {
      build.onLoad({ filter: FILTER }, async (args) => {
        // An empty onLoad result delegates to the next plugin or Bun's loader.
        if (isDeclarationInput(args.path) || !shouldTransform(args.path, config)) return;
        if (args.loader !== "ts" && args.loader !== "js" && args.loader !== "jsx") return;

        // Bun.build({ files }) can override a real file with the same path.
        const input = build.config.files?.[args.path] ?? Bun.file(args.path);
        const code =
          typeof input === "string"
            ? input
            : input instanceof Blob
              ? await input.text()
              : new TextDecoder().decode(input);
        if (hasIgnoreDirective(code)) return;
        const source = { code, fileName: args.path };
        const selected = selectModulePasses(source, {
          createOracle: createStradaOracle,
          config,
          passes,
          onTypedScript: options.onTypedScript,
        });
        if (
          options.preserveUnchanged &&
          selected.every((pass) => pass.mayApply?.(code, args.path) === false)
        )
          return;
        const result = transform(source, {
          createOracle: createStradaOracle,
          config,
          passes: selected,
          ...(options.strategy ? { strategy: options.strategy } : {}),
          ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
        });
        if (options.onDecisions && result.decisions.length > 0) {
          options.onDecisions(args.path, result.decisions);
        }
        if (options.onTimings) options.onTimings(args.path, result.timings);
        if (options.onP2Facts) options.onP2Facts(args.path, result.p2Facts);
        if (
          options.preserveUnchanged &&
          !result.decisions.some(({ status }) => status === "applied")
        )
          return;
        return { contents: result.code, loader: args.loader === "jsx" ? "jsx" : "js" };
      });
    },
  };
}

/** The default Bun plugin with the JavaScript optimization pipeline. */
export const hyloBunPlugin: BunPlugin = hyloBun();
