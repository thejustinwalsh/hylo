// Builds transfer.ts ahead of time with Bun and runs it: bun transfer-run.ts
import { join } from "node:path";

if (Bun.isStandaloneExecutable) {
  const { installWorkers } = await import("../worker.ts");
  const { transfers } = await import("./transfer.ts");
  const href = new URL("file:///app/index.html").href;
  Object.assign(globalThis, { location: new URL(href) });
  const module = new URL("./transfer-scope.ts", import.meta.url).href;
  installWorkers({ href, base: href, module: () => module });
  await transfers(new Worker("worker.js"), () => process.memoryUsage.rss());
} else {
  const outfile = join(import.meta.dir, "../../../../.reports/tmp/transfer");
  const { success, logs } = await Bun.build({
    entrypoints: ["transfer-run.ts", "transfer-scope.ts"].map((file) => join(import.meta.dir, file)),
    root: import.meta.dir,
    target: "bun",
    compile: { outfile, aot: true, trim: { remove: ["cli", "install", "serve", "test"] } },
  } as Bun.BuildConfig);
  if (!success) throw new AggregateError(logs);
  const run = Bun.spawnSync([outfile], { stdout: "inherit", stderr: "inherit", timeout: 100_000 });
  process.exitCode = run.exitCode ?? 1;
}
