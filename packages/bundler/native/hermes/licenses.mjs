#!/usr/bin/env node
// Writes the license texts of everything in a kit that is not the game's: Hylo, Hermes, SDL, the
// C and JavaScript parts of NOTICES.md, and each Rust crate. `hylo build` puts them into the app.
// Usage: node licenses.mjs ios-sim|ios|android <Hermes' source folder> <output file>
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { linkedCrates, report } from "../licenses.mjs";

const targets = {
  "ios-sim": "aarch64-apple-ios-sim",
  ios: "aarch64-apple-ios",
  android: "aarch64-linux-android",
};
const [system, hermes, output] = process.argv.slice(2);
if (!targets[system] || !output)
  throw new Error("usage: licenses.mjs <" + Object.keys(targets).join("|") + "> <hermes> <output>");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const host = join(root, "packages/host/runtime/hermes");
const fetched = join(root, ".reports");
const read = (file) => readFileSync(file, "utf8");

/** The comment at the start of a source file, which has its license. */
const head = (file) => {
  const text = read(file);
  const comment = /^\s*(\/\*[^]*?\*\/|(?:\/\/.*\n)+)/.exec(text);
  if (!comment) throw new Error(file + " starts without a license");
  return comment[1].replace(/^(?:\/\/|\/\*+| ?\*+\/?) ?/gm, "").trim();
};
/** A license inside a longer file, from one line to another. */
const inside = (file, from, to) => {
  const text = read(file);
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(file + " has no license where it was");
  return text.slice(start, end).trim();
};
const find = createRequire(join(root, "packages/bundler/package.json"));
/** The folder of an npm package, also when its exports hide package.json. */
const folderOf = (name, from) =>
  realpathSync(
    from.resolve
      .paths(name)
      .map((path) => join(path, name))
      .find(existsSync),
  );
const packageLicense = (name, from = find) => {
  const folder = folderOf(name, from);
  const file = readdirSync(folder).find((each) => /^licen[cs]e/i.test(each));
  if (!file) throw new Error(name + " has no license file");
  return read(join(folder, file));
};
const audio = createRequire(join(folderOf("node-web-audio-api", find), "package.json"));
const external = (path) => join(hermes, "external", path);
const shim = join(fetched, "hermes-apis/downloads/event-target-shim-6.0.2.tgz");

const crates = linkedCrates(
  JSON.parse(
    execFileSync(
      "cargo",
      [
        ...["metadata", "--format-version", "1", "--locked", "--filter-platform", targets[system]],
        ...["--manifest-path", join(host, "rust/Cargo.toml")],
      ],
      { encoding: "utf8", maxBuffer: 1 << 28 },
    ),
  ),
).filter((crate) => !crate.name.startsWith("hylo-"));
const missing = [];
const textsOf = (crate) => {
  const folder = dirname(crate.manifest_path);
  const names = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ name }) => name)
    .filter((name) => /^(?:licen[cs]e|copying|notice|unlicense|copyright)/i.test(name));
  if (!names.length && !crate.license) missing.push(crate.name);
  return names.sort().map((name) => read(join(folder, name)));
};
const licenseOf = (name) => {
  const text = textsOf(crates.find((crate) => crate.name === name)).find((each) =>
    /Apache License\s+Version 2\.0/.test(each),
  );
  if (!text) throw new Error(name + " has no Apache license");
  return text;
};

const { repository } = JSON.parse(read(join(root, "packages/bundler/package.json")));
const home = (repository.url ?? repository).replace(/^git\+|\.git$/g, "");
const mpl = crates
  .filter((crate) => crate.license === "MPL-2.0")
  .flatMap(textsOf)
  .find((text) => text.includes("Mozilla Public License Version 2.0"));
