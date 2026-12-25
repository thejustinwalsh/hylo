// Checks that hidden three.js objects compile before they are shown, and that
// the frame that shows them has the same pixels as without the change.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { linkPackages } from "./test/link-packages.ts";
import { buildPage } from "./src/build.ts";
import { hostCommand } from "./src/native-app.ts";
import type { StepReport } from "./src/script.ts";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-scenes-"));
try {
  const game = join(folder, "game");
  cpSync(join(repository, "packages/bundler/test/fixtures/hidden-objects"), game, {
    recursive: true,
  });
  linkPackages(join(repository, "examples/match-3d/node_modules"), game);
  const run = async (scenes: boolean) => {
    const dist = join(folder, scenes ? "with" : "without");
    await buildPage(game, dist, "none", scenes);
    const runner = hostCommand("blitz-dom/run.ts", join(folder, "lib"));
    const { stdout, stderr } = spawnSync(
      runner.command,
      [
        runner.script,
        join(dist, "index.html"),
        "--offscreen",
        "--play=" + join(repository, "packages/bundler/test/fixtures/hidden-objects/reveal.ts"),
        "--record-pipelines=" + dist + ".json",
        "--shot=" + dist + ".png",
      ],
      { env: runner.env, encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 26 },
    );
    const report = JSON.parse(stdout.trim().split("\n").at(-1) || "null") as {
      steps: StepReport[];
      errors: string[];
    } | null;
    if (!report || report.errors.length)
      throw new Error("The game failed: " + (report?.errors.join("\n") ?? stderr));
    const reveal = report.steps.find(({ name }) => name === "reveal")!.pipelines;
    return { reveal, image: readFileSync(dist + ".png") };
  };
  const without = await run(false);
  const with_ = await run(true);
  console.log(`pipelines made when shown: ${without.reveal} without, ${with_.reveal} with`);
  if (without.reveal < 3) throw new Error("The fixture no longer hides its objects");
  if (with_.reveal !== 0) throw new Error("A hidden object compiled only when it was shown");
  if (!with_.image.equals(without.image)) throw new Error("The frames differ");
  console.log("the frames are the same");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
