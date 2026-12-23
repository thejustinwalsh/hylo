// Run with bun examples/optimizer/fold.ts from the repository root.
import { simplifyPass, transform } from "../../packages/core/src/index.ts";
import { createStradaOracle } from "../../packages/oracle-strada/src/index.ts";

const source = "export const answer: number = 6 * 7;";
const result = transform(
  { code: source, fileName: "answer.ts" },
  { createOracle: createStradaOracle, passes: [simplifyPass] },
);

console.log(result.code.trim());
for (const decision of result.decisions) {
  console.log(decision.optimization, decision.status);
}
