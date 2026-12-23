import { simplifyPass } from "../../packages/core/src/index.ts";
import { hyloBun } from "../../packages/plugin-bun/src/index.ts";

const result = await Bun.build({
  entrypoints: ["example.ts"],
  files: { "example.ts": "const answer: number = 6 * 7; console.log(answer);" },
  target: "node",
  plugins: [
    hyloBun({
      passes: [simplifyPass],
      onDecisions: (_, rows) => {
        for (const row of rows) console.log(row.optimization, row.status);
      },
    }),
  ],
});
if (!result.success) throw new AggregateError(result.logs, "Build failed");
console.log(await result.outputs[0].text());
