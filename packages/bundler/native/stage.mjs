#!/usr/bin/env node
// Prepares the main package for `npm pack`: writes dist/, which mirrors the
// part of this repository that a native build uses. The files keep their
// paths, so every relative import and path works as it does in a checkout.
//
// dist/packages/bundler/src/cli.js   the command, bundled for Node
// dist/packages/bundler/src/...      compile.ts and what it imports, for the pinned Bun
// dist/examples/ubrowser/...         the host that is compiled into each app
//
// Usage: node stage.mjs   (needs bun for the bundle)
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = resolve(bundler, "../..");

/** Files that Bun or Node load from the installed package, and everything they import. */
const entries = [
  "packages/bundler/src/compile.ts",
  "packages/bundler/src/script.ts",
  "examples/ubrowser/blitz-dom/page.ts",
  "examples/ubrowser/blitz-dom/run.ts",
  "examples/ubrowser/blitz-dom/bake.mjs",
];

/** The relative imports of a source text, including `new URL("./x", import.meta.url)`. */
export function relativeImports(text) {
  const found = new Set();
  const patterns = [
    /\b(?:import|export)\s[^"';]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\s*["'](\.{1,2}\/[^"']+)["']/g,
    /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
    /\bnew URL\(\s*["'](\.{1,2}\/[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

/** Every file that the entries reach, as paths from `root`. A folder or missing file is skipped. */
export function closure(
  root,
  starts,
  read = (path) => readFileSync(path, "utf8"),
  isFile = isAFile,
) {
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path) || !isFile(join(root, path))) return;
    seen.add(path);
    if (!/\.(?:ts|tsx|mjs|js)$/.test(path)) return;
    for (const specifier of relativeImports(read(join(root, path)))) {
      const target = relative(root, resolve(root, dirname(path), specifier)).replaceAll("\\", "/");
      if (target.startsWith(".."))
        throw new Error(`${path} imports ${specifier}, outside the repository`);
      // A type-only import of a .d.ts file is written without its extension.
      visit(isFile(join(root, target)) ? target : target + ".d.ts");
    }
  };
  for (const start of starts) {
    if (!isFile(join(root, start))) throw new Error(start + " does not exist");
    visit(start);
  }
  return [...seen].sort();
}

function isAFile(path) {
  try {
    return readdirSync(dirname(path), { withFileTypes: true }).some(
      (entry) => entry.isFile() && join(dirname(path), entry.name) === path,
    );
  } catch {
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = join(bundler, "dist");
  rmSync(dist, { recursive: true, force: true });
  const files = closure(repository, entries);
  for (const file of files) cpSync(join(repository, file), join(dist, file));
  // Files that the sources read by path, not by import.
  for (const entry of readdirSync(join(bundler, "src"), { withFileTypes: true }))
    if (entry.isFile() && !/\.ts$/.test(entry.name))
      cpSync(join(bundler, "src", entry.name), join(dist, "packages/bundler/src", entry.name));
  // The command finds the platform package from this manifest, and bake.mjs
  // finds playwright-core from the one beside it. Both resolve upwards into
  // the node_modules that the main package is installed in.
  cpSync(join(bundler, "package.json"), join(dist, "packages/bundler/package.json"));
  mkdirSync(join(dist, "examples/ubrowser/dom-composition"), { recursive: true });
  writeFileSync(
    join(dist, "examples/ubrowser/dom-composition/package.json"),
    '{ "type": "module" }\n',
  );
  writeFileSync(join(dist, "package.json"), '{ "type": "module" }\n');
  execFileSync(
    "bun",
    [
      "build",
      join(bundler, "src/cli.ts"),
      "--target",
      "node",
      "--format",
      "esm",
      "--outfile",
      join(dist, "packages/bundler/src/cli.js"),
    ],
    { stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" },
  );
  if (!existsSync(join(dist, "packages/bundler/src/cli.js")))
    throw new Error("The command was not bundled");
  console.log(`dist: ${files.length} host files and the command`);
}
