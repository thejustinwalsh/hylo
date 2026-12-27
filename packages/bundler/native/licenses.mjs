#!/usr/bin/env node
// Writes THIRD-PARTY-LICENSES.txt for a platform package: the licenses of uBrowser and Bun, and of
// every Rust crate in the Blitz DOM library and in the audio binding for that system. When the
// built package has a wgpu-native of its own, that is the library with Blitz in it. `hylo build`
// puts the file into each app, with the licenses that only it can know.
// Usage: node licenses.mjs <key> [output file]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { librariesIn } from "../src/native-files.ts";
import { platforms } from "../src/platforms.ts";

const here = dirname(fileURLToPath(import.meta.url));
const targets = {
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "steam-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

/** Where the source of the crates is, which the MPL asks for. */
export const crateSources =
  "The source of each crate is at https://crates.io/crates/<name>/<version>. Hylo changes some of\n" +
  "them. Its patches are in the folders packages/host/blitz-dom and packages/host/one-wgpu of its\n" +
  "own source.\n\n";

/** The crates that end up in the library: not build scripts, macros or tests. */
export function linkedCrates(metadata) {
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const packages = new Map(metadata.packages.map((item) => [item.id, item]));
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const { pkg, dep_kinds } of nodes.get(id).deps)
      if (dep_kinds.some(({ kind }) => kind === null)) visit(pkg);
  };
  visit(metadata.resolve.root);
  seen.delete(metadata.resolve.root);
  return [...seen]
    .map((id) => packages.get(id))
    .filter((item) => !item.targets.every((target) => target.kind.includes("proc-macro")))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** One text: the crates with their license names, then each distinct license text once. */
export function report(crates, textsOf, library = "The Blitz DOM library") {
  const texts = new Map();
  const lines = [
    library + " contains these Rust crates. Each license text below is given once,",
    "with the crates that carry it.",
    "",
  ];
  for (const crate of crates) {
    lines.push(`${crate.name} ${crate.version}: ${crate.license ?? "see its license file"}`);
    for (const text of textsOf(crate)) {
      const normal = text.replace(/\r\n/g, "\n").trim();
      const key = createHash("sha256").update(normal).digest("hex");
      if (!texts.has(key)) texts.set(key, { text: normal, crates: [] });
      texts.get(key).crates.push(`${crate.name} ${crate.version}`);
    }
  }
  for (const { text, crates: users } of texts.values())
    lines.push("", "=".repeat(78), [...new Set(users)].join(", "), "=".repeat(78), "", text);
  return lines.join("\n") + "\n";
}

/**
 * The crates that only name their license, with the text of each license that they name. `mit` is
 * the text of the MIT license without a copyright line. The others come from crates that have them.
 */
export function withoutFile(crates, textsOf, mit) {
  const bare = crates.filter((crate) => crate.license && !textsOf(crate).length);
  const other = bare.filter(({ license }) => !/MIT|Apache-2\.0|MPL-2\.0/.test(license));
  if (other.length)
    throw new Error("No license text for " + other.map((crate) => crate.name).join(", "));
  const find = (name, pattern) => {
    const text = crates.flatMap(textsOf).find((each) => pattern.test(each));
    if (!text) throw new Error("No crate has the text of the " + name);
    return text.replace(/\r\n/g, "\n").trim();
  };
  const names = bare.map(
    ({ name, version, license, authors = [] }) =>
      `${name} ${version} (${license})${authors.length ? ", by " + authors.join(", ") : ""}`,
  );
  const rule = "=".repeat(78);
  return (
    `\n${rule}\nCrates without a license file of their own\n${rule}\n\n${names.join("\n")}\n\n` +
    `The MIT License:\n\n${mit}\n\n` +
    `The Apache License 2.0:\n\n${find("Apache License 2.0", /^\s*Apache License\s+Version 2\.0/)}\n\n` +
    `The Mozilla Public License 2.0:\n\n${find("MPL 2.0", /^\s*Mozilla Public License Version 2\.0/)}\n`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [key, output = join(here, "../platforms", key ?? "", "THIRD-PARTY-LICENSES.txt")] =
    process.argv.slice(2);
  if (!targets[key])
    throw new Error("usage: licenses.mjs <" + Object.keys(targets).join("|") + ">");
  const platform = platforms.find((item) => item.key === key);
  const { dom } = librariesIn(join(here, "../platforms", key, "lib"), platform);
  const crate = dom === platform.wgpuLibraries.native ? "one-wgpu" : "blitz-dom";
  const manifest = join(here, "../../host", crate, "Cargo.toml");
  const cratesOf = (manifest) =>
    linkedCrates(
      JSON.parse(
        execFileSync(
          "cargo",
          [
            "metadata",
            "--format-version",
            "1",
            "--locked",
            "--filter-platform",
            targets[key],
            "--manifest-path",
            manifest,
          ],
          { encoding: "utf8", maxBuffer: 1 << 28 },
        ),
      ),
    );
  const missing = [];
  const textsOf = (crate) => {
    const folder = dirname(crate.manifest_path);
    const files = readdirSync(folder).filter((name) =>
      /^(?:licen[cs]e|copying|notice|unlicense|copyright)/i.test(name),
    );
    if (!files.length && !crate.license) missing.push(crate.name);
    return files.sort().flatMap((name) => {
      try {
        return [readFileSync(join(folder, name), "utf8")];
      } catch {
        return []; // a folder of licenses
      }
    });
  };
  const crates = cratesOf(manifest);
  // build.sh leaves the sources in its work folder. On macOS and Windows the audio binding is the
  // published one, whose own list of crates is not known, so this is the list of our lock file.
  const work = process.env.HYLO_NATIVE_WORK ?? join(here, "../../../.reports/native", key);
  const linux = platform.os === "linux";
  copyFileSync(join(here, "audio/Cargo.lock"), join(work, "audio-source/Cargo.lock"));
  const audio = cratesOf(join(work, "audio-source/Cargo.toml"));
  const read = (path) => readFileSync(join(here, path), "utf8");
  const mit = read("../../../LICENSE")
    .replace(/^[^]*?(?=Permission is hereby)/, "")
    .trim();
  const { dependencies } = JSON.parse(read(`../platforms/${key}/package.json`));
  const bun = dependencies[platform.bun.package];
  const rule = "#".repeat(78);
  const section = (title, text) => `${rule}\n${title}\n${rule}\n\n${text.trim()}\n\n`;
  const text =
    section("\u00b5Browser", read("../../ubrowser/LICENSE")) +
    section(`Bun ${bun} (https://github.com/oven-sh/bun)`, read(`licenses/bun-${bun}.md`)) +
    (linux
      ? section(
          "The shim of wgpu-bun (https://github.com/argon-chat/wgpu)",
          readFileSync(join(work, "wgpu-source/LICENSE"), "utf8"),
        )
      : "") +
    section("Rust crates", crateSources + report(crates, textsOf)) +
    section(
      "Rust crates of node-web-audio-api (https://github.com/ircam-ismm/node-web-audio-api)",
      readFileSync(join(work, "audio-source/LICENSE"), "utf8") +
        "\n\n" +
        report(audio, textsOf, "The audio binding"),
    ) +
    withoutFile([...crates, ...audio], textsOf, mit);
  if (missing.length) throw new Error("No license found for " + missing.join(", "));
  writeFileSync(output, text);
  console.log(
    `${output}: ${crates.length} crates of ${crate}, ${audio.length} of the audio binding`,
  );
}
