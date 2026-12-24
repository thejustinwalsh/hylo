// Builds the Match-3D example, plays it from another folder and checks its size.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, describe } from "./src/build.ts";

// A leak of the global object or a lost trim option adds 10 MB or more.
const MAX_EXECUTABLE_BYTES = 72e6;

const repository = fileURLToPath(new URL("../..", import.meta.url));
const root = join(repository, "examples/match-3d");
const sources = () => {
  const hash = createHash("sha256");
  const names = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.includes("node_modules"))
    .sort();
  for (const name of names) hash.update(name).update(readFileSync(name));
  return hash.digest("hex");
};

const folder = mkdtempSync(join(tmpdir(), "hylo-bundler-"));
try {
  const before = sources();
  const result = await build({
    root,
    out: join(folder, "built"),
    name: "match3d",
    play: join(repository, "examples/ubrowser/blitz-dom/play-match3d.ts"),
  });
  console.log(describe(result));
  if (sources() !== before) throw new Error("The build changed the game's files");
  if (result.dynamic.length) throw new Error("The game reads the window by a run-time name");
  if (result.executableBytes > MAX_EXECUTABLE_BYTES)
    throw new Error(`The executable is larger than ${MAX_EXECUTABLE_BYTES / 1e6} MB`);

  const moved = join(folder, "moved");
  renameSync(join(folder, "built"), moved);
  const output = execFileSync(join(moved, "match3d"), ["--hylo-offscreen"], {
    cwd: folder,
    env: {},
    encoding: "utf8",
    timeout: 90_000,
  });
  const report = JSON.parse(output.trim().split("\n").at(-1)!);
  if (report.errors.length) throw new Error(report.errors.join("\n"));
  console.log(JSON.stringify(report));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
