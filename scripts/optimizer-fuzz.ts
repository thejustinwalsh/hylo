/**
 * Long differential fuzz run for the optimizer.
 *
 *   bun run fuzz -- --seed 1 --minutes 10
 *   bun run fuzz -- --seed 4242 --count 1        check one seed and print its program
 *
 * Seeds are checked in order from `--seed`. Each seed fixes one program and
 * every configuration it is checked under, so a failure is reproduced by its
 * seed alone. The run stops at the first failure, shrinks the program and
 * prints it. `--workers` (default 2) processes share the seeds.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkSeed, firstDifference, programForSeed } from "../packages/core/test/fuzz/check.ts";
import { optionsForSeed, render } from "../packages/core/test/fuzz/generator.ts";
import { shrink } from "../packages/core/test/fuzz/shrink.ts";

interface Arguments {
  seed: number;
  minutes: number;
  count: number;
  workers: number;
  worker: number | undefined;
  print: boolean;
  noShrink: boolean;
}

function parse(argv: readonly string[]): Arguments {
  const value = (name: string, fallback: number): number => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? Number(argv[index + 1]) : fallback;
  };
  const worker = argv.includes("--worker") ? value("worker", 0) : undefined;
  return {
    seed: value("seed", 1),
    minutes: value("minutes", 1),
    count: value("count", Number.POSITIVE_INFINITY),
    workers: Math.max(1, Math.min(2, value("workers", 2))),
    worker,
    print: argv.includes("--print"),
    noShrink: argv.includes("--no-shrink"),
  };
}

interface Report {
  seeds: number;
  skipped: number;
  runs: number;
  lastSeed: number;
  applied: Record<string, number>;
  failedSeed?: number;
}

/** Check seeds `first, first + step, ...` until the time or the count runs out. */
async function work(
  first: number,
  step: number,
  deadline: number,
  count: number,
  args: Arguments,
  stopped: () => boolean = () => false,
): Promise<Report> {
  const report: Report = { seeds: 0, skipped: 0, runs: 0, lastSeed: first, applied: {} };
  for (let seed = first; report.seeds < count && Date.now() < deadline; seed += step) {
    // Give a stop request from the parent a turn to arrive.
    await new Promise((resolve) => setImmediate(resolve));
    if (stopped()) break;
    const result = checkSeed(seed);
    report.seeds++;
    report.lastSeed = seed;
    report.runs += result.runs;
    if (result.skipped) report.skipped++;
    for (const [name, times] of result.applied) {
      report.applied[name] = (report.applied[name] ?? 0) + times;
    }
    if (result.failure) {
      report.failedSeed = seed;
      const options = optionsForSeed(seed);
      console.log(`\nFAILED seed ${seed} under "${result.failure.configuration}"`);
      console.log(`  options ${JSON.stringify(options)}`);
      console.log(`  fuse ${result.failure.fuse}`);
      console.log(firstDifference(result.failure.expected, result.failure.actual));
      if (!args.noShrink) {
        const small = shrink(programForSeed(seed), result.failure);
        console.log(
          `\nshrunk after ${small.tried} tries, fails under "${small.failure.configuration}":\n`,
        );
        console.log(small.source);
        console.log("optimized to:\n");
        console.log(small.failure.optimized);
        console.log(firstDifference(small.failure.expected, small.failure.actual));
      }
      console.log(`\nreproduce: bun run fuzz -- --seed ${seed} --count 1`);
      break;
    }
  }
  return report;
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  const deadline = Date.now() + args.minutes * 60_000;
  if (args.print) {
    console.log(render(programForSeed(args.seed)));
    return;
  }
  if (args.worker !== undefined) {
    // The check is synchronous, so the stop request is seen between seeds.
    let stop = false;
    process.on("message", (message) => {
      if (message === "stop") stop = true;
    });
    const report = await work(
      args.seed + args.worker,
      args.workers,
      deadline,
      args.count,
      args,
      () => stop,
    );
    process.send?.(report);
    process.disconnect?.();
    return;
  }
  const started = Date.now();
  let reports: Report[];
  if (args.workers === 1 || args.count < 4) {
    reports = [await work(args.seed, 1, deadline, args.count, args)];
  } else {
    const script = fileURLToPath(import.meta.url);
    const children: ReturnType<typeof fork>[] = [];
    reports = await Promise.all(
      Array.from({ length: args.workers }, (_unused, worker) => {
        return new Promise<Report>((resolve, reject) => {
          const child = fork(script, [
            "--seed",
            String(args.seed),
            "--minutes",
            String(args.minutes),
            "--count",
            String(Math.ceil(args.count / args.workers)),
            "--workers",
            String(args.workers),
            "--worker",
            String(worker),
            ...(args.noShrink ? ["--no-shrink"] : []),
          ]);
          children.push(child);
          let report: Report | undefined;
          let stopped = false;
          child.on("message", (message) => {
            report = message as Report;
            // One failure is enough. Stop the workers this run started.
            if (report.failedSeed !== undefined) {
              for (const other of children) {
                if (other !== child && other.exitCode === null) other.send("stop");
              }
            }
          });
          child.on("error", reject);
          child.on("exit", (code) => {
            if (report) resolve(report);
            else if (stopped || code === 0)
              resolve({ seeds: 0, skipped: 0, runs: 0, lastSeed: args.seed, applied: {} });
            else reject(new Error(`fuzz worker ${worker} exited with ${code} and no report`));
          });
          child.on("disconnect", () => {
            stopped = true;
          });
        });
      }),
    );
  }
  const applied: Record<string, number> = {};
  for (const report of reports) {
    for (const [name, times] of Object.entries(report.applied)) {
      applied[name] = (applied[name] ?? 0) + times;
    }
  }
  const total = (key: "seeds" | "skipped" | "runs") =>
    reports.reduce((sum, report) => sum + report[key], 0);
  const failed = reports.map((report) => report.failedSeed).filter((seed) => seed !== undefined);
  console.log(
    JSON.stringify(
      {
        firstSeed: args.seed,
        lastSeed: Math.max(...reports.map((report) => report.lastSeed)),
        seeds: total("seeds"),
        skipped: total("skipped"),
        programRuns: total("runs"),
        seconds: Math.round((Date.now() - started) / 1000),
        applied,
        failedSeeds: failed,
      },
      null,
      2,
    ),
  );
  process.exitCode = failed.length > 0 ? 1 : 0;
}

await main();
