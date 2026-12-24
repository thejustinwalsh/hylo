// Builds the Match-3D example, plays it from another folder and checks its size.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
    play: join(repository, "packages/host/blitz-dom/play-match3d.ts"),
    // Only the menu. The recordings in the game's folder have to cover the rest.
    shaderSeconds: 1,
  });
  console.log(describe(result));
  if (sources() !== before) throw new Error("The build changed the game's files");
  if (result.dynamic.length) throw new Error("The game reads the window by a run-time name");
  if (result.executableBytes > MAX_EXECUTABLE_BYTES)
    throw new Error(`The executable is larger than ${MAX_EXECUTABLE_BYTES / 1e6} MB`);

  const moved = join(folder, "moved");
  renameSync(join(folder, "built"), moved);
  const contents = join(moved, "match3d.app/Contents");
  const executable = join(contents, "MacOS/match3d");
  const output = execFileSync(executable, ["--hylo-offscreen"], {
    cwd: folder,
    env: {},
    encoding: "utf8",
    timeout: 90_000,
  });
  const report = JSON.parse(output.trim().split("\n").at(-1)!);
  if (report.errors.length) throw new Error(report.errors.join("\n"));
  console.log(JSON.stringify(report));

  // The game's recordings cover a play that the build did not see.
  if (typeof result.shaders === "string") throw new Error("No shaders: " + result.shaders);
  const { shaders } = report;
  if (!report.splash?.pipelines || report.splash.failures.length)
    throw new Error("The app did not prepare its pipelines: " + JSON.stringify(report.splash));
  if (
    !shaders?.pipelinesFromArchive ||
    !shaders.librariesLoaded ||
    shaders.rejected ||
    shaders.pipelinesCompiled
  )
    throw new Error("The app did not use its packed shaders: " + JSON.stringify(shaders));

  // A damaged archive is rejected, and the app compiles its pipelines as usual.
  const archive = join(
    contents,
    "Resources/shaders",
    readdirSync(join(contents, "Resources/shaders")).find((file) =>
      file.endsWith(".metalarchive"),
    )!,
  );
  const bytes = readFileSync(archive);
  bytes[bytes.length >> 1]! ^= 0xff;
  writeFileSync(archive, bytes);
  const damaged = JSON.parse(
    execFileSync(executable, ["--hylo-offscreen", "--hylo-seconds=3"], {
      cwd: folder,
      env: {},
      encoding: "utf8",
      timeout: 90_000,
    })
      .trim()
      .split("\n")
      .at(-1)!,
  );
  if (damaged.errors.length) throw new Error(damaged.errors.join("\n"));
  if (
    damaged.shaders.pipelinesFromArchive ||
    !damaged.shaders.pipelinesCompiled ||
    !damaged.shaders.rejected
  )
    throw new Error("A damaged archive was not rejected: " + JSON.stringify(damaged.shaders));
  console.log("damaged archive:", damaged.shaders.note);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
