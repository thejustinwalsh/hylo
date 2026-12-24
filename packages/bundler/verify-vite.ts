// Builds a game with Vite and the plugin, as a game's own build script does,
// and runs the app that it makes.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "hylo-vite-"));
try {
  const game = join(folder, "game");
  cpSync(join(repository, "packages/bundler/test/fixtures/hidden-objects"), game, {
    recursive: true,
  });
  symlinkSync(join(repository, "examples/match-3d/node_modules"), join(game, "node_modules"));
  rmSync(join(game, "vite.config.js"));
  writeFileSync(
    join(game, "vite.config.ts"),
    `import { native } from ${JSON.stringify(join(repository, "packages/bundler/src/vite.ts"))};
export default {
  build: { target: "esnext" },
  plugins: [native({ name: "game", shaderSeconds: 1 })],
};
`,
  );
  execFileSync(process.execPath, [join(game, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: game,
    stdio: ["ignore", "ignore", "inherit"],
    timeout: 120_000,
  });
  if (!existsSync(join(game, "dist/index.html"))) throw new Error("There is no web build");
  const left = readdirSync(game).filter((name) => name.startsWith("dist-native."));
  if (left.length) throw new Error("The build left " + left.join(", "));

  const output = execFileSync(
    join(game, "dist-native/game"),
    ["--hylo-offscreen", "--hylo-seconds=2"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
  );
  const report = JSON.parse(output.trim().split("\n").at(-1)!) as {
    presented: number;
    errors: string[];
  };
  if (report.errors.length) throw new Error(report.errors.join("\n"));
  if (!report.presented) throw new Error("The app drew no frame");
  console.log(`vite build made the web page and an app that drew ${report.presented} frames`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
