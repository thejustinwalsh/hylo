// nbody-build.ts <output> [pass ...]: nbody.ts, or $NBODY, as one script, after these passes.
import { defaultOptimizationPasses } from "../../../../../core/src/index.ts";
import { hyloBun } from "../../../../../plugin-bun/src/index.ts";

const [output, ...names] = process.argv.slice(2) as [string, ...string[]];
const passes = defaultOptimizationPasses.filter(
  ({ name }) => names.includes("all") || names.includes(name),
);
const counts: Record<string, number> = {};
const result = await Bun.build({
  entrypoints: [new URL(process.env.NBODY ?? "nbody.ts", import.meta.url).pathname],
  format: "iife",
  plugins: [
    hyloBun({
      passes,
      onDecisions(_file, decisions) {
        for (const { status, optimization } of decisions)
          if (status === "applied") counts[optimization] = (counts[optimization] ?? 0) + 1;
      },
    }),
  ],
});
await Bun.write(output, result.outputs[0]!);
console.log(names.join(" ") || "none", JSON.stringify(counts));
