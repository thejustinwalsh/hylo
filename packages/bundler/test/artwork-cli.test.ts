import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderArtwork } from "../src/artwork.ts";

vi.mock("../src/artwork.ts", () => ({ renderArtwork: vi.fn() }));

async function run(...args: string[]) {
  const { argv, exitCode } = process;
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv = [process.execPath, "hylo", ...args];
  process.exitCode = undefined;
  vi.resetModules();
  try {
    await import("../src/cli.ts");
    return {
      status: process.exitCode,
      stdout: stdout.mock.calls.flat().join("\n"),
      stderr: stderr.mock.calls.flat().join("\n"),
    };
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

const render = vi.mocked(renderArtwork);
beforeEach(() => {
  render.mockReset().mockResolvedValue([]);
});

describe("hylo artwork", () => {
  it("defaults to Steam and the current project folder", async () => {
    const files = [resolve("dist-artwork", "header.png"), resolve("dist-artwork", "hero.png")];
    render.mockResolvedValueOnce(files);
    expect(await run("artwork")).toEqual({
      status: undefined,
      stdout: files.join("\n"),
      stderr: "",
    });
    expect(render).toHaveBeenCalledExactlyOnceWith({ root: process.cwd(), target: "steam" });
  });

  it("passes artwork paths through for resolution against the chosen project", async () => {
    const result = await run(
      "artwork",
      "game folder",
      "--target",
      "wavedash",
      "--out",
      "store assets",
      "--template",
      "art/store.html",
    );
    expect(result.status).toBeUndefined();
    expect(render).toHaveBeenCalledExactlyOnceWith({
      root: resolve("game folder"),
      target: "wavedash",
      out: "store assets",
      template: "art/store.html",
    });
  });

  it("provides help without rendering", async () => {
    const result = await run("artwork", "--help");
    expect(result.status).toBeUndefined();
    expect(result.stdout).toContain("hylo artwork [folder] [--target steam|wavedash|ios|android]");
    expect(render).not.toHaveBeenCalled();
  });

  it.each(["ios", "android"])("dispatches the %s target", async (target) => {
    expect((await run("artwork", "--target", target)).status).toBeUndefined();
    expect(render).toHaveBeenCalledExactlyOnceWith({ root: process.cwd(), target });
  });

  it.each([
    { args: ["artwork", "--target", "windows"], message: "hylo artwork --target must be one of" },
    { args: ["artwork", "--name", "game"], message: "Use hylo artwork" },
    { args: ["build", "--template", "store.html"], message: "--template is for hylo artwork." },
  ])("rejects unrelated options in $args", async ({ args, message }) => {
    const result = await run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(render).not.toHaveBeenCalled();
  });

  it("exits unsuccessfully when rendering fails", async () => {
    render.mockRejectedValueOnce(new Error("Chromium is unavailable."));
    expect(await run("artwork")).toEqual({
      status: 1,
      stdout: "",
      stderr: "Chromium is unavailable.",
    });
  });
});
