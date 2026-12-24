#!/usr/bin/env node
// Writes THIRD-PARTY-LICENSES.txt for a platform package: the license of every
// Rust crate that is linked into the Blitz DOM library for that system. When the
// built package has a wgpu-native of its own, that is the library with Blitz in it.
// Usage: node licenses.mjs <key> [output file]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { librariesIn } from "../src/native-files.ts";
import { platforms } from "../src/platforms.ts";

const here = dirname(fileURLToPath(import.meta.url));
const targets = {
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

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
  let text = report(crates, textsOf);
  if (key.startsWith("linux-")) {
    // build.sh builds these two from their sources, which it leaves in its work folder.
    const work = process.env.HYLO_NATIVE_WORK ?? join(here, "../../../.reports/native", key);
    const rule = "\n" + "#".repeat(78) + "\n";
    const audio = cratesOf(join(work, "audio-source/Cargo.toml"));
    crates.push(...audio);
    text +=
      rule +
      "libwgpu_bun_shim.so is built from the shim of wgpu-bun (https://github.com/argon-chat/wgpu).\n\n" +
      readFileSync(join(work, "wgpu-source/LICENSE"), "utf8") +
      rule +
      "The audio binding is built from node-web-audio-api (https://github.com/ircam-ismm/node-web-audio-api).\n\n" +
      readFileSync(join(work, "audio-source/LICENSE"), "utf8") +
      rule +
      report(audio, textsOf, "The audio binding");
  }
  if (missing.length) throw new Error("No license found for " + missing.join(", "));
  writeFileSync(output, text);
  console.log(`${output}: ${crates.length} crates of ${crate}`);
}
