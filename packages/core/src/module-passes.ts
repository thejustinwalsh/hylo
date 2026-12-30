import { createHash } from "node:crypto";
import { typedHermesPasses } from "./ast/from-typescript.ts";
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
  if (!onTypedScript) return passes;
  const moduleOptIn = input.fileName.endsWith(".hermes.ts");
  if (!moduleOptIn && !input.code.includes("@hyloTyped")) return passes;
  // Identical, closed kernels can share a slot. Never embed a checkout path.
  const { typed, dispatch } = typedHermesPasses(
    typedKernel,
    moduleOptIn,
    (source) => "__hyloNumeric_" + createHash("sha256").update(source).digest("hex").slice(0, 32),
  );
  const unit = transform(input, { createOracle, config, passes: [typed], output: "typescript" });
  if (!unit.decisions.some((row) => row.status === "applied")) return passes;
  // The host concatenates these fragments. Only a standalone file may
  // start with an interpreter directive.
  onTypedScript(unit.code.replace(/^#![^\r\n]*/, ""));
  return [dispatch, ...passes];
}
