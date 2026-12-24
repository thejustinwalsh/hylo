// The pixel comparison between naga's libraries and the Hylo compiler's, on
// three pipelines recorded from the Match-3D example: a bloom pass with a
// texture, a lit Lambert material and a sprite.
//
// Run: bun native/shader/wgsl/verify.test.ts   (macOS with a Metal GPU)
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCapture, writeReplacements } from "./verify.ts";

if (process.platform !== "darwin") {
  console.log("SKIP wgsl pixel comparison (needs Metal)");
  process.exit(0);
}
const fixture = join(import.meta.dirname, "..", "testdata", "wgsl-capture");
const work = mkdtempSync(join(tmpdir(), "hylo-wgsl-test-"));
try {
  const verdicts = verifyCapture(fixture);
  assert.equal(verdicts.length, 3);
  for (const verdict of verdicts) {
    assert.ok(
      verdict.passed,
      `module ${verdict.module}: ${JSON.stringify({ ...verdict, hylo: undefined })}`,
    );
    assert.equal(verdict.sets, 12);
    assert.equal(verdict.differingValues, 0);
    assert.equal(verdict.entry, "main_");
  }
  // The inputs reach the shaders: the targets are not one flat colour.
  assert.ok(verdicts.some((verdict) => (verdict.variedTargets ?? 0) >= 6));

  // Only what passed is written, each with the hash that the app checks.
  assert.equal(writeReplacements(verdicts, work), 3);
  const listed = JSON.parse(readFileSync(join(work, "hylo.json"), "utf8")) as {
    version: number;
    libraries: { key: string; entry: string; file: string; sha256: string }[];
  };
  assert.equal(listed.version, 1);
  assert.deepEqual(
    listed.libraries.map((library) => library.key).sort(),
    verdicts.map((verdict) => verdict.key).sort(),
  );
  for (const library of listed.libraries)
    assert.match(readFileSync(join(work, library.file), "utf8"), /Hylo shader compiler/);

  // The comparison notices a shader that computes something else: here one
  // weight of the bloom pass's luminance, changed in its fourth digit.
  const changed = join(work, "changed");
  cpSync(fixture, changed, { recursive: true });
  const bloom = join(changed, "wgsl", "1.wgsl");
  const source = readFileSync(bloom, "utf8");
  assert.ok(source.includes("0.2126"));
  writeFileSync(bloom, source.replace("0.2126", "0.2127"));
  const different = verifyCapture(changed);
  const bad = different.find((verdict) => verdict.module === 1)!;
  assert.equal(bad.passed, false);
  assert.ok((bad.differingValues ?? 0) > 0);
  assert.equal(different.filter((verdict) => verdict.passed).length, 2);
  assert.equal(writeReplacements(different, join(work, "out")), 2);

  // A module the compiler refuses is reported and keeps naga's library.
  writeFileSync(bloom, source.replace("smoothstep(", "quantizeToF16("));
  const refused = verifyCapture(changed).find((verdict) => verdict.module === 1)!;
  assert.equal(refused.passed, false);
  assert.match(refused.refused ?? "", /function quantizeToF16/);
  console.log(
    "PASS wgsl pixel comparison: 3 recorded pipelines match naga, a changed shader is caught",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
