import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  inlinePass,
  loopUnrollPass,
  simplifyPass,
  type OptimizeTarget,
  type TargetOptimization,
} from "@hylo/core";
import { hyloBun } from "@hylo/plugin-bun";
import { hylo } from "@hylo/plugin-vite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { build, buildPage, type BuildOptions, type PageBundler } from "../src/build.ts";
import { native as nativeBun } from "../src/bun.ts";
import { nativeFiles } from "../src/native-app.ts";
import { platformOf } from "../src/platforms.ts";

const { stop, profiles, empty } = vi.hoisted(() => {
  const empty: TargetOptimization = { passes: [], three: false };
  const profiles: Record<OptimizeTarget, TargetOptimization> = {
    "bun-aot": empty,
    "hermes-static": empty,
    "hermes-bytecode": empty,
  };
  return { stop: new Error("Reached the page bundle"), profiles, empty };
});
vi.mock("@hylo/core", async (original) => ({
  ...(await original<typeof import("@hylo/core")>()),
  targetPasses: profiles,
}));
vi.mock("@hylo/plugin-vite", async (original) => ({
  hylo: vi.fn((await original<typeof import("@hylo/plugin-vite")>()).hylo),
}));
vi.mock("@hylo/plugin-bun", async (original) => ({
  hyloBun: vi.fn((await original<typeof import("@hylo/plugin-bun")>()).hyloBun),
}));
vi.mock("../src/phone-app.ts", async (original) => ({
  ...(await original<typeof import("../src/phone-app.ts")>()),
  checkPhone: vi.fn(() => ({ kit: { fastPaths: true, typedFloatArrays: true, simd: true } })),
}));
vi.mock("../src/native-app.ts", async (original) => ({
  ...(await original<typeof import("../src/native-app.ts")>()),
  nativeFiles: vi.fn(),
}));
// The Vite adapter builds the fixture, but it does not need to open Chrome to bake it.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: () => {
    throw stop;
  },
}));

const require = createRequire(import.meta.url);
let root: string;
let options: BuildOptions;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "hylo-target-"));
  writeFileSync(join(root, "index.html"), '<script type="module" src="./main.ts"></script>');
  writeFileSync(join(root, "main.ts"), "console.log(1 + 2);");
  options = { root, splash: false, precacheScenes: false };
  for (const target of Object.keys(profiles) as OptimizeTarget[]) profiles[target] = empty;
  vi.clearAllMocks();
  desktop();
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function desktop(target?: "steam") {
  vi.mocked(nativeFiles).mockReturnValue({
    platform: platformOf({
      platform: "linux",
      arch: "x64",
      glibc: true,
      ...(target && { target }),
    }),
    libraries: "",
    wgpu: "",
    shim: "",
    bun: "",
  });
}

function distinctProfiles() {
  profiles["hermes-bytecode"] = { passes: [loopUnrollPass], three: false };
  profiles["hermes-static"] = { passes: [simplifyPass], three: true };
  profiles["bun-aot"] = { passes: [inlinePass], three: false };
}

async function selection(overrides: Omit<BuildOptions, "root">) {
  const bundle = vi.fn<PageBundler>().mockRejectedValue(stop);
  await expect(build({ ...options, ...overrides }, bundle)).rejects.toBe(stop);
  const { optimize, passes, onTypedScript } = bundle.mock.calls[0]![2];
  const typed =
    optimize !== "none" &&
    !overrides.debug &&
    (overrides.target === "ios" || (overrides.target === "android" && overrides.aot === true));
  expect(typeof onTypedScript).toBe(typed ? "function" : "undefined");
  return { optimize, passes };
}

test.each([
  { target: "android", mode: {}, expected: "hermes-bytecode" },
  { target: "android", mode: { aot: false }, expected: "hermes-bytecode" },
  { target: "android", mode: { debug: true }, expected: "hermes-bytecode" },
  { target: "android", mode: { aot: true }, expected: "hermes-static" },
  { target: "ios", mode: {}, expected: "hermes-static" },
  { target: "ios", mode: { debug: true }, expected: "hermes-bytecode" },
] as const)("uses $expected for $target with $mode", async ({ target, mode, expected }) => {
  distinctProfiles();
  const { three, passes } = profiles[expected];
  expect(await selection({ target, ...mode })).toEqual({
    optimize: three ? "all" : "game",
    passes,
  });
});

