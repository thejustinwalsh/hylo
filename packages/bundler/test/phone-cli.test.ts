import { resolve } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { build } from "../src/build.ts";

vi.mock("../src/build.ts", () => ({ build: vi.fn(), describe: () => "Built" }));

async function run(...args: string[]) {
  const { argv, exitCode } = process;
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv = [process.execPath, "hylo", "build", ...args];
  process.exitCode = undefined;
  vi.resetModules();
  try {
    await import("../src/cli.ts");
    return {
      status: process.exitCode,
      error: stderr.mock.calls.flat().join("\n"),
    };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

beforeEach(() => vi.mocked(build).mockClear());

test.each([
  { flags: [], aot: undefined },
  { flags: ["--aot"], aot: true },
  { flags: ["--no-aot"], aot: false },
])(
  "passes Android's explicit release code selection to the build with $flags",
  async ({ flags, aot }) => {
    expect((await run("--target", "android", ...flags)).status).toBeUndefined();
    expect(build).toHaveBeenCalledOnce();
    const options = vi.mocked(build).mock.calls[0]![0];
    expect(options.target).toBe("android");
    expect(options.aot).toBe(aot);
  },
);

test("preserves an omitted Android optimizer setting", async () => {
  expect((await run("--target", "android", "--aot")).status).toBeUndefined();
  expect(vi.mocked(build).mock.calls[0]![0]).not.toHaveProperty("optimize");
});

test.each([
  { flags: ["--pgo-train"], pgo: { mode: "train" } },
  { flags: ["--pgo-use", "run.profraw"], pgo: { mode: "use", file: resolve("run.profraw") } },
])(
  "forwards Android Static Hermes training and use options with $flags",
  async ({ flags, pgo }) => {
    expect((await run("--target", "android", "--aot", ...flags)).status).toBeUndefined();
    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({ target: "android", aot: true, pgo }),
    );
  },
);

test.each(["none", "game", "all"])(
  "forwards an explicit Android optimizer setting %s",
  async (optimize) => {
    expect(
      (await run("--target", "android", "--aot", "--optimize", optimize)).status,
    ).toBeUndefined();
    expect(build).toHaveBeenCalledWith(
      expect.objectContaining({ target: "android", aot: true, optimize }),
    );
  },
);

test.each([
  { args: ["--target", "android", "--aot", "--no-aot"], error: "Choose either --aot or --no-aot" },
  { args: ["--target", "ios", "--aot"], error: "--aot is not for --target ios" },
  { args: ["--target", "ios", "--no-aot"], error: "--no-aot is not for --target ios" },
])("rejects incompatible phone code options $args", async ({ args, error }) => {
  const result = await run(...args);
  expect(result.status).toBe(1);
  expect(result.error).toContain(error);
  expect(build).not.toHaveBeenCalled();
});

test("Android can request a game frame rate with or without a signing key", async () => {
  for (const sign of [[], ["--sign", "example.jks"]]) {
    const result = await run("--target", "android", "--android-frame-rate", "120", ...sign);
    expect(result.status).toBeUndefined();
    expect(vi.mocked(build).mock.calls.at(-1)![0].app).toMatchObject({
      android: { frameRate: 120, ...(sign.length && { keystore: resolve("example.jks") }) },
    });
  }
});

test.each([
  ["ios", "90"],
  ["android", "0"],
  ["android", "-1"],
  ["android", "90.5"],
  ["android", "NaN"],
])("rejects the frame rate on %s with value %s", async (target, hz) => {
  expect((await run("--target", target, "--android-frame-rate", hz)).error).toContain(
    "--android-frame-rate",
  );
  expect(build).not.toHaveBeenCalled();
});
