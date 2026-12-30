import { createHash } from "node:crypto";
import { floatHermesPasses, typedHermesPasses } from "./ast/from-typescript.ts";
import { typedKernel } from "./typed-kernel.ts";
import type { HyloConfig } from "./config.ts";
import type { OracleFactory } from "./oracle.ts";
import type { Pass } from "./pass.ts";
import { transform, type TransformInput } from "./transform.ts";

/** Run before the host strips TypeScript or skips an unchanged JS module. */
export function selectModulePasses(
  input: TransformInput,
  {
    createOracle,
    config,
    passes,
    onTypedScript,
  }: {
    createOracle: OracleFactory;
    config: HyloConfig;
    passes: readonly Pass[];
    onTypedScript: ((code: string) => void) | undefined;
  },
): readonly Pass[] {
  const prepended: Pass[] = [];
  function collect(typed: Pass) {
    const unit = transform(input, { createOracle, config, passes: [typed], output: "typescript" });
    if (!unit.decisions.some((row) => row.status === "applied")) return false;
    // The host concatenates fragments. Only a standalone file may start with an interpreter directive.
    onTypedScript?.(unit.code.replace(/^#![^\r\n]*/, ""));
    return true;
  }
  const slot = (source: string) => createHash("sha256").update(source).digest("hex").slice(0, 32);
  const simd = config.simd === true && input.code.includes("@hyloSimd");
  const typedFloatArrays =
    !!onTypedScript && config.typedFloatArrays === true && input.code.includes("@hyloTypedFloat");
  if (simd || typedFloatArrays) {
    const { typed, dispatch } = floatHermesPasses(
      { simd, typedFloatArrays },
      (source) => "__hyloFloat_" + slot(source),
    );
    const installed = typedFloatArrays && collect(typed);
    if (simd || installed) prepended.push(dispatch);
  }
  if (!onTypedScript) return prepended.length ? [...prepended, ...passes] : passes;
  const moduleOptIn = input.fileName.endsWith(".hermes.ts");
  if (moduleOptIn || /@hyloTyped\b/.test(input.code)) {
    // Identical, closed kernels can share a slot. Never embed a checkout path.
    const { typed, dispatch } = typedHermesPasses(
      typedKernel,
      moduleOptIn,
      (source) => "__hyloNumeric_" + slot(source),
      simd,
      typedFloatArrays,
    );
    if (collect(typed)) prepended.push(dispatch);
  }
  return prepended.length ? [...prepended, ...passes] : passes;
}
