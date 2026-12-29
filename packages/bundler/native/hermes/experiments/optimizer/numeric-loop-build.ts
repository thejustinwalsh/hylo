import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { numericLoopVersioningPass, transform } from "../../../../../core/src/index.ts";
import { createStradaOracle } from "../../../../../oracle-strada/src/index.ts";

const out = process.argv[2]!;
const code = await Bun.file(new URL("./numeric-loop.js", import.meta.url)).text();
for (const [name, passes] of [
  ["baseline", []],
  ["versioned", [numericLoopVersioningPass]],
] as const) {
  const result = transform(
    { code, fileName: "numeric-loop.js" },
    { createOracle: createStradaOracle, passes },
  );
  const applied = result.decisions.filter(({ status }) => status === "applied");
  if (name === "versioned" && applied.length !== 1)
    throw new Error("Expected one numeric loop version");
  writeFileSync(join(out, name + ".js"), result.code);
}
