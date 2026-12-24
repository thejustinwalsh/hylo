#!/usr/bin/env node
// Writes the package of each platform from the table in src/platforms.ts and
// the name and version of the main package, and puts them in one changesets
// group. Run it after changing either.
// Usage: node packages.mjs [--check]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { platformPackageName, platforms, versions } from "../src/platforms.ts";

const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = join(bundler, "../..");
const mainPath = join(bundler, "package.json");
const json = (value) => JSON.stringify(value, null, 2) + "\n";

/** Every generated file, by its path. The main package.json is one of them. */
export function generate() {
  const main = JSON.parse(readFileSync(mainPath, "utf8"));
  const files = new Map();
  const optional = {};
  for (const platform of platforms) {
    const name = platformPackageName(main.name, platform.key);
    optional[name] = main.version;
    const folder = join(bundler, "platforms", platform.key);
    files.set(
      join(folder, "package.json"),
      json({
        name,
        version: main.version,
        ...(main.private && { private: true }),
        description: `The native libraries of ${main.name} for ${platform.key}.`,
        license: "MIT",
        repository: { ...main.repository, directory: `packages/bundler/platforms/${platform.key}` },
        os: [platform.os],
        cpu: [platform.cpu],
        ...(platform.libc && { libc: [platform.libc] }),
        files: ["lib", "LICENSE", "LICENSE-SDL3.txt", "THIRD-PARTY-LICENSES.txt"],
        dependencies: {
          [platform.bun.package]: versions.bun,
          [platform.wgpu]: versions.wgpu,
        },
      }),
    );
    files.set(
      join(folder, "README.md"),
      `# ${name}\n\nThe native libraries of [${main.name}](${main.homepage}) for ${platform.key}: ` +
        `the window library, SDL3 and the Blitz DOM library. ${main.name} installs this package ` +
        `on that system. Do not install it yourself.\n\nThe licenses of the bundled code are in ` +
        `\`LICENSE-SDL3.txt\` and \`THIRD-PARTY-LICENSES.txt\`.\n`,
    );
    files.set(join(folder, "LICENSE"), readFileSync(join(repository, "LICENSE"), "utf8"));
  }
  // What the host imports when an app is compiled, at the versions that the
  // examples in this repository pin.
  const read = (path) => JSON.parse(readFileSync(join(repository, path), "utf8"));
  const audio = read("examples/ubrowser/webgpu/audio/package.json").dependencies;
  const page = read("examples/ubrowser/dom-composition/package.json").devDependencies;
  const dependencies = {
    "node-web-audio-api": audio["node-web-audio-api"],
    "playwright-core": page["playwright-core"],
    postcss: page.postcss,
    "postcss-selector-parser": page["postcss-selector-parser"],
    "wgpu-bun": versions.wgpu,
  };
  files.set(mainPath, json({ ...main, dependencies, optionalDependencies: optional }));
  // The main package and the platform packages always have the same version.
  const changesets = join(repository, ".changeset/config.json");
  files.set(
    changesets,
    json({
      ...JSON.parse(readFileSync(changesets, "utf8")),
      fixed: [[main.name, ...Object.keys(optional)]],
    }),
  );
  return files;
}

/** Whether a file already has the generated content. The formatter may reorder JSON keys. */
export function upToDate(path, text) {
  if (!existsSync(path)) return false;
  const current = readFileSync(path, "utf8");
  return path.endsWith(".json")
    ? isDeepStrictEqual(JSON.parse(current), JSON.parse(text))
    : current === text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let stale = false;
  for (const [path, text] of generate()) {
    if (upToDate(path, text)) continue;
    stale = true;
    if (process.argv.includes("--check")) console.error(path + " is out of date");
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      console.log("wrote " + path);
    }
  }
  if (stale && process.argv.includes("--check")) {
    console.error("Run: node packages/bundler/native/packages.mjs");
    process.exitCode = 1;
  }
}
