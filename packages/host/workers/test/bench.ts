// Builds the transfer, stress and property programs ahead of time with Bun and runs one:
//   bun bench.ts <transfer | stress | property>
import { join } from "node:path";

const outfile = join(import.meta.dir, "../../../../.reports/tmp/worker-bench");
const files = ["bench-app.ts", "transfer-scope.ts", "stress-scope.ts"];
const { success, logs } = await Bun.build({
  entrypoints: files.map((file) => join(import.meta.dir, file)),
  root: import.meta.dir,
  target: "bun",
  compile: { outfile, aot: true, trim: { remove: ["cli", "install", "serve", "test", "interpreter"] } },
} as Bun.BuildConfig);
if (!success) throw new AggregateError(logs);
const run = Bun.spawnSync([outfile, process.argv[2] ?? "transfer"], { stdout: "inherit", stderr: "inherit" });
process.exitCode = run.exitCode;
