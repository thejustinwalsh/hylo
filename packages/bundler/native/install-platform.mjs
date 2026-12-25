#!/usr/bin/env node
// Installs a packed platform package into an empty project, as the main package would get it.
// Usage: node install-platform.mjs <folder with the tarball> <platform key> <new project folder>
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [packages, key, project] = process.argv.slice(2);
const { name } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const file = readdirSync(packages).find((one) => one.includes(key) && one.endsWith(".tgz"));
if (!file) throw new Error(`${packages} has no package for ${key}`);
mkdirSync(project, { recursive: true });
const tarball = "file:" + resolve(packages, file).replaceAll("\\", "/");
writeFileSync(
  join(project, "package.json"),
  JSON.stringify({ name, private: true, optionalDependencies: { [`${name}-${key}`]: tarball } }),
);
// On Windows npm is a script, which only a shell starts.
execSync("npm install --no-audit --no-fund && npm ls --all", { cwd: project, stdio: "inherit" });
