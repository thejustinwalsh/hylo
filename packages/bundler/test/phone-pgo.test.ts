import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { preparePhonePgo } from "../src/phone-pgo.ts";
import type { Kit } from "../src/phone-tools.ts";

let root: string;
const run = vi.fn<(command: string, args: readonly string[]) => string>();
const kitFiles = [
  "bin/shermes",
  "include/hermes/VM/static_h.h",
  "include/hylo-fast.h",
  "libraries/libhermes.a",
  "objects/main-static.o",
  "objects/fast.o",
];

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hylo-phone-pgo-"));
  run.mockReset().mockReturnValue("test clang");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function inputs(stage = "training") {
  const folder = join(root, "kit");
  const kit: Kit = {
    folder,
    system: "android",
    variant: "release",
    hermes: "test",
    linkTimeOptimization: true,
    compile: ["-O2"],
    link: [],
  };
  const out = join(root, stage);
  for (const name of kitFiles) write(join(folder, name), name);
  const app = join(out, "app.c");
  write(app, "int app(void) { return 1; }");
  return {
    app,
    kit,
    cc: "/ndk/bin/clang",
    system: ["-target", "aarch64-linux-android26"],
    out,
    run,
  };
}

test("uses one training capture with an identical app in a new staging folder", () => {
  const train = inputs();
  const receipt = preparePhonePgo({ mode: "train" }, train);
  expect(receipt).toMatchObject({
    train: true,
    flags: expect.arrayContaining(["-fprofile-generate"]),
  });
  const result = inputs("optimize");
  const raw = join(train.out, receipt.rawFile);
  write(raw, "test counters");
  const use = preparePhonePgo({ mode: "use", file: raw }, result);
  expect(use).toMatchObject({ train: false, key: receipt.key });
  expect(use.flags).toContain(`-fprofile-use=${join(result.out, "app.profdata")}`);
  expect(readFileSync(join(result.out, "app.profraw"), "utf8")).toBe("test counters");
  expect(run).toHaveBeenLastCalledWith("/ndk/bin/llvm-profdata", [
    "merge",
    "--num-threads=1",
    "-o",
    join(result.out, "app.profdata"),
    join(result.out, "app.profraw"),
  ]);
});

test.each(["app", "kit", "flags", "compiler", "fastPaths"])(
  "rejects stale %s before merging the profile",
  (change) => {
    const train = inputs();
    const receipt = preparePhonePgo({ mode: "train" }, train);
    const raw = join(train.out, receipt.rawFile);
    write(raw, "old raw data");
    const result = inputs("optimize");
    if (change === "app") write(result.app, "int app(void) { return 2; }");
    if (change === "kit") write(join(result.kit.folder, "objects/main-static.o"), "another object");
    if (change === "flags") result.system.push("-fwrapv");
    if (change === "fastPaths") result.kit = { ...result.kit, fastPaths: true };
    if (change === "compiler") run.mockReturnValue("another clang");
    expect(() => preparePhonePgo({ mode: "use", file: raw }, result)).toThrow(
      /training inputs differ/,
    );
    expect(run.mock.calls.some(([command]) => command.endsWith("llvm-profdata"))).toBe(false);
  },
);

test("rejects a missing receipt, incorrect name, empty raw profile, and corrupt raw profile", () => {
  const train = inputs();
  const receipt = preparePhonePgo({ mode: "train" }, train);
  const use = (file: string) => preparePhonePgo({ mode: "use", file }, inputs("optimize"));
  expect(() => use(join(root, receipt.rawFile))).toThrow(/Place the hylo-pgo.json/);
  expect(() => use(join(train.out, "other.profraw"))).toThrow(/raw profile named/);
  const raw = join(train.out, receipt.rawFile);
  write(raw, "");
  expect(() => use(raw)).toThrow(/Expected a nonempty LLVM raw profile/);
  write(raw, "corrupt data");
  run.mockImplementation((command) => {
    if (command.endsWith("llvm-profdata"))
      throw new Error("malformed instrumentation profile data");
    return "test clang";
  });
  expect(() => use(raw)).toThrow(/could not read the PGO profile/);
});
