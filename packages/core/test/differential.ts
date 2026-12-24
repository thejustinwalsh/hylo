import { createStradaOracle } from "@hylo/oracle-strada";
import { expect } from "vitest";
import type { Pass } from "../src/pass.ts";
import type { TransformOptions, TransformResult } from "../src/transform.ts";
import { transform } from "../src/transform.ts";

export type Outcome = { readonly value: unknown } | { readonly thrown: string };

/** Run a program that defines `probe()` and report its result or its error. */
export function execute(javascript: string): Outcome {
  try {
    return { value: new Function('"use strict";' + javascript + "\nreturn probe();")() };
  } catch (error) {
    return { thrown: error instanceof Error ? error.name : String(error) };
  }
}

export interface Differential {
  readonly expected: Outcome;
  readonly actual: Outcome;
  readonly result: TransformResult;
  /** Names of the optimizations that were applied. */
  readonly applied: readonly string[];
}

/**
 * Compile `code` with no passes and with `passes`, run both, and require the
 * same result or the same kind of error. The reference is the compiler's own
 * output, so type syntax is erased the same way on both sides.
 */
export function differential(
  code: string,
  passes: readonly Pass[],
  options: { fileName?: string; strategy?: TransformOptions["strategy"] } = {},
): Differential {
  const fileName = options.fileName ?? "probe.ts";
  const reference = transform({ code, fileName }, { createOracle: createStradaOracle });
  const result = transform(
    { code, fileName },
    {
      createOracle: createStradaOracle,
      passes,
      ...(options.strategy ? { strategy: options.strategy } : {}),
    },
  );
  const expected = execute(reference.code);
  const actual = execute(result.code);
  expect(actual, result.code).toStrictEqual(expected);
  return {
    expected,
    actual,
    result,
    applied: result.decisions.filter((d) => d.status === "applied").map((d) => d.optimization),
  };
}
