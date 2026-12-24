#!/usr/bin/env node
// Prints `build=true` when a release run has something to publish, and so must
// build the native libraries first. Pending changesets mean that the run only
// opens the release pull request. DRY_RUN=true always builds.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPublished } from "./publish.mjs";

/** Whether to build: `pending` changesets, the main manifest, and a lookup on npm. */
export function needsBuild({ dryRun, pending, manifest, published }) {
  if (dryRun) return true;
  if (pending > 0 || manifest.private) return false;
  return !published(manifest.name, manifest.version);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");
  const pending = readdirSync(join(bundler, "../../.changeset")).filter(
    (name) => name.endsWith(".md") && name !== "README.md",
  ).length;
  const manifest = JSON.parse(readFileSync(join(bundler, "package.json"), "utf8"));
  const dryRun = process.env.DRY_RUN === "true";
  const build = needsBuild({ dryRun, pending, manifest, published: isPublished });
  console.error(
    `${manifest.name}@${manifest.version}: ${pending} pending changesets, ` +
      `${manifest.private ? "private" : "public"}${dryRun ? ", dry run" : ""}`,
  );
  console.log("build=" + build);
}