if (!mpl) throw new Error("No crate has the text of the MPL 2.0");
const parts = [
  [`Hylo (${home})`, read(join(root, "LICENSE"))],
  ["\u00b5Browser", read(join(root, "packages/ubrowser/LICENSE"))],
  ["Hermes (https://github.com/meta/hermes)", read(join(hermes, "LICENSE"))],
  ["LLVM, in Hermes", read(external("llvh/LICENSE.txt"))],
  [
    "libc++, in Hermes' regular expressions",
    read(join(hermes, "include/hermes/Regex/LICENSE.TXT")),
  ],
  ["dtoa, in Hermes", head(external("dtoa/dtoa.c"))],
  ["dragonbox, in Hermes", head(external("dragonbox/dragonbox/dragonbox.h"))],
  ["fast_float, in Hermes", head(external("fast_float/fast_float/fast_float.h"))],
  ["Boost.Context, in Hermes", read(external("boost/boost_1_86_0/LICENSE_1_0.txt"))],
  ...(system === "android"
    ? [["AsmJit, in Hermes", read(external("asmjit/asmjit/LICENSE.md"))]]
    : []),
  ["SDL (https://github.com/libsdl-org/SDL)", read(join(fetched, "sdl/SDL3-3.4.22/LICENSE.txt"))],
  [
    "Ada (https://github.com/ada-url/ada)",
    "Copyright 2023 Yagiz Nizipli and Daniel Lemire\n\n" + licenseOf("cpal"),
  ],
  [
    "stb_image (https://github.com/nothings/stb)",
    inside(join(fetched, "hermes-apis/vendor/stb_image.h"), "ALTERNATIVE A - MIT", "-----"),
  ],
  [
    "event-target-shim (https://github.com/mysticatea/event-target-shim)",
    execFileSync("tar", ["-xzOf", shim, "package/LICENSE"], { encoding: "utf8" }),
  ],
  [
    "node-web-audio-api (https://github.com/ircam-ismm/node-web-audio-api)",
    packageLicense("node-web-audio-api"),
  ],
  [
    "webidl-conversions (https://github.com/jsdom/webidl-conversions)",
    packageLicense("webidl-conversions", audio),
  ],
  [
    "WABT (https://github.com/WebAssembly/wabt), only in apps with WebAssembly",
    "Copyright 2016 WebAssembly Community Group participants\n\n" + licenseOf("cpal"),
  ],
  [
    "SIMDe (https://github.com/simd-everywhere/simde), only in apps with WebAssembly",
    read(join(fetched, "wabt/simde/COPYING")),
  ],
];
// Some crates only name their license.
const bare = crates.filter((crate) => crate.license && !textsOf(crate).length);
const notices = read(join(host, "NOTICES.md"));
const mit = /## The MIT License\n\n([^]*?)\n\n## /.exec(notices)?.[1];
if (!mit) throw new Error("NOTICES.md has no MIT license");
const byName = bare.map(
  ({ name, version, license, authors }) =>
    `${name} ${version} (${license})${authors.length ? ", by " + authors.join(", ") : ""}`,
);
const other = bare.filter(({ license }) => !/MIT|Apache-2\.0|MPL-2\.0/.test(license));
if (other.length)
  throw new Error("No license text for " + other.map((crate) => crate.name).join(", "));
const line = "#".repeat(78);
const text =
  "This app contains the software below. Each part comes with its own license.\n" +
  parts.map(([name, license]) => `\n${line}\n${name}\n${line}\n\n${license.trim()}\n`).join("") +
  `\n${line}\nRust crates\n${line}\n\n` +
  "The source of each crate is at https://crates.io/crates/<name>/<version>. Hylo changes some of\n" +
  "them. Its patches are in the folders packages/host/blitz-dom and packages/host/one-wgpu of its\n" +
  "own source.\n\n" +
  report(crates, textsOf, "The native library") +
  `\n${"=".repeat(78)}\nCrates without a license file of their own\n${"=".repeat(78)}\n\n` +
  `${byName.join("\n")}\n\nThe MIT License:\n\n${mit}\n\n` +
  `The Apache License 2.0:\n\n${licenseOf("cpal").trim()}\n\n` +
  `The Mozilla Public License 2.0:\n\n${mpl.trim()}\n`;
if (missing.length) throw new Error("No license found for " + missing.join(", "));
if (!existsSync(dirname(output))) throw new Error("No folder for " + output);
writeFileSync(output, text);
console.log(`${output}: ${parts.length} parts and ${crates.length} crates`);
