import { describe, expect, it } from "vitest";
import { writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  hasIgnoreDirective,
  readHyloConfig,
  resolveConfig,
  shouldTransform,
} from "../src/config.ts";
import { targetPasses } from "../src/default-passes.ts";

import { numericLoopVersioningPass } from "../src/passes/numeric-loop-versioning.ts";

it("enables numeric loop versioning for the default Static Hermes profile", () => {
  expect(targetPasses).toEqual({
    "bun-aot": { passes: [], three: false },
    "hermes-static": { passes: [numericLoopVersioningPass], three: false },
    "hermes-bytecode": { passes: [], three: false },
  });
});

describe("config / shouldTransform", () => {
  it("transforms application code by default", () => {
    expect(shouldTransform("/proj/src/app.ts", resolveConfig())).toBe(true);
  });

  it("leaves node_modules untouched by default", () => {
    expect(shouldTransform("/proj/node_modules/lodash/index.js", resolveConfig())).toBe(false);
  });

  it("transforms an opted-in dependency", () => {
    const config = resolveConfig({ dependencies: ["three"] });
    expect(shouldTransform("/proj/node_modules/three/src/math/Vector3.js", config)).toBe(true);
  });

  it("keeps configured no-transform DSL entry points", () => {
    const config = resolveConfig({ noTransformEntryPoints: ["buildShader"] });
    expect(config.noTransformEntryPoints).toEqual(["buildShader"]);
  });

  it("keeps configured optimize entry points", () => {
    const config = resolveConfig({ optimizeEntryPoints: ["step", "integrate"] });
    expect(config.optimizeEntryPoints).toEqual(["step", "integrate"]);
  });

  it("keeps SBBV versioning user configurable and defaults to three versions", () => {
    expect(resolveConfig().sbbvVersionBudget).toBe(3);
    expect(resolveConfig({ sbbvVersionBudget: 1 }).sbbvVersionBudget).toBe(1);
    expect(resolveConfig({ sbbvVersionBudget: 2 }).sbbvVersionBudget).toBe(2);
    expect(resolveConfig({ sbbvVersionBudget: 4 }).sbbvVersionBudget).toBe(4);
    expect(resolveConfig({ sbbvVersionBudget: 100 }).sbbvVersionBudget).toBe(100);
    expect(resolveConfig({ sbbvVersionBudget: 0 }).sbbvVersionBudget).toBe(3);
  });

  it("excludes TSL and three node paths even when three is opted in", () => {
    const config = resolveConfig({ dependencies: ["three"] });
    expect(shouldTransform("/proj/node_modules/three/src/nodes/Node.js", config)).toBe(false);
    expect(shouldTransform("/proj/foo.tsl.ts", config)).toBe(false);
  });

  it("leaves combined WebGPU bundles intact even when three is explicitly included", () => {
    const config = resolveConfig({ dependencies: ["three"], include: ["**/three/build/**"] });
    for (const file of ["three.webgpu.js", "three.webgpu.min.js", "three.webgpu.nodes.js"])
      expect(shouldTransform("/proj/node_modules/three/build/" + file, config)).toBe(false);
    expect(shouldTransform("/proj/node_modules/three/build/three.core.js", config)).toBe(true);
  });

  it("honors user exclude globs", () => {
    const config = resolveConfig({ exclude: ["**/generated/**"] });
    expect(shouldTransform("/proj/src/generated/big.ts", config)).toBe(false);
    expect(shouldTransform("/proj/src/app.ts", config)).toBe(true);
  });

  it("restricts to include globs when set", () => {
    const config = resolveConfig({ include: ["**/src/**"] });
    expect(shouldTransform("/proj/src/app.ts", config)).toBe(true);
    expect(shouldTransform("/proj/scripts/build.ts", config)).toBe(false);
  });

  it("detects the @hylo-ignore file directive", () => {
    expect(hasIgnoreDirective("// @hylo-ignore\nconst x = 1;")).toBe(true);
    expect(hasIgnoreDirective("/* @hylo-ignore */\nconst x = 1;")).toBe(true);
    expect(hasIgnoreDirective("const x = 1;")).toBe(false);
  });
});