test("matches desktop AOT and JIT policy, including Steam", async () => {
  distinctProfiles();
  expect(await selection({})).toEqual({ optimize: "game", passes: [inlinePass] });
  expect(await selection({ debug: true })).toEqual({ optimize: "none", passes: undefined });
  expect(await selection({ aot: false })).toEqual({ optimize: "none", passes: undefined });
  desktop("steam");
  expect(await selection({})).toEqual({ optimize: "none", passes: undefined });
  expect(await selection({ aot: true })).toEqual({ optimize: "game", passes: [inlinePass] });
});

test.each(["none", "game", "all"] as const)(
  "overrides the target passes with explicit %s",
  async (optimize) => {
    distinctProfiles();
    expect(await selection({ target: "android", aot: true, optimize })).toEqual({
      optimize,
      passes: undefined,
    });
  },
);

test("Vite emits index.html within a symlinked game root", async () => {
  const page = join(root, "games", "page");
  const alias = join(root, "active");
  mkdirSync(page, { recursive: true });
  mkdirSync(join(root, "node_modules"));
  symlinkSync(
    dirname(require.resolve("vite/package.json")),
    join(root, "node_modules", "vite"),
    "junction",
  );
  symlinkSync(page, alias, "junction");
  writeFileSync(join(page, "index.html"), '<script type="module" src="./main.ts"></script>');
  writeFileSync(join(page, "main.ts"), "console.log(1);");
  // The shared fixture stops after bundling, before opening Chrome.
  await expect(buildPage(alias, join(root, "out"), empty)).rejects.toBe(stop);
});

test("Vite omits the optimizer for empty profiles and installs the active pass list", async () => {
  const vite = dirname(require.resolve("vite/package.json"));
  mkdirSync(join(root, "node_modules"));
  symlinkSync(vite, join(root, "node_modules", "vite"), "junction");
  await expect(buildPage(root, join(root, "out"), empty)).rejects.toBe(stop);
  expect(hylo).not.toHaveBeenCalled();
  const active = { passes: [simplifyPass], three: true };
  await expect(buildPage(root, join(root, "out"), active)).rejects.toBe(stop);
  expect(hylo).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      passes: active.passes,
      preserveUnchanged: true,
      config: { dependencies: ["three"] },
    }),
  );
});

test("Bun omits the optimizer for empty profiles and uses the selected phone passes", async () => {
  const bunBuild = vi.fn().mockRejectedValue(stop);
  vi.stubGlobal("Bun", { build: bunBuild });
  const run = async () => {
    const plugin = nativeBun({
      target: "android",
      aot: true,
      precacheScenes: false,
      splash: false,
    });
    let finish: ((result: { success: boolean }) => Promise<void>) | undefined;
    await plugin.setup({
      config: { entrypoints: [join(root, "index.html")] },
      onEnd: (action: typeof finish) => {
        finish = action;
      },
    } as Parameters<typeof plugin.setup>[0]);
    await expect(finish!({ success: true })).rejects.toBe(stop);
  };
  await run();
  expect(
    bunBuild.mock.calls[0]![0].plugins.map(({ name }: { name: string }) => name),
  ).not.toContain("hylo");
  expect(hyloBun).not.toHaveBeenCalled();
  distinctProfiles();
  await run();
  expect(hyloBun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      passes: [simplifyPass],
      preserveUnchanged: true,
      config: { dependencies: ["three"], simd: true, typedFloatArrays: true },
    }),
  );
});

test("only enables native array dispatch for an optimized static phone page", async () => {
  distinctProfiles();
  for (const [aot, optimize, enabled] of [
    [true, undefined, true],
    [true, "none", false],
    [false, "all", false],
  ] as const) {
    const page = vi.fn<PageBundler>().mockRejectedValue(stop);
    await expect(
      build({ ...options, target: "android", aot, ...(optimize && { optimize }) }, page),
    ).rejects.toBe(stop);
    expect(page.mock.calls[0]![2].arrayFeatures).toEqual(
      enabled ? { typedFloatArrays: true, simd: true } : undefined,
    );
  }
});
