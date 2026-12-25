// Checks which pipelines a recording marks as `later`: those that follow a press
// on the game's picture, and none that follow a press on an HTML loading screen.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostCommand } from "./src/native-app.ts";
import { parseRecording } from "./src/recordings.ts";

const game = fileURLToPath(new URL("test/fixtures/first-press", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-recordings-"));
try {
  const file = join(folder, "session.json");
  const runner = hostCommand("blitz-dom/run.ts", join(folder, "lib"));
  const { status, stdout, stderr } = spawnSync(
    runner.command,
    [
      ...runner.arguments,
      runner.script,
      join(game, "index.html"),
      "--offscreen",
      "--play=" + join(game, "play.ts"),
      "--record-pipelines=" + file,
    ],
    { env: runner.env, encoding: "utf8", timeout: 60_000 },
  );
  if (status !== 0) throw new Error("The page failed: " + stdout + stderr);
  const { modules, pipelines } = parseRecording(readFileSync(file, "utf8"), "the session");
  const later = Object.values(pipelines)
    .filter((record) => record.later)
    .map(({ descriptor }) => modules[(descriptor.vertex as { module: string }).module]!);
  const all = Object.values(modules).join();
  if (!all.includes("1.0, 0.0, 0.0") || !all.includes("0.0, 1.0, 0.0"))
    throw new Error("The recording lacks a pipeline of the page");
  if (later.length !== 1 || !later[0]!.includes("0.0, 1.0, 0.0"))
    throw new Error("Wrong pipelines are marked as later: " + JSON.stringify(later));
  // The window must follow the page while its canvas stays as it is.
  const once = fileURLToPath(new URL("test/fixtures/draws-once", import.meta.url));
  const still = spawnSync(
    runner.command,
    [
      ...runner.arguments,
      runner.script,
      join(once, "index.html"),
      "--offscreen",
      "--play=" + join(once, "play.ts"),
    ],
    { env: runner.env, encoding: "utf8", timeout: 20_000 },
  );
  const report = JSON.parse(still.stdout?.trim().split("\n").at(-1) || "{}") as {
    documentPaints?: number;
  };
  if (still.status !== 0 || (report.documentPaints ?? 0) < 3)
    throw new Error("The page's text did not change: " + still.stdout + still.stderr);
  console.log(`1 of ${Object.keys(pipelines).length} pipelines is marked as later`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
