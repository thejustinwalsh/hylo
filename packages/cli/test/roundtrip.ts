import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { main } from "../examples/squares.ts";

test("build links without running, run checks Node, and mismatches fail", () => {
  const dir = mkdtempSync(join(tmpdir(), "hylo-cli-"));
  const root = join(import.meta.dirname, "..");
  const executable = join(root, "src", "main.ts");
  const entry = join(root, "examples", "squares.ts");
  const args = ["--entry", entry, "--native-out-dir", dir];
  const expected = main();
  const wrong = String(expected + 1);
  try {
    // A combined compile-and-execute command would reject this metadata.
    const build = execFileSync(
      process.execPath,
      [executable, "build", ...args, "--native-expected", wrong],
      {
        encoding: "utf8",
      },
    );
    assert.doesNotMatch(build, /result=/);
    const binary = join(dir, "native-squares-main.inkwell");
    const program = JSON.parse(readFileSync(join(dir, "native-squares-main.json"), "utf8"));
    assert.equal(program.expected, expected + 1);
    assert.equal(
      execFileSync(binary, [], { encoding: "utf8", timeout: 5_000 }).trim(),
      String(expected),
    );

    const run = execFileSync(process.execPath, [executable, "run", ...args], { encoding: "utf8" });
    assert.match(run, new RegExp(`result=${expected} expected=${expected} reference=node`));
    const mismatch = spawnSync(
      process.execPath,
      [executable, "run", ...args, "--native-expected", wrong],
      {
        encoding: "utf8",
      },
    );
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, new RegExp(`result ${expected} did not match expected ${wrong}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
