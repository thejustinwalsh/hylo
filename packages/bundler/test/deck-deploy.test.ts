import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deployDeck } from "../src/deck-deploy.ts";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

const spawn = vi.mocked(spawnSync);
const exited = (status: number) => ({
  status,
  signal: null,
  pid: 1,
  output: [],
  stdout: "",
  stderr: "",
});
const folders: string[] = [];

function elf(machine = 62) {
  const header = Buffer.alloc(64);
  header.writeUInt32BE(0x7f454c46, 0);
  header.set([2, 1, 1], 4);
  header.writeUInt16LE(3, 16);
  header.writeUInt16LE(machine, 18);
  return header;
}

function app(machine = 62) {
  const root = mkdtempSync(join(tmpdir(), "hylo-deck-"));
  folders.push(root);
  const folder = join(root, "local folder with ' apostrophe");
  mkdirSync(join(folder, "lib"), { recursive: true });
  writeFileSync(join(folder, "lib", "libhylo_webgpu_window.so"), elf(machine));
  writeFileSync(join(folder, "Sample Game"), elf(machine), { mode: 0o755 });
  return { folder, device: "deck@living-room", name: "sample-game", dryRun: false };
}

beforeEach(() => {
  spawn.mockReset().mockReturnValue(exited(0));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("deployDeck", () => {
  it("prints the full dry-run plan with no SSH or rsync process", () => {
    const options = app();
    deployDeck({ ...options, dryRun: true });
    expect(spawn).not.toHaveBeenCalled();
    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("'rsync' '-rltp'");
    expect(output).toContain("StrictHostKeyChecking=yes");
    expect(output).toContain("local folder with '\\'' apostrophe");
    expect(output).toContain("~/Games/Hylo/sample-game/current/Sample Game");
  });

  it("uploads to a newly created build and only then atomically switches the stable path", () => {
    const options = app();
    writeFileSync(join(options.folder, "Play 'Sample'.sh"), "#!/bin/sh\n", { mode: 0o755 });
    deployDeck({ ...options, entry: "Play 'Sample'.sh" });
    expect(spawn).toHaveBeenCalledTimes(3);
    const [prepare, prepareArgs] = spawn.mock.calls[0]!;
    const [copy, copyArgs] = spawn.mock.calls[1]!;
    const [activate, activateArgs] = spawn.mock.calls[2]!;
    expect([prepare, copy, activate]).toEqual(["ssh", "rsync", "ssh"]);
    expect(prepareArgs).toContain("StrictHostKeyChecking=yes");
    expect(prepareArgs).toContain("BatchMode=yes");
    expect(activateArgs).toContain("deck@living-room");
    expect(copyArgs).toContain(`${options.folder}${sep}`);
    expect(copyArgs).not.toContain("--delete");
    expect(copyArgs).toContainEqual(expect.stringContaining("StrictHostKeyChecking=yes"));
    const remote = copyArgs!.at(-1)!;
    expect(remote).toMatch(/^deck@living-room:Games\/Hylo\/sample-game\/build-[a-f0-9]{16}\/$/);
    const build = remote.split("/").at(-2)!;
    expect(prepareArgs!.at(-1)).toContain(`mkdir -- "$game/${build}"`);
    expect(activateArgs!.at(-1)).toContain(`ln -s -- ${build} `);
    expect(activateArgs!.at(-1)).toContain('"$game/current"');
  });

  it("stops after an SSH trust failure or partial transfer", () => {
    const options = app();
    spawn.mockReturnValueOnce(exited(255));
    expect(() => deployDeck(options)).toThrow("prepare the Deck upload folder");
    expect(spawn).toHaveBeenCalledTimes(1);
    spawn.mockClear().mockReturnValueOnce(exited(0)).mockReturnValueOnce(exited(23));
    expect(() => deployDeck(options)).toThrow("copy the app to the Deck");
    expect(spawn).toHaveBeenCalledTimes(2);
    const firstDestination = spawn.mock.calls[1]![1]!.at(-1);
    spawn.mockClear();
    deployDeck(options);
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(spawn.mock.calls[1]![1]!.at(-1)).not.toBe(firstDestination);
  });

  it("rejects unsafe device, name and launcher arguments before a process starts", () => {
    const options = app();
    for (const device of ["-oProxyCommand=bad", "deck:2222", "deck\n", "deck;bad", "user@@host"])
      expect(() => deployDeck({ ...options, device })).toThrow("--device");
    for (const name of ["..", "../elsewhere", "one/two", "$HOME", "game\n"])
      expect(() => deployDeck({ ...options, name })).toThrow("--name");
    for (const entry of ["../other", "/bin/sh", "dir\\other", "bad\nname"])
      expect(() => deployDeck({ ...options, entry })).toThrow("--entry");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects a different architecture and ambiguous unmarked executables", () => {
    expect(() => deployDeck(app(183))).toThrow("Linux x86-64 Hylo app");
    const options = app();
    writeFileSync(join(options.folder, "Other Game"), elf(), { mode: 0o755 });
    expect(() => deployDeck(options)).toThrow("Choose one with --entry");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("selects the checked Steam receipt entry and gives the runtime setting", () => {
    const options = app();
    writeFileSync(join(options.folder, "Other Game"), elf(), { mode: 0o755 });
    writeFileSync(
      join(options.folder, "hylo-steam.json"),
      JSON.stringify({
        target: "steam",
        runtime: "steamrt4",
        entry: "Other Game",
      }),
    );
    deployDeck({ ...options, dryRun: true });
    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("~/Games/Hylo/sample-game/current/Other Game");
    expect(output).toContain("Steam Linux Runtime 4.0");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects malformed, incompatible or misleading receipts before remote I/O", () => {
    const options = app();
    const receipt = join(options.folder, "hylo-steam.json");
    for (const contents of [
      "{",
      "null",
      ...[
        { target: "steam", runtime: "steamrt3", entry: "Sample Game" },
        { target: "steam", runtime: "steamrt4", entry: "../Other Game" },
        { target: "steam", runtime: "steamrt4", entry: "missing" },
      ].map((value) => JSON.stringify(value)),
    ]) {
      writeFileSync(receipt, contents);
      expect(() => deployDeck(options)).toThrow("hylo-steam.json");
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});
