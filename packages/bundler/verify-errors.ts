// Builds a page that makes every kind of error, and checks that the app goes on
// for a player and stops in a check.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-errors-"));
try {
  const game = join(folder, "game");
  cpSync(here("test/fixtures/errors"), game, { recursive: true });
  const build = spawnSync(
    process.execPath,
    [here("src/cli.ts"), "build", game, "--shader-seconds", "0"],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (build.status !== 0) throw new Error("The page did not build");
  const run = (...flags: string[]) =>
    spawnSync(
      join(game, "dist-native/game.app/Contents/MacOS/game"),
      ["--hylo-offscreen", `--hylo-data=${folder}`, ...flags],
      { encoding: "utf8", timeout: 30_000 },
    );
  const played = run();
  const said = played.stdout + played.stderr;
  if (played.status !== 0 || !said.includes("still here"))
    throw new Error(`The game ended with ${played.status ?? played.signal}:\n${said}`);
  for (const kind of [
    "logged",
    "in a frame",
    "in a timer",
    "in a listener",
    "in a promise",
    "at the end of a module",
  ])
    if (!said.includes(`error ${kind}`))
      throw new Error(`Nothing shows the error ${kind}:\n${said}`);
  for (const line of [
    "the next listener runs",
    "the page heard: error in a frame",
    "the page heard: error in a listener",
  ])
    if (!said.includes(line)) throw new Error(`Nothing shows "${line}":\n${said}`);
  if ((played.stderr.match(/error in a frame/g) ?? []).length > 3)
    throw new Error("An error in each frame is shown each time");
  const checked = run("--hylo-seconds=5");
  if (checked.status !== 1 || checked.stdout.includes("still here"))
    throw new Error(`A check went on after an error, and ended with ${checked.status}`);
  console.log("errors: a player keeps the game, and a check stops");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
