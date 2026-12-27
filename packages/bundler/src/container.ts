// Builds a Linux app from another system, in a Docker container of the app's
// CPU. Nothing is mounted: the game's files are copied in and the app is
// copied out, so a remote Docker (DOCKER_HOST, or a docker context) works too.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostFolder } from "./native-app.ts";
import { checkOutput } from "./output.ts";
import { platforms } from "./platforms.ts";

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
    "--no-xattrs",
    ...(process.platform === "darwin" ? ["--no-mac-metadata"] : []),
    ...localFolders.flatMap((name) => ["--exclude", name]),
    "-C",
    root,
    ...sources,
  ];
}

export interface ContainerBuild {
  root: string;
  target: ContainerTarget;
  /** The app folder on this machine. */
  out: string;
  /** The other arguments of `hylo build`, with paths from the game's folder. */
  arguments: readonly string[];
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
    copyOut: ["cp", names.container + ":/out/.", build.out],
    remove: ["rm", "--force", names.container],
  };
}

export function buildInContainer(build: ContainerBuild): void {
  const root = resolve(build.root);
  const out = resolve(build.out);
  const key = build.target === "steam" ? "steam-x64" : build.target;
  checkOutput(out, platforms.find((platform) => platform.key === key)!);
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
    docker(commands.image);
    const archive = join(work, "game.tar");
    const tar = spawnSync("tar", gameArchiveArgs(root, archive), {
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (tar.status !== 0) throw new Error("tar could not pack " + root);
    docker(commands.create);
    try {
      const file = openSync(archive, "r");
      try {
        docker(commands.copyIn, file);
      } finally {
        closeSync(file);
      }
      docker(commands.start);
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out, { recursive: true });
      docker(commands.copyOut);
    } finally {
      spawnSync("docker", commands.remove, { stdio: "ignore" });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The arguments of `hylo build` for the build inside a container: all but the folder, --out and --target. */
export function forwarded(args: readonly string[]): string[] {
  const kept: string[] = [];
  let positionals = 0;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--out" || arg === "--target") index++;
    else if (arg.startsWith("--out=") || arg.startsWith("--target=")) continue;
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
