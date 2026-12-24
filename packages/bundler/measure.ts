// Measures Match-3D's slowest frame with an empty Metal cache, with and without
// its prepared shaders, and records what the build made. Run it on an idle Mac:
//   node packages/bundler/measure.ts packages/bundler/reference.json
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "./src/build.ts";

const RUNS = 3;
const repository = fileURLToPath(new URL("../..", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-measure-"));
const cache = execFileSync("getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).trim();
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

/** One play. macOS keeps a Metal cache per bundle identifier, so a new one starts empty. */
function play(app: string, run: string, flags: string[]) {
  const id = `systems.hylo.measure.${process.pid}.${run}`;
  const bundle = join(folder, id + ".app/Contents");
  mkdirSync(bundle, { recursive: true });
  cpSync(app, join(bundle, "MacOS"), { recursive: true });
  writeFileSync(
    join(bundle, "Info.plist"),
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>match3d</string></dict></plist>`,
  );
  try {
    const output = execFileSync(join(bundle, "MacOS/match3d"), ["--hylo-offscreen", ...flags], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 120_000,
    });
    const report = JSON.parse(output.trim().split("\n").at(-1)!);
    if (report.errors.length) throw new Error(report.errors.join("\n"));
    return {
      slowestFrameMs: +report.gameMs.max.toFixed(1),
      medianFrameMs: +report.gameMs.median.toFixed(1),
      loaderMs: Math.round(report.splash.totalMs),
      preparedPipelines: report.splash.pipelines as number,
      compiledLibraries: report.shaders?.librariesCompiled as number | undefined,
    };
  } finally {
    rmSync(join(bundle, ".."), { recursive: true, force: true });
    if (existsSync(join(cache, id))) rmSync(join(cache, id), { recursive: true });
  }
}

try {
  const app = join(folder, "built");
  const result = await build({
    root: join(repository, "examples/match-3d"),
    out: app,
    name: "match3d",
    play: join(repository, "examples/ubrowser/blitz-dom/play-match3d.ts"),
  });
  if (typeof result.shaders === "string") throw new Error(result.shaders);
  const prepared: ReturnType<typeof play>[] = [];
  const unprepared: ReturnType<typeof play>[] = [];
  for (let run = 0; run < RUNS; run++) {
    prepared.push(play(app, "prepared" + run, []));
    unprepared.push(play(app, "unprepared" + run, ["--hylo-no-shaders"]));
  }
  const reference = {
    environment: {
      cpu: cpus()[0]!.model,
      darwin: release(),
      load: loadavg().map((value) => +value.toFixed(1)),
    },
    executableBytes: result.executableBytes,
    folderBytes: result.bytes,
    fonts: result.fonts,
    slowestFrameMs: {
      prepared: median(prepared.map((run) => run.slowestFrameMs)),
      unprepared: median(unprepared.map((run) => run.slowestFrameMs)),
    },
    runs: { prepared, unprepared },
  };
  const text = JSON.stringify(reference, null, 2) + "\n";
  if (process.argv[2]) writeFileSync(process.argv[2], text);
  console.log(text);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