describe("glob pattern extensions (D3)", () => {
  it("brace expansion: matches any of the listed extensions", () => {
    const config = resolveConfig({ include: ["**/*.{ts,js,mts}"] });
    expect(shouldTransform("/proj/src/app.ts", config)).toBe(true);
    expect(shouldTransform("/proj/src/app.js", config)).toBe(true);
    expect(shouldTransform("/proj/src/app.mts", config)).toBe(true);
    expect(shouldTransform("/proj/src/app.css", config)).toBe(false);
  });

  it("brace expansion: matches directory alternatives", () => {
    const config = resolveConfig({ include: ["**/{src,lib}/**/*.ts"] });
    expect(shouldTransform("/proj/src/app.ts", config)).toBe(true);
    expect(shouldTransform("/proj/lib/util.ts", config)).toBe(true);
    expect(shouldTransform("/proj/dist/app.ts", config)).toBe(false);
  });

  it("character class: matches any listed character", () => {
    const config = resolveConfig({ include: ["**/[abc].ts"] });
    expect(shouldTransform("/proj/a.ts", config)).toBe(true);
    expect(shouldTransform("/proj/b.ts", config)).toBe(true);
    expect(shouldTransform("/proj/c.ts", config)).toBe(true);
    expect(shouldTransform("/proj/d.ts", config)).toBe(false);
  });

  it("character class: range matches work", () => {
    const config = resolveConfig({ include: ["**/[a-z].ts"] });
    expect(shouldTransform("/proj/a.ts", config)).toBe(true);
    expect(shouldTransform("/proj/z.ts", config)).toBe(true);
    expect(shouldTransform("/proj/0.ts", config)).toBe(false);
  });

  it("character class: negation [!...] excludes listed characters", () => {
    const config = resolveConfig({ include: ["**/[!abc].ts"] });
    expect(shouldTransform("/proj/d.ts", config)).toBe(true);
    expect(shouldTransform("/proj/0.ts", config)).toBe(true);
    expect(shouldTransform("/proj/a.ts", config)).toBe(false);
  });
});

describe("tsconfig extends-chain reader (D4)", () => {
  function writeTsconfig(dir: string, name: string, content: object): string {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(content), "utf8");
    return path;
  }

  it("reads the hylo key from a standalone tsconfig.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-cfg-"));
    const path = writeTsconfig(dir, "tsconfig.json", {
      compilerOptions: { strict: true },
      hylo: { dependencies: ["three"] },
    });
    const config = readHyloConfig(path);
    expect(config.dependencies).toContain("three");
    expect(config.include).toEqual([]);
  });

  it("merges hylo key from the extends chain (child overrides parent)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-cfg-"));
    writeTsconfig(dir, "tsconfig.base.json", {
      hylo: {
        dependencies: ["lodash"],
        include: ["**/src/**"],
        noTransformEntryPoints: ["baseShader"],
        optimizeEntryPoints: ["baseStep"],
      },
    });
    const child = writeTsconfig(dir, "tsconfig.json", {
      extends: "./tsconfig.base.json",
      hylo: { dependencies: ["three"] },
    });
    const config = readHyloConfig(child);
    // Child's dependencies override parent
    expect(config.dependencies).toEqual(["three"]);
    // Parent's include is inherited (child does not set it)
    expect(config.include).toEqual(["**/src/**"]);
    expect(config.noTransformEntryPoints).toEqual(["baseShader"]);
    expect(config.optimizeEntryPoints).toEqual(["baseStep"]);
  });

  it("returns defaults when no hylo key is present", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-cfg-"));
    const path = writeTsconfig(dir, "tsconfig.json", { compilerOptions: {} });
    const config = readHyloConfig(path);
    expect(config.include).toEqual([]);
    expect(config.dependencies).toEqual([]);
  });

  it("is cycle-safe: a self-extending config does not hang", () => {
    const dir = mkdtempSync(join(tmpdir(), "hylo-cfg-"));
    // Write raw to create a self-referencing config
    const path = join(dir, "tsconfig.json");
    writeFileSync(
      path,
      JSON.stringify({ extends: "./tsconfig.json", hylo: { dependencies: ["three"] } }),
    );
    const config = readHyloConfig(path);
    expect(config.dependencies).toEqual(["three"]);
  });

  it("parses declared SIMD vector and matrix types, defaulting precision to f64", () => {
    const config = resolveConfig({
      simdTypes: {
        Vector3: { kind: "vector", lanes: 3 },
        Vector4: { kind: "vector", lanes: 4, precision: "f32" },
        Matrix4: { kind: "matrix", rows: 4, cols: 4 },
      },
    } as never);
    expect(config.simdTypes.get("Vector3")).toEqual({
      kind: "vector",
      lanes: 3,
      precision: "f64",
    });
    expect(config.simdTypes.get("Vector4")).toEqual({
      kind: "vector",
      lanes: 4,
      precision: "f32",
    });
    expect(config.simdTypes.get("Matrix4")).toEqual({
      kind: "matrix",
      rows: 4,
      cols: 4,
      precision: "f64",
    });
  });

  it("preserves SIMD types through re-resolution (idempotent)", () => {
    // The native-build path passes an already-resolved config back through
    // resolveConfig; the simdTypes Map must survive rather than vanish.
    const once = resolveConfig({ simdTypes: { Vector3: { kind: "vector", lanes: 3 } } } as never);
    const twice = resolveConfig(once);
    expect(twice.simdTypes.get("Vector3")).toEqual({
      kind: "vector",
      lanes: 3,
      precision: "f64",
    });
  });

  it("drops malformed SIMD type declarations", () => {
    const config = resolveConfig({
      simdTypes: {
        Bad: { kind: "scalar" },
        AlsoBad: { lanes: 4 },
        Vector2: { kind: "vector", lanes: 2 },
      },
    } as never);
    expect(config.simdTypes.has("Bad")).toBe(false);
    expect(config.simdTypes.has("AlsoBad")).toBe(false);
    expect(config.simdTypes.get("Vector2")?.kind).toBe("vector");
  });
});
