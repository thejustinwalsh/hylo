// Builds a Linux app from another system, in a Docker container of the app's
// CPU. Nothing is mounted: the game's files are copied in and the app is
// copied out, so a remote Docker (DOCKER_HOST, or a docker context) works too.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostFolder } from "./native-app.ts";
import { checkOutput } from "./output.ts";
import { platforms, type NativePlatform } from "./platforms.ts";

export const containerTargets = {
  "linux-x64": "linux/amd64",
  "linux-arm64": "linux/arm64",
  steam: "linux/amd64",
} as const;
export type ContainerTarget = keyof typeof containerTargets;

/** The Bun that installs a game with a bun.lock in the container. */
const BUN_VERSION = "1.3.14";
const localFolders = ["node_modules", ".git", ".reports"];
const buildOutputs = ["dist", "dist-native", "dist-steam"];
const credentialFolders = [".aws", ".docker", ".gnupg", ".kube", ".ssh"];
const excludedInputFolders = [...localFolders, ...credentialFolders];
const localConfig = [".env", ".env.*", ".envrc", ".npmrc"];
const credentialFiles = [
  ".git-credentials",
  ".netrc",
  ".pypirc",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.pem",
];
const credentialPatterns = [...credentialFolders, ...localConfig, ...credentialFiles].map((name) =>
  name.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`),
);
const archiveMetadata = [
  "--no-xattrs",
  ...(process.platform === "darwin" ? ["--no-mac-metadata"] : []),
];

export function gameArchiveArgs(root: string, archive: string): string[] {
  // A workspace dependency can use its own dist/ as input. Exclude only the game's
  // top-level build outputs. Dependencies installed for this host never travel.
  const sources = readdirSync(root)
    .filter((name) => !buildOutputs.includes(name) && !localFolders.includes(name))
    .map((name) => "./" + name);
  if (!sources.length) throw new Error("No game files to pack in " + root);
  return [
    "-cf",
    archive,
    ...archiveMetadata,
    ...[...localFolders, ".hylo-output-*", ...credentialPatterns].flatMap((name) => [
      "--exclude",
      name,
    ]),
    "-C",
    root,
    ...sources,
  ];
}

/** Append explicitly selected build configuration files without following links. */
export function containerInputArchiveArgs(
  root: string,
  archive: string,
  inputs: readonly string[],
): string[] {
  const sources = [...new Set(inputs)].map((input) => {
    const parts = input.split("/");
    if (
      Array.from(input).some(
        (character) =>
          character === "\\" || character === ":" || character < " " || character === "\x7f",
      ) ||
      parts.some((part) => part === "" || part === "." || part === "..") ||
      parts.some((part) => excludedInputFolders.includes(part.toLowerCase())) ||
      buildOutputs.includes(parts[0]!) ||
      !/^(?:\.env(?:\..*)?|\.envrc|\.npmrc)$/i.test(parts.at(-1)!)
    )
      throw new Error("--container-input needs a project-relative env file or .npmrc.");
    let path = root;
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      const entry = lstatSync(path, { throwIfNoEntry: false });
      if (!(index === parts.length - 1 ? entry?.isFile() : entry?.isDirectory()))
        throw new Error(
          `--container-input ${input} must select a regular file without symbolic links.`,
        );
    }
    return "./" + input;
  });
  return ["-rf", archive, ...archiveMetadata, "-C", root, ...sources];
}

export interface ContainerBuild {
  root: string;
  target: ContainerTarget;
  /** The app folder on this machine. */
  out: string;
  /** The other arguments of `hylo build`, with paths from the game's folder. */
  arguments: readonly string[];
  /** Exact local build configuration files that may enter this container. */
  inputs?: readonly string[];
}

/** The docker commands of a build, in order. `archive` is a tar file of the game. */
export function containerCommands(
  build: ContainerBuild,
  names: {
    image: string;
    container: string;
    context: string;
    playwright: string;
  },
) {
  const platform = containerTargets[build.target];
  const steam = build.target === "steam";
  const dockerfile = fileURLToPath(
    steam
      ? new URL("./steam-build.Dockerfile", import.meta.url)
      : new URL("./linux-build.Dockerfile", import.meta.url),
  );
  const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
  // The game's own lock file decides how it is installed, as in the build action.
  const install =
    "if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile; " +
    "elif [ -f package-lock.json ]; then npm ci; else npm install; fi";
  const app = ["npx", "--no-install", "hylo", "build", ".", "--out", "/out", ...build.arguments]
    .map(quote)
    .join(" ");
  // An older Hylo in the game can build a generic app without honoring the Steam profile.
  const checkSteam = `try {
  const build = require(process.argv[1]);
  if (build.target === "steam" && build.runtime === "steamrt4") process.exit(0);
} catch {}
console.error("The game's installed Hylo did not produce a Steam Runtime 4 build. Update Hylo in the game.");
process.exit(1);`;
  const verify = ["node", "-e", checkSteam, "/out/hylo-steam.json"].map(quote).join(" ");
  const script = (steam ? [install, app, verify] : [install, app]).join(" && ");
  return {
    image: [
      "build",
      "--platform",
      platform,
      "--tag",
      names.image,
      "--build-arg",
      "BUN_VERSION=" + BUN_VERSION,
      "--build-arg",
      "PLAYWRIGHT_VERSION=" + names.playwright,
      "--file",
      dockerfile,
      names.context,
    ],
    create: [
      "create",
      "--platform",
      platform,
      "--name",
      names.container,
      ...(steam ? ["--env", "HYLO_NATIVE_TARGET=steam"] : []),
      names.image,
      "sh",
      "-c",
      script,
    ],
    copyIn: ["cp", "-", names.container + ":/game"],
    start: ["start", "--attach", names.container],
    copyOut: (destination = build.out) => ["cp", names.container + ":/out/.", destination],
    remove: ["rm", "--force", names.container],
  };
}

function existingOutput(out: string, platform: NativePlatform): boolean {
  const entry = lstatSync(out, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error(`${out} must be an output directory.`);
  checkOutput(out, platform);
  return !!entry;
}

/** Copy and check the built app before replacing a previous build. */
export function publishContainerOutput(
  out: string,
  platform: NativePlatform,
  copy: (staged: string) => void,
): void {
  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, ".hylo-output-"));
  const next = join(stage, "app");
  const previous = join(stage, "previous");
  let keepPrevious = false;
  try {
    mkdirSync(next);
    copy(next);
    const lib = join(next, "lib");
    if (
      !lstatSync(next, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(lib, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(join(lib, platform.libraries.window), { throwIfNoEntry: false })?.isFile() ||
      (platform.target === "steam" &&
        !lstatSync(join(next, "hylo-steam.json"), { throwIfNoEntry: false })?.isFile())
    )
      throw new Error("Docker did not copy a complete native app.");
    const existing = existingOutput(out, platform);
    if (existing) renameSync(out, previous);
    try {
      renameSync(next, out);
    } catch (error) {
      if (existing) {
        try {
          renameSync(previous, out);
        } catch (restoreError) {
          keepPrevious = true;
          throw new Error(`Could not restore the previous app. It is still at ${previous}.`, {
            cause: restoreError,
          });
        }
      }
      throw error;
    }
  } finally {
    if (!keepPrevious) rmSync(stage, { recursive: true, force: true });
  }
}

export function buildInContainer(build: ContainerBuild): void {
  const root = resolve(build.root);
  const out = resolve(build.out);
  const key = build.target === "steam" ? "steam-x64" : build.target;
  const platform = platforms.find((platform) => platform.key === key)!;
  existingOutput(out, platform);
  const docker = (args: readonly string[], stdin: number | "ignore" = "ignore") => {
    const { status, error } = spawnSync("docker", args, { stdio: [stdin, "inherit", "inherit"] });
    if (error)
      throw new Error(
        `--target ${build.target} builds in a Docker container, and docker did not start: ${error.message}. ` +
          `Install Docker, or point DOCKER_HOST at a machine that runs it.`,
      );
    if (status !== 0) throw new Error(`docker ${args[0]} failed.`);
  };
  const work = mkdtempSync(join(tmpdir(), "hylo-container-"));
  const require = createRequire(join(hostFolder, "blitz-dom/bake.mjs"));
  const playwright = (
    JSON.parse(readFileSync(require.resolve("playwright-core/package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  const commands = containerCommands(
    { ...build, out },
    {
      image: "hylo-build-" + build.target,
      container: "hylo-build-" + process.pid,
      context: work,
      playwright,
    },
  );
  try {
    const archive = join(work, "game.tar");
    const inputs = build.inputs?.length
      ? containerInputArchiveArgs(root, archive, build.inputs)
      : undefined;
    docker(commands.image);
    const tar = spawnSync("tar", gameArchiveArgs(root, archive), {
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (tar.status !== 0) throw new Error("tar could not pack " + root);
    if (
      inputs &&
      spawnSync("tar", inputs, { stdio: ["ignore", "inherit", "inherit"] }).status !== 0
    )
      throw new Error("tar could not add the chosen container inputs.");
    docker(commands.create);
    try {
      const file = openSync(archive, "r");
      try {
        docker(commands.copyIn, file);
      } finally {
        closeSync(file);
      }
      docker(commands.start);
      publishContainerOutput(out, platform, (staged) => docker(commands.copyOut(staged)));
    } finally {
      spawnSync("docker", commands.remove, { stdio: "ignore" });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The arguments for the build inside a container, leaving the outer command's inputs out. */
export function forwarded(args: readonly string[]): string[] {
  const kept: string[] = [];
  let positionals = 0;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--out" || arg === "--target" || arg === "--container-input") index++;
    else if (/^--(?:out|target|container-input)=/.test(arg)) continue;
    else if (arg.startsWith("-")) {
      kept.push(arg);
      // An option with a value takes the next argument.
      if (!arg.includes("=") && valued.has(arg.slice(2))) kept.push(args[++index]!);
    } else if (positionals++ >= 2) kept.push(arg); // "build" and the folder
  }
  return kept;
}
const valued = new Set([
  "name",
  "play",
  "seconds",
  "optimize",
  "explain",
  "shader-seconds",
  "splash",
  "title",
  "app-id",
  "app-version",
  "icon",
  "category",
  "info-plist",
  "entitlements",
  "sign",
  "shot",
  "web-address",
  "network",
  "preload",
]);
