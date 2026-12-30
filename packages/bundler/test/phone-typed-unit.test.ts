import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildPhone, type PhoneBuild, type PhoneScriptsOptions } from "../src/phone-app.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hylo-phone-typed-"));
  vi.clearAllMocks();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const typedScript = "function scale(x: number): number { return x * 2; }";
const sourceMap = JSON.stringify({ version: 3, names: [], sources: [], mappings: "" });

function setup(hermes: string, compilerError?: string): PhoneBuild {
  const kit = join(root, "kit");
  const dist = join(root, "dist");
  for (const file of [
    "licenses.txt",
    "objects/main-static.o",
    "objects/main-bytecode.o",
    "objects/no-workers.o",
    "objects/fast.o",
    "libraries/libhermes.a",
    "program/libSDL3.so",
    "program/classes.dex",
  ]) {
    const path = join(kit, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<title>Game</title>");
  writeFileSync(join(dist, "worker.js"), "postMessage(1)");
  vi.mocked(spawnSync).mockImplementation(((command: string, args: string[]) => {
    let stdout = "";
    if (basename(args[0] ?? "") === "phone-compile.ts") {
      const { stage, workers } = JSON.parse(args[1]!) as PhoneScriptsOptions;
      for (const file of ["app", ...workers]) {
        writeFileSync(join(stage, file + ".js"), "print(1)");
        writeFileSync(join(stage, file + ".js.map"), sourceMap);
      }
      stdout = JSON.stringify({ orientation: "landscape", background: "#000", wasm: [] });
    } else if (command === "ls") stdout = readdirSync(args[0]!).join("\n");
    else if (basename(command) === "shermes" && args.includes("-typed") && compilerError)
      return { status: 1, stdout, stderr: compilerError };
    else if (command === "clang++") writeFileSync(args[args.indexOf("-o") + 1]!, "");
    return { status: 0, stdout, stderr: "" };
  }) as typeof spawnSync);
  return {
    target: "android",
    aot: true,
    debug: false,
    safeArea: false,
    network: false,
    app: { version: "1.0.0" },
    name: "game",
    root,
    stage: join(root, "stage"),
    out: join(root, "out"),
    dist,
    tools: {
      kit: {
        folder: kit,
        system: "android",
        variant: "release",
        hermes,
        linkTimeOptimization: true,
        fastPaths: true,
        compile: [],
        link: [],
      },
      bun: "bun",
      cc: ["clang"],
      cxx: ["clang++"],
      strip: "strip",
      android: { tools: "sdk", platform: "android.jar", java: "java", adb: "adb" },
    },
    scripts: new Set(),
    workers: { entries: [{ type: "module", file: "worker.js" }], dynamic: [] },
    splash: null,
    recorded: { version: 1, modules: {}, pipelines: {} },
    appFiles: () => [],
    copyFiles: (at) => mkdirSync(at, { recursive: true }),
  };
}

test.each([
  ["7f3a13b8", true],
  ["859a8cef", false],
] as const)("uses one typed startup unit with Hermes %s", (hermes, parseTypescript) => {
  const build = setup(hermes);
  buildPhone({ ...build, typedScript });

  const scripts = join(build.stage, "scripts");
  expect(readFileSync(join(scripts, "typed-startup.ts"), "utf8")).toBe(typedScript);
  const calls = vi.mocked(spawnSync).mock.calls;
  const compiler = calls.filter(([tool]) => basename(tool) === "shermes").map(([, args]) => args!);
  expect(compiler).toEqual([
    expect.arrayContaining(["-exported-unit=page", join(scripts, "app.js")]),
    expect.arrayContaining([
      "-exported-unit=typed_startup",
      "-typed",
      "-O",
      join(scripts, "typed-startup.ts"),
    ]),
    expect.arrayContaining(["-exported-unit=worker0", join(scripts, "worker-0.js")]),
  ]);
  expect(compiler.filter((args) => args.includes("-typed"))).toEqual([compiler[1]]);
  expect(compiler[1]!.includes("-parse-ts")).toBe(parseTypescript);
  const native = calls.filter(([tool]) => tool === "clang").map(([, args]) => args!);
  expect(native.filter((args) => args.includes("-include"))).toEqual([
    expect.arrayContaining([join(scripts, "app.c")]),
    expect.arrayContaining([join(scripts, "typed-startup.c")]),
  ]);
  expect(calls.find(([tool]) => tool === "clang++")?.[1]).toEqual(
    expect.arrayContaining([
      join(scripts, "app.o"),
      join(scripts, "typed-startup.o"),
      join(scripts, "typed-entry.o"),
      join(scripts, "worker-0.o"),
    ]),
  );
});

test("compiles typed startup without the fast header when fast paths are disabled", () => {
  const build = setup("7f3a13b8");
  buildPhone({
    ...build,
    typedScript,
    tools: { ...build.tools, kit: { ...build.tools.kit, fastPaths: false } },
  });
  const native = vi.mocked(spawnSync).mock.calls.filter(([tool]) => tool === "clang");
  expect(
    native.some(([, args]) => args!.includes(join(build.stage, "scripts/typed-startup.c"))),
  ).toBe(true);
  expect(native.some(([, args]) => args!.includes("-include"))).toBe(false);
});

test.each([{ aot: false }, { debug: true }])(
  "rejects typed startup on a bytecode build (%j)",
  (mode) => {
    const build = setup("7f3a13b8");
    expect(() => buildPhone({ ...build, ...mode, typedScript })).toThrow(
      "requires a Static Hermes release build",
    );
    expect(spawnSync).not.toHaveBeenCalled();
  },
);

test("names the phone kit when its typed compiler fails", () => {
  const build = setup("custom", "unknown flag -parse-ts");
  expect(() => buildPhone({ ...build, typedScript })).toThrow(
    "Phone typed startup failed with Hermes kit custom: shermes failed: unknown flag -parse-ts",
  );
});
