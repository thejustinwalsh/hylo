// `hylo record`: runs the game without compiling it and keeps the pipelines
// that each session creates.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { buildPage } from "./build.ts";
import { hostCommand } from "./native-app.ts";
import {
  emptyRecording,
  mergeRecordings,
  newPipelines,
  parseRecording,
  readRecordings,
  recordingFiles,
  RECORDINGS_FOLDER,
  writeRecording,
} from "./recordings.ts";
import type { StepReport } from "./script.ts";

export interface RecordOptions {
  readonly root: string;
  /** Scripts to run off screen, one session each. Without any, a window opens to play in. */
  readonly play: readonly string[];
  /** Also run every script in the game's recordings folder. */
  readonly scripts?: boolean;
  readonly seconds?: number;
  /** Write nothing, and fail when a session uses a pipeline that is not recorded. */
  readonly check: boolean;
  /** Drop the earlier recordings when every session ends without an error. */
  readonly replace?: boolean;
}

/** The steps in the report, which is the last line that the runner prints. */
function stepsOf(output: string): StepReport[] {
  try {
    const report = JSON.parse(output.trim().split("\n").at(-1)!) as { steps?: StepReport[] };
    return report.steps ?? [];
  } catch {
    return [];
  }
}

export async function record(options: RecordOptions): Promise<{ ok: boolean; added: number }> {
  const root = resolve(options.root);
  const folder = join(root, RECORDINGS_FOLDER);
  const old = options.replace && existsSync(folder) ? recordingFiles(folder) : [];
  let known = options.replace ? emptyRecording() : readRecordings(folder).recording;
  const written = new Set<string>();
  const scripts = options.play.map((script) => resolve(script));
  if (options.scripts) {
    const found = existsSync(folder)
      ? readdirSync(folder).filter((file) => /(?<!\.d)\.[jt]s$/.test(file))
      : [];
    if (!found.length) throw new Error("There are no scripts in " + folder);
    scripts.push(...found.sort().map((file) => join(folder, file)));
  }
  for (const script of scripts)
    if (!existsSync(script)) throw new Error("There is no script at " + script);
  const stage = mkdtempSync(join(tmpdir(), "hylo-record-"));
  let ok = true;
  let added = 0;
  try {
    const dist = join(stage, "dist");
    await buildPage(root, dist, "none");
    const runner = hostCommand("blitz-dom/run.ts", join(stage, "lib"));
    for (const script of scripts.length ? scripts : [undefined]) {
      const file = join(stage, "session.json");
      rmSync(file, { force: true });
      if (!script) console.log("Play the game. Close the window to finish the session.");
      const { status, stdout } = spawnSync(
        runner.command,
        [
          ...runner.arguments,
          runner.script,
          join(dist, "index.html"),
          "--record-pipelines=" + file,
          ...(script ? ["--offscreen", "--play=" + script] : []),
          ...(options.seconds === undefined ? [] : ["--seconds=" + options.seconds]),
        ],
        {
          stdio: ["ignore", "pipe", "inherit"],
          encoding: "utf8",
          maxBuffer: 1 << 28,
          env: runner.env,
        },
      );
      const label = script ? relative(process.cwd(), script) : "session";
      if (status !== 0) {
        ok = false;
        console.error(`${label}: the game reported an error. Pipelines up to then are kept.`);
      }
      for (const step of stepsOf(stdout))
        console.log(`  ${step.name}: ${step.pipelines} new pipelines, ${step.ms / 1000} s`);
      if (!existsSync(file)) continue;
      const session = parseRecording(readFileSync(file, "utf8"), label);
      const fresh = newPipelines(session, known);
      const count = Object.keys(fresh.pipelines).length;
      const total = Object.keys(session.pipelines).length;
      const missing = Object.keys(fresh.pipelines).filter(
        (key) => !Object.hasOwn(known.pipelines, key),
      ).length;
      // One that is only needed earlier than recorded is ready all the same.
      if (!count || (options.check && !missing)) {
        console.log(`${label}: ${total} pipelines, all recorded already`);
        continue;
      }
      added += missing;
      if (options.check) {
        ok = false;
        console.error(`${label}: ${missing} of ${total} pipelines are not recorded`);
      } else {
        const file = writeRecording(folder, fresh);
        written.add(file);
        const path = relative(process.cwd(), file);
        const earlier = count - missing;
        const moved = earlier ? `, ${earlier} now needed for the first picture` : "";
        console.log(`${label}: ${total} pipelines, ${missing} new${moved} in ${path}`);
      }
      known = mergeRecordings([known, fresh]);
    }
    if (ok && written.size) for (const file of old) if (!written.has(file)) unlinkSync(file);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return { ok, added };
}
