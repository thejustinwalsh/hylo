import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeShaders, packShaders, type ShaderManifest } from "../src/shaders.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A recording with two libraries, one archive and two WGSL modules. */
function capture() {
  const folder = mkdtempSync(join(tmpdir(), "hylo-shaders-"));
  folders.push(folder);
  mkdirSync(join(folder, "msl"));
  mkdirSync(join(folder, "wgsl"));
  writeFileSync(join(folder, "msl/aa.metal"), "fragment a");
  writeFileSync(join(folder, "msl/bb.metal"), "vertex b");
  writeFileSync(join(folder, "wgsl/0.wgsl"), "@vertex fn main() {}");
  writeFileSync(join(folder, "wgsl/1.wgsl"), "@fragment fn main() {}");
  writeFileSync(join(folder, "pipelines.0.metalarchive"), "archive");
  writeFileSync(join(folder, "pipelines.json"), JSON.stringify([{ kind: "render" }]));
  writeFileSync(
    join(folder, "capture.json"),
    JSON.stringify({
      os: "25A1",
      gpu: "Apple M4",
      libraries: [
        { key: "bb", msl: "msl/bb.metal", languageVersion: 196610, options: "196610.1.1.0" },
        { key: "aa", msl: "msl/aa.metal", languageVersion: 196610, options: "196610.1.1.0" },
      ],
      archives: [{ file: "pipelines.0.metalarchive", pipelines: 3 }],
    }),
  );
  return { folder, out: join(folder, "out") };
}

const manifest = (out: string) =>
  JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")) as ShaderManifest;
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

describe("packed shaders", () => {
  it("lists each file with its hash, in the recorded order", () => {
    const { folder, out } = capture();
    const summary = packShaders(folder, out);
    const { version, os, gpu, libraries, archives } = manifest(out);
    expect({ version, os, gpu }).toEqual({ version: 1, os: "25A1", gpu: "Apple M4" });
    expect(libraries.map(({ key }) => key)).toEqual(["bb", "aa"]);
    for (const { key, msl, metallib, options, path } of libraries) {
      expect(metallib).toBeUndefined();
      expect(msl).toEqual({ file: key + ".metal", sha256: sha256(join(out, key + ".metal")) });
      expect({ options, path }).toEqual({ options: "196610.1.1.0", path: "naga" });
    }
    expect(archives).toEqual([
      {
        file: "pipelines.0.metalarchive",
        sha256: sha256(join(out, "pipelines.0.metalarchive")),
        pipelines: 3,
      },
    ]);
    expect(summary).toMatchObject({
      modules: 2,
      pipelines: 1,
      libraries: 2,
      precompiledLibraries: 0,
      precompiledPipelines: 3,
      paths: { hylo: 0, naga: 2 },
      notes: [],
    });
    expect(summary.bytes).toBe(
      "fragment a".length +
        "vertex b".length +
        "archive".length +
        readFileSync(join(out, "manifest.json")).length,
    );
  });

  it("keeps a .metallib in place of the source, and the source when the compile fails", () => {
    const { folder, out } = capture();
    const summary = packShaders(folder, out, {
      metallib(source, output) {
        if (source.endsWith("aa.metal")) return false;
        writeFileSync(output, "compiled " + readFileSync(source, "utf8"));
        return true;
      },
    });
    const [compiled, source] = manifest(out).libraries;
    expect(compiled).toMatchObject({
      key: "bb",
      metallib: { file: "bb.metallib", sha256: sha256(join(out, "bb.metallib")) },
    });
    expect(compiled!.msl).toBeUndefined();
    expect(source).toMatchObject({ key: "aa", msl: { file: "aa.metal" } });
    expect(source!.metallib).toBeUndefined();
    expect(summary.precompiledLibraries).toBe(1);
    expect(summary.notes).toEqual([
      "1 shaders did not compile to a .metallib and compile when the app starts",
    ]);
  });

  it("labels the libraries that the Hylo shader compiler made", () => {
    const { folder, out } = capture();
    const summary = packShaders(folder, out, { hylo: new Set(["aa"]) });
    expect(summary.paths).toEqual({ hylo: 1, naga: 1 });
    expect(manifest(out).libraries.map(({ path }) => path)).toEqual(["naga", "hylo"]);
    expect(describeShaders(summary)).toContain("compiled by: Hylo shader compiler 1, naga 1");
  });
});
