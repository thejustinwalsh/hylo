#!/usr/bin/env node
// Records and checks how each shipped library links: the libraries it needs,
// where it looks for them, and the oldest system it loads on. An app folder
// only works on another machine when these stay as they are, so a build that
// changes one fails until the new file in linkage/ is committed.
//
// Usage: node linkage.mjs check <folder> --key linux-x64 [--max-glibc 2.31]
//        node linkage.mjs audit <folder> --key steam-x64 --max-glibc 2.41
//        node linkage.mjs capture <folder> --key linux-x64
//        node linkage.mjs print <file>...
// ELF files need readelf, and Mach-O files need otool and codesign.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HEADER = "# linkage v1";
const goldens = join(dirname(fileURLToPath(import.meta.url)), "linkage");

const run = (command, args) => execFileSync(command, args, { encoding: "utf8" });

/** "elf", "macho", "pe", or undefined for a file that is not a library. */
export function formatOf(bytes) {
  if (bytes.length < 4) return undefined;
  const magic = bytes.readUInt32BE(0);
  if (magic === 0x7f454c46) return "elf";
  if ([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic))
    return "macho";
  if (bytes.readUInt16LE(0) === 0x5a4d) return "pe";
  return undefined;
}

/** A path that only exists on the machine that built the library. */
const isBuildPath = (path) =>
  /^(?:\/|[A-Za-z]:[\\/])/.test(path) && !/^\/(?:usr\/lib|System\/|lib)/.test(path);

const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  for (let index = 0; index < Math.max(x.length, y.length); index++)
    if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) - (y[index] ?? 0);
  return 0;
};

/** The lines of `readelf -d` and `readelf -V` that matter. */
export function elfSignature(dynamic, versions) {
  const lines = [HEADER, "format elf"];
  const all = (pattern) => [...dynamic.matchAll(pattern)].map((match) => match[1]);
  for (const name of all(/\(NEEDED\).*\[(.+?)\]/g).sort()) lines.push("needed " + name);
  for (const paths of all(/\((?:RUNPATH|RPATH)\).*\[(.*?)\]/g))
    for (const path of paths.split(":").filter(Boolean)) lines.push("rpath " + path);
  for (const name of all(/\(SONAME\).*\[(.+?)\]/g)) lines.push("soname " + name);
  const glibc = [...versions.matchAll(/GLIBC_(\d+(?:\.\d+)+)/g)].map((match) => match[1]);
  if (glibc.length) lines.push("glibc " + glibc.sort(compareVersions).at(-1));
  return lines;
}

