import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildPhone, type PhoneBuild, type PhoneScriptsOptions } from "../src/phone-app.ts";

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
  vi.mocked(spawnSync).mockImplementation(((
    command: string,
    args: string[],
    options?: { cwd?: string },
  ) => {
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
    else if (basename(command) === "shermes") {
      const out = args[args.indexOf("-o") + 1]!;
      output(options?.cwd ? join(options.cwd, out) : out, "int generated(void) { return 1; }");
    } else if (command === "clang++" || command === "strip" || basename(command) === "hermesc") {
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
  { system: "android", aot: true, fastKit: true, fast: true, training: true },
] as const)("uses fastPaths=$fast with $system, aot=$aot and fastKit=$fastKit", (entry) => {
  const { system, aot, fastKit, fast } = entry;
  const training = "training" in entry;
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
    "bin/shermes",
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

  const options: PhoneBuild = {
    target,
    aot,
    ...(training && { pgo: { mode: "train" as const } }),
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
  };
  buildPhone(options);

  const calls = vi.mocked(spawnSync).mock.calls;
  const compile = calls
    .filter(([tool, args]) => tool === "clang" && args?.includes("-c"))
    .map(([, args]) => args!);
  const included = compile.filter((args) => args.includes("-include"));
  expect(compile.map((args) => basename(args[args.indexOf("-c") + 1]!))).toEqual(
    machineCode
      ? [
          "app.c",
          ...(training ? ["pgo-checkpoint.c"] : []),
          "worker-0.c",
          "worker-units.c",
          "module_0.c",
        ]
      : ["module_0.c"],
  );
  expect(included).toEqual(
    fast
      ? [
          expect.arrayContaining([
            "-include",
            join(kit, "include/hylo-fast.h"),
            training ? "app.c" : join(stage, "scripts/app.c"),
          ]),
        ]
      : [],
  );
  const link = calls.find(([tool]) => tool === "clang++")![1]!;
  expect(link.includes(join(kit, "objects/fast.o"))).toBe(fast);
  expect(link).toContain(
    join(kit, machineCode ? "objects/main-static.o" : "objects/main-bytecode.o"),
  );
  const recorded = JSON.parse(readFileSync(join(out, "hylo-build.json"), "utf8"));
  expect(recorded).toMatchObject({
    fastPaths: fast,
    code: machineCode ? "machine code" : "bytecode",
  });
  expect(link.includes("-Wl,--wrap=SDL_PollEvent")).toBe(training);
  expect(compile.filter((args) => args.includes("-fprofile-generate")).length).toBe(
    training ? 1 : 0,
  );
  if (training) {
    expect(recorded.pgo).toMatchObject({ mode: "train" });
    expect(recorded.id).toMatch(/\.pgo$/);
    const manifest = readFileSync(join(stage, "AndroidManifest.xml"), "utf8");
    expect(manifest).toContain('android:debuggable="true"');
    expect(manifest).toContain(`package="${recorded.id}"`);

    // The CLI picks a fresh stage for each build. Both the comments in shermes'
    // C output and Clang's profile names depend on the input spelling.
    const raw = join(out, JSON.parse(readFileSync(join(out, "hylo-pgo.json"), "utf8")).rawFile);
    writeFileSync(raw, "fixture counters");
    const other = join(root, "other-stage");
    buildPhone({
      ...options,
      stage: other,
      out: join(root, "release"),
      pgo: { mode: "use", file: raw },
    });
    for (const dir of [stage, other]) {
      const working = expect.objectContaining({ cwd: join(dir, "scripts") });
      expect(spawnSync).toHaveBeenCalledWith(
        join(kit, "bin/shermes"),
        expect.arrayContaining(["app.js", "-o", "app.c"]),
        working,
      );
      expect(spawnSync).toHaveBeenCalledWith(
        "clang",
        expect.arrayContaining(["-c", "app.c"]),
        working,
      );
    }
  } else {
    expect(recorded.pgo).toBeUndefined();
  }
});
