#!/usr/bin/env node
// Puts the built files of a packed platform package back into its folder in
// this checkout, so that the release publishes what the build job tested.
// Usage: node unpack.mjs <tarball>
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { platformPackageName, platforms } from "../src/platforms.ts";

const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The platform folder that a packed manifest belongs to. It must match this checkout. */
export function folderOf(packed, main) {
  const platform = platforms.find(({ key }) => platformPackageName(main.name, key) === packed.name);
  if (!platform) throw new Error(`${packed.name} is not a platform package of ${main.name}`);
  if (packed.version !== main.version)
    throw new Error(`${packed.name} was built as ${packed.version}, but this is ${main.version}`);
  return platform.key;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tarball = resolve(process.argv[2]);
  const stage = mkdtempSync(join(tmpdir(), "hylo-unpack-"));
  try {
    execFileSync("tar", ["-xzf", tarball, "-C", stage]);
    const read = (path) => JSON.parse(readFileSync(path, "utf8"));
    const key = folderOf(
      read(join(stage, "package/package.json")),
      read(join(bundler, "package.json")),
    );
    for (const name of ["lib", "LICENSE-SDL3.txt", "THIRD-PARTY-LICENSES.txt"])
      cpSync(join(stage, "package", name), join(bundler, "platforms", key, name), {
        recursive: true,
      });
    console.log(`${tarball} -> platforms/${key}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
