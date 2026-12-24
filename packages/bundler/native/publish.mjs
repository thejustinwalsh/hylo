#!/usr/bin/env node
// Publishes the platform packages, so that they exist before the main package
// that depends on them. The release workflow runs this, then lets changesets
// publish the main package. A version that npm already has is skipped, so a
// failed release can run again.
// Usage: node publish.mjs [--dry-run]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { librariesIn } from "../src/native-files.ts";
import { platforms } from "../src/platforms.ts";

const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = (args, options = {}) =>
  execFileSync("npm", args, { encoding: "utf8", shell: process.platform === "win32", ...options });

/** Whether npm has this version. Any failure other than "not found" is an error. */
export function isPublished(
  name,
  version,
  view = (spec) => npm(["view", spec, "version", "--json"]),
) {
  try {
    return view(`${name}@${version}`).trim() !== "";
  } catch (error) {
    if (/E404|404 Not Found/.test(String(error.stderr ?? error.stdout ?? error))) return false;
    throw error;
  }
}

/** What to do with one package: "private", "published", or "publish". */
export function planFor(manifest, published) {
  if (manifest.private) return "private";
  return published(manifest.name, manifest.version) ? "published" : "publish";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes("--dry-run");
  for (const platform of platforms) {
    const folder = join(bundler, "platforms", platform.key);
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const expected = [
      ...Object.values(librariesIn(join(folder, "lib"), platform)).map((file) => "lib/" + file),
      "LICENSE",
      "LICENSE-SDL3.txt",
      "THIRD-PARTY-LICENSES.txt",
    ];
    for (const file of expected)
      if (!existsSync(join(folder, file)))
        throw new Error(`${manifest.name} lacks ${file}. Build the native files first.`);
    const plan = planFor(manifest, isPublished);
    const label = `${manifest.name}@${manifest.version}`;
    if (plan === "published") console.log(label + " is already on npm");
    else if (plan === "private" || dryRun) {
      console.log(
        `${label}: ${plan === "private" ? "private, so not published" : "would be published"}. Its files:`,
      );
      npm(["pack", "--dry-run"], { cwd: folder, stdio: "inherit" });
    } else {
      console.log("publishing " + label);
      npm(["publish", "--access", "public", "--provenance"], { cwd: folder, stdio: "inherit" });
    }
  }
}
