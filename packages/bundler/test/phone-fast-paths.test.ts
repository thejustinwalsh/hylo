import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildPhone, type PhoneScriptsOptions } from "../src/phone-app.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hylo-phone-fast-"));
  vi.clearAllMocks();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const map = JSON.stringify({ version: 3, names: [], sources: [], mappings: "" });

function mockTools(wasm: string) {
  const output = (file: string, contents = "") => writeFileSync(file, contents);
  vi.mocked(spawnSync).mockImplementation(((command: string, args: string[]) => {
    let stdout = "";
    if (basename(args[0] ?? "") === "phone-compile.ts") {
      const { stage, workers } = JSON.parse(args[1]!) as PhoneScriptsOptions;
      for (const unit of ["app", ...workers]) {
        output(join(stage, unit + ".js"), "console.log(1);");
        output(join(stage, unit + ".js.map"), map);
      }
      stdout = JSON.stringify({
        orientation: "landscape",
        background: "#000",
        wasm: [{ file: wasm }],
      });
    } else if (basename(args[0] ?? "") === "wasm-build.ts") {
      output(join(args[3]!, "module_0.c"));
      stdout = "module";
    } else if (command === "ls") stdout = readdirSync(args[0]!).join("\n");
    else if (command === "plutil") stdout = "{}";
    else if (command === "clang++" || command === "strip" || basename(command) === "hermesc") {
      const bytecode = basename(command) === "hermesc";
      const file = args[args.indexOf(bytecode ? "-out" : "-o") + 1];
      if (file) {
        output(file);
        if (bytecode) output(file + ".map", map);
      }
    }
    return { status: 0, stdout, stderr: "" };
  }) as typeof spawnSync);
}

test.each([
  { system: "android", aot: true, fastKit: true, fast: true },
  { system: "android", aot: false, fastKit: true, fast: false },
  { system: "ios-sim", aot: false, fastKit: true, fast: true },
  { system: "ios", aot: false, fastKit: true, fast: true },
  { system: "android", aot: true, fastKit: false, fast: false },
] as const)("uses fastPaths=$fast with $system, aot=$aot and fastKit=$fastKit", (entry) => {
  const { system, aot, fastKit, fast } = entry;
  const stage = join(root, "stage");
  const out = join(root, "out");
  const dist = join(root, "dist");
  const kit = join(root, "kit");
  const profile = join(root, "profile.mobileprovision");
  const target = system === "android" ? "android" : "ios";
  const machineCode = target === "ios" || aot;
  const files = [
    "licenses.txt",
    "objects/main-static.o",
    "objects/main-bytecode.o",
    "objects/no-workers.o",
    "libraries/libhermes.a",
    "program/libmain.so",
    "program/libSDL3.so",
    "program/classes.dex",
    ...(fastKit ? ["include/hylo-fast.h", "objects/fast.o"] : []),
  ];
  for (const file of files) {
    const path = join(kit, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  mkdirSync(dist);
  writeFileSync(join(dist, "index.html"), "<title>Game</title>");
  writeFileSync(join(dist, "worker.js"), "postMessage(1)");
  writeFileSync(profile, "");
  mockTools(join(dist, "fixture.wasm"));

  buildPhone({
    target,
    aot,
    debug: false,
    safeArea: false,
    network: false,
    app: { version: "1.0.0", ...(system === "ios" && { ios: { profile } }) },
    name: "game",
    root,
    stage,
    out,
    dist,
    tools: {
      kit: {
        folder: kit,
        system,
        variant: "release",
        hermes: "test",
        linkTimeOptimization: true,
        compile: [],
        link: [],
        ...(fastKit && { fastPaths: true }),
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
  });

  const calls = vi.mocked(spawnSync).mock.calls;
  const compile = calls.filter(([tool]) => tool === "clang").map(([, args]) => args!);
  const included = compile.filter((args) => args.includes("-include"));
  expect(compile.map((args) => basename(args[args.indexOf("-c") + 1]!))).toEqual(
    machineCode ? ["app.c", "worker-0.c", "worker-units.c", "module_0.c"] : ["module_0.c"],
  );
  expect(included).toEqual(
    fast
      ? [
          expect.arrayContaining([
            "-include",
            join(kit, "include/hylo-fast.h"),
            join(stage, "scripts/app.c"),
          ]),
        ]
      : [],
  );
  const link = calls.find(([tool]) => tool === "clang++")![1]!;
  expect(link.includes(join(kit, "objects/fast.o"))).toBe(fast);
  expect(link).toContain(
    join(kit, machineCode ? "objects/main-static.o" : "objects/main-bytecode.o"),
  );
  expect(JSON.parse(readFileSync(join(out, "hylo-build.json"), "utf8"))).toMatchObject({
    fastPaths: fast,
    code: machineCode ? "machine code" : "bytecode",
  });
});
