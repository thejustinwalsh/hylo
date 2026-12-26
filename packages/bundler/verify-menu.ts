// Builds a page without a canvas whose menus fade in, and checks that the loading screen does
// not wait for a picture that only comes behind it.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-menu-"));
try {
  const game = join(folder, "game");
  cpSync(here("test/fixtures/fade"), game, { recursive: true });
  const build = spawnSync(
    process.execPath,
    [here("src/cli.ts"), "build", game, "--no-app", "--shader-seconds", "0"],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (build.status !== 0) throw new Error("The page did not build");
  const { status, signal, stdout, stderr } = spawnSync(
    join(game, "dist-native/game"),
    ["--hylo-offscreen", "--hylo-seconds=1", `--hylo-data=${folder}`],
    { encoding: "utf8", timeout: 60_000 },
  );
  const said = stdout + stderr;
  if (status !== 0) throw new Error(`The game ended with ${status ?? signal}:\n${said}`);
  for (const menu of ["read", "painted"])
    if (!said.includes(`${menu}: 1 after`))
      throw new Error(`The menu "${menu}" did not fade in:\n${said}`);
  // The page gives up after 30 seconds, and a slow computer needs a few.
  const waited = Number(/"totalMs":([\d.]+)/.exec(said)?.[1]);
  if (!(waited < 15_000)) throw new Error(`The loading screen stayed for ${waited} ms:\n${said}`);
  console.log(`menu: it fades in, and the loading screen ends after ${Math.round(waited)} ms`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