/** The lines of `otool -L` and `otool -l` that matter. */
export function machoSignature(libraries, commands, signed) {
  const lines = [HEADER, "format macho"];
  const [id, ...loads] = libraries
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (")[0])
    .filter(Boolean);
  lines.push("id " + id);
  for (const load of loads.sort()) lines.push("load " + load);
  for (const [, path] of commands.matchAll(/cmd LC_RPATH\n\s*cmdsize \d+\n\s*path (.+?) \(offset/g))
    lines.push("rpath " + path);
  const minimum = /cmd LC_BUILD_VERSION[^]*?minos (\S+)/.exec(commands);
  if (minimum) lines.push("minos " + minimum[1]);
  lines.push(signed ? "codesign present" : "codesign absent");
  return lines;
}

/** The DLLs that a PE file imports, read from its import table. */
export function peSignature(bytes) {
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.readUInt32LE(pe) !== 0x4550) throw new Error("not a PE file");
  const sections = bytes.readUInt16LE(pe + 6);
  const optional = pe + 24;
  const magic = bytes.readUInt16LE(optional);
  if (magic !== 0x20b && magic !== 0x10b) throw new Error("unknown PE optional header");
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const table = optional + bytes.readUInt16LE(pe + 20);
  const offsetOf = (rva) => {
    for (let index = 0; index < sections; index++) {
      const section = table + index * 40;
      const start = bytes.readUInt32LE(section + 12);
      const size = Math.max(bytes.readUInt32LE(section + 8), bytes.readUInt32LE(section + 16));
      if (rva >= start && rva < start + size) return rva - start + bytes.readUInt32LE(section + 20);
    }
    throw new Error("address outside every section");
  };
  const names = [];
  const imports = bytes.readUInt32LE(directories + 8);
  if (imports)
    for (let entry = offsetOf(imports); ; entry += 20) {
      const name = bytes.readUInt32LE(entry + 12);
      if (!name) break;
      const start = offsetOf(name);
      names.push(bytes.toString("latin1", start, bytes.indexOf(0, start)).toLowerCase());
    }
  return [HEADER, "format pe", ...[...new Set(names)].sort().map((name) => "import " + name)];
}

/** The folders of a person or of a CI job that a library names, as in the text of an error. */
export function namedFolders(bytes) {
  const found = bytes
    .toString("latin1")
    .matchAll(
      /(?:\/(?:Users|home|root|workspace)|\/[\w./-]*(?=\/registry\/src\/))\/[\w./-]+|[A-Z]:\\(?:Users|a)\\[\w.\\/-]+/g,
    );
  return [...new Set(Array.from(found, ([path]) => path))].sort();
}

/** The signature of one file, or undefined when it is not a library. */
export function signature(file) {
  const bytes = readFileSync(file);
  const format = formatOf(bytes);
  if (format === "elf")
    return elfSignature(run("readelf", ["-d", "-W", file]), run("readelf", ["-V", "-W", file]));
  if (format === "macho") {
    let signed = true;
    try {
      execFileSync("codesign", ["--verify", file], { stdio: "ignore" });
    } catch {
      signed = false;
    }
    return machoSignature(run("otool", ["-L", file]), run("otool", ["-l", file]), signed);
  }
  if (format === "pe") return peSignature(bytes);
  return undefined;
}

/** What is wrong with a signature, whatever was recorded before. */
export function problems(lines, maxGlibc) {
  const found = [];
  for (const line of lines) {
    const [kind, value = ""] = line.split(/ (.*)/s);
    if (["needed", "load", "rpath", "id", "import"].includes(kind) && isBuildPath(value))
      found.push("a path of the build machine: " + line);
    if (kind === "glibc" && maxGlibc && compareVersions(value, maxGlibc) > 0)
      found.push(`needs glibc ${value}, which is newer than ${maxGlibc}`);
    if (line === "codesign absent") found.push("not signed, so macOS on arm64 refuses to load it");
  }
  return found;
}

const isLibrary = (name) => /\.(?:dylib|dll|node)$|\.so(?:\.\d+)*$/.test(name);

function main([verb, ...rest]) {
  const option = (name) => {
    const index = rest.indexOf("--" + name);
    return index < 0 ? undefined : rest.splice(index, 2)[1];
  };
  const key = option("key");
  const maxGlibc = option("max-glibc");
  if (verb === "print") {
    for (const file of rest)
      console.log(`${file}\n${(signature(file) ?? ["not a library"]).join("\n")}\n`);
    return 0;
  }
  const [folder] = rest;
  if (!["check", "audit", "capture"].includes(verb) || !folder || !key) {
    console.error("usage: linkage.mjs check|audit|capture <folder> --key <key> [--max-glibc 2.31]");
    return 2;
  }
  const files = readdirSync(folder).filter(isLibrary).sort();
  if (!files.length) {
    console.error("No libraries in " + folder);
    return 1;
  }
  let failed = false;
  for (const name of files) {
    const file = join(folder, name);
    const bytes = readFileSync(file);
    if (
      key === "steam-x64" &&
      (bytes.length < 20 ||
        formatOf(bytes) !== "elf" ||
        bytes[4] !== 2 ||
        bytes[5] !== 1 ||
        bytes.readUInt16LE(18) !== 62)
    ) {
      console.error(`${name}: expected a little-endian x86-64 ELF library`);
      failed = true;
      continue;
    }
    const lines = signature(file);
    if (!lines) {
      console.error(`${name}: not a library of a known format`);
      failed = true;
      continue;
    }
    const folders = namedFolders(bytes);
    if (folders.length) {
      const [first] = folders;
      console.error(
        `${name}: names ${folders.length} files of the build machine, such as ${first}`,
      );
      failed = true;
    }
    const text = lines.join("\n") + "\n";
    const golden = join(goldens, key, name + ".txt");
    for (const problem of problems(lines, maxGlibc)) {
      console.error(`${name}: ${problem}`);
      failed = true;
    }
    if (verb === "audit") {
      console.log(`${name}\n${text}`);
    } else if (verb === "capture") {
      mkdirSync(dirname(golden), { recursive: true });
      writeFileSync(golden, text);
      console.log("wrote " + golden);
    } else {
      // Git may check the file out with Windows line endings.
      const recorded = existsSync(golden)
        ? readFileSync(golden, "utf8").replaceAll("\r\n", "\n")
        : "";
      if (recorded === text) {
        console.log(`${name}: as recorded`);
        continue;
      }
      const expected = recorded.split("\n");
      console.error(`${name}: differs from linkage/${key}/${basename(golden)}`);
      for (const line of expected) if (line && !lines.includes(line)) console.error("  - " + line);
      for (const line of lines) if (!expected.includes(line)) console.error("  + " + line);
      console.error(`The whole file should be:\n${text}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = main(process.argv.slice(2));
