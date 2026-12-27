import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { platforms } from "./platforms.ts";

interface DeckDeployOptions {
  folder: string;
  device: string;
  name: string;
  dryRun: boolean;
  entry?: string;
}

const sshArgs = [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "UpdateHostKeys=no",
  "-o",
  "ControlPath=none",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "ForwardAgent=no",
  "-o",
  "PermitLocalCommand=no",
];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const windowLibrary = platforms.find(({ key }) => key === "linux-x64")!.libraries.window;

function isEntry(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !Array.from(value).some((character) => character < " " || character === "\x7f")
  );
}

function executableHeader(file: string, needsExecuteBit = true): Buffer | undefined {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || (needsExecuteBit && !(info.mode & 0o111))) return undefined;
  const fd = openSync(file, "r");
  try {
    const header = Buffer.alloc(64);
    return header.subarray(0, readSync(fd, header, 0, header.length, 0));
  } finally {
    closeSync(fd);
  }
}

function isX64Elf(header: Buffer | undefined): boolean {
  // ELF64, little-endian, x86-64. Type 3 covers position-independent executables.
  return (
    !!header &&
    header.length === 64 &&
    header.readUInt32BE(0) === 0x7f454c46 &&
    header[4] === 2 &&
    header[5] === 1 &&
    header[6] === 1 &&
    (header.readUInt16LE(16) === 2 || header.readUInt16LE(16) === 3) &&
    header.readUInt16LE(18) === 62
  );
}

function readSteamReceipt(folder: string): string | undefined {
  const file = join(folder, "hylo-steam.json");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile()) throw new Error("hylo-steam.json must be a regular file.");
  let receipt: { target?: unknown; runtime?: unknown; entry?: unknown } | null;
  try {
    receipt = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error("Could not read hylo-steam.json.", { cause: error });
  }
  if (receipt?.target !== "steam" || receipt.runtime !== "steamrt4" || !isEntry(receipt.entry))
    throw new Error(
      "hylo-steam.json must name target steam, runtime steamrt4, and a launcher filename.",
    );
  if (!isX64Elf(executableHeader(join(folder, receipt.entry))))
    throw new Error("The entry in hylo-steam.json must be an executable Linux x86-64 ELF.");
  return receipt.entry;
}

function deckApp(folder: string, requestedEntry: string | undefined) {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`Choose a built app folder. No directory at ${folder}.`);
  const receiptEntry = readSteamReceipt(folder);
  if (
    !lstatSync(join(folder, "lib"), { throwIfNoEntry: false })?.isDirectory() ||
    !isX64Elf(executableHeader(join(folder, "lib", windowLibrary), false))
  )
    throw new Error(`Choose a built Linux x86-64 Hylo app folder with lib/${windowLibrary}.`);

  const entry = requestedEntry ?? receiptEntry;
  const header = entry ? executableHeader(join(folder, entry)) : undefined;
  if (entry && isX64Elf(header)) return { entry, steamRuntime: !!receiptEntry };
  if (entry && header?.subarray(0, 2).toString() !== "#!")
    throw new Error(`${entry} must be an executable Linux x86-64 ELF or a script with a shebang.`);

  const binaries = readdirSync(folder).filter(
    (file) => isEntry(file) && isX64Elf(executableHeader(join(folder, file))),
  );
  if (binaries.length === 0) throw new Error("The app folder has no executable Linux x86-64 ELF.");
  if (!entry && binaries.length > 1)
    throw new Error("The app folder has several executables. Choose one with --entry.");
  return { entry: entry ?? binaries[0]!, steamRuntime: !!receiptEntry };
}

interface Command {
  step: string;
  program: string;
  args: readonly string[];
}

function run({ step, program, args }: Command): void {
  const { status, signal, error } = spawnSync(program, args, {
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (error)
    throw new Error(`Could not ${step}. Check that ${program} is installed: ${error.message}`);
  if (status !== 0)
    throw new Error(`Could not ${step}. ${program} exited with ${signal ?? status}.`);
}

export function deployDeck(options: DeckDeployOptions): void {
  const { device, name, dryRun } = options;
  if (!/^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(device))
    throw new Error(
      "--device must be a trusted SSH host alias or user@host. Configure the port in SSH.",
    );
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name))
    throw new Error(
      "--name must be a name up to 64 characters using letters, digits, dots, underscores or hyphens.",
    );
  if (options.entry !== undefined && !isEntry(options.entry))
    throw new Error("--entry must be the filename of a launcher in the built app folder.");

  const folder = resolve(options.folder);
  const { entry, steamRuntime } = deckApp(folder, options.entry);
  const id = randomBytes(8).toString("hex");
  const gameFolder = `Games/Hylo/${name}`;
  const version = `build-${id}`;
  const staging = `${gameFolder}/${version}`;
  const location = `~/` + gameFolder + "/current";
  const ssh = (step: string, script: string): Command => ({
    step,
    program: "ssh",
    args: [...sshArgs, "--", device, `sh -c ${quote(script)}`],
  });
  const commands: Command[] = [
    ssh(
      "prepare the Deck upload folder",
      [
        "set -eu",
        'if [ "$(id -u)" -eq 0 ] || [ "$(uname -sm)" != \'Linux x86_64\' ]; then',
        "  printf '%s\\n' 'Use SSH as the player on a Linux x86-64 Deck.' >&2",
        "  exit 1",
        "fi",
        `game="$HOME/${gameFolder}"`,
        'if [ -L "$HOME/Games/Hylo" ] || [ -L "$game" ]; then',
        "  printf '%s\\n' 'The Hylo upload folders must be real directories.' >&2",
        "  exit 1",
        "fi",
        "umask 077",
        'mkdir -p -- "$game"',
        `mkdir -- "$game/${version}"`,
      ].join("\n"),
    ),
    {
      step: "copy the app to the Deck",
      program: "rsync",
      args: [
        "-rltp",
        "--safe-links",
        "-e",
        ["ssh", ...sshArgs].join(" "),
        "--",
        `${folder}${sep}`,
        `${device}:${staging}/`,
      ],
    },
    ssh(
      "set the current Deck build",
      [
        "set -eu",
        `game="$HOME/${gameFolder}"`,
        `test -f "$game/${version}"/${quote(entry)}`,
        `test -x "$game/${version}"/${quote(entry)}`,
        `test -f "$game/${version}/lib/${windowLibrary}"`,
        'if [ -e "$game/current" ] && [ ! -L "$game/current" ]; then exit 1; fi',
        `ln -s -- ${version} "$game/.current-${id}"`,
        `mv -Tf -- "$game/.current-${id}" "$game/current"`,
      ].join("\n"),
    ),
  ];

  // Keep old builds intact. An interrupted upload is never pointed to by `current`.
  if (dryRun) {
    console.log(`Dry run for ${device}. No connection will be opened.`);
    for (const { program, args } of commands) console.log([program, ...args].map(quote).join(" "));
  } else {
    for (const command of commands) run(command);
    console.log(`Uploaded ${folder} to ${device}:${location}.`);
  }
  console.log(
    `In Steam Desktop Mode, add ${location}/${entry} as a Non-Steam Game. Use ${location} for Start In.`,
  );
  if (steamRuntime)
    console.log("In the shortcut's Compatibility settings, select Steam Linux Runtime 4.0.");
}
