import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { readHyloConfig, resolveConfig, shouldTransform } from "../src/config.ts";

const segment = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);
const packageName = fc.oneof(
  segment,
  fc.tuple(segment, segment).map(([scope, name]) => "@" + scope + "/" + name),
);
const options = { numRuns: 150, seed: 7291 };
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("transform eligibility", () => {
  it("accepts a match on the second include but refuses a path ending at node_modules", () => {
    const config = resolveConfig({ include: ["**/src/**", "**/lib/**"] });
    expect(shouldTransform("lib/example.ts", config)).toBe(true);
    expect(shouldTransform("src/node_modules", config)).toBe(false);
  });
  it("requires an opt-in for the nearest package on both slash conventions", () => {
    fc.assert(
      fc.property(packageName, packageName, (parent, child) => {
        const file = "node_modules/" + parent + "/node_modules/" + child + "/src/view.ts";
        const select = (name: string) => resolveConfig({ dependencies: [name] });
        for (const path of [file, "/root/" + file, "C:\\work\\" + file.replaceAll("/", "\\")]) {
          expect(shouldTransform(path, resolveConfig())).toBe(false);
          expect(shouldTransform(path, select(parent))).toBe(parent === child);
          expect(shouldTransform(path, select(child))).toBe(true);
        }
      }),
      options,
    );
  });
  it("matches whole directories and gives excludes precedence over includes", () => {
    fc.assert(
      fc.property(segment, (prefix) => {
        const config = resolveConfig({ include: ["**/src/**"], exclude: ["**/generated/**"] });
        expect(shouldTransform(prefix + "/src/index.ts", config)).toBe(true);
        expect(shouldTransform(prefix + "src/index.ts", config)).toBe(false);
        expect(shouldTransform(prefix + "/src/generated/index.ts", config)).toBe(false);
        expect(shouldTransform(prefix + "/src/ungenerated/index.ts", config)).toBe(true);
      }),
      options,
    );
  });
  it.each([
    "node_modules/foo",
    "node_modules/@group",
    "node_modules/@group/foo",
    "node_modules//file.ts",
  ])("rejects incomplete package paths %s", (path) => {
    expect(
      shouldTransform(path, resolveConfig({ dependencies: ["foo", "@group", "@group/foo"] })),
    ).toBe(false);
  });
  it("retains the inherited SIMD table and child version budget from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-cfg-"));
    scratch.push(dir);
    writeFileSync(
      join(dir, "base.json"),
      JSON.stringify({
        hylo: { sbbvVersionBudget: 2, simdTypes: { Point: { kind: "vector", lanes: 2 } } },
      }),
    );
    const child = join(dir, "tsconfig.json");
    writeFileSync(
      child,
      JSON.stringify({ extends: "./base", hylo: { sbbvVersionBudget: 5, include: ["src/**"] } }),
    );
    const config = readHyloConfig(child);
    expect(config.sbbvVersionBudget).toBe(5);
    expect(config.simdTypes.get("Point")).toEqual({ kind: "vector", lanes: 2, precision: "f64" });
    expect(resolveConfig(config)).toEqual(config);
    writeFileSync(
      child,
      JSON.stringify({
        extends: "./base",
        hylo: { simdTypes: { Pair: { kind: "vector", lanes: 2, precision: "f32" } } },
      }),
    );
    const overridden = readHyloConfig(child);
    expect(overridden.sbbvVersionBudget).toBe(2);
    expect([...overridden.simdTypes.keys()]).toEqual(["Pair"]);
    expect(overridden.simdTypes.get("Pair")?.precision).toBe("f32");
  });
});
