#!/usr/bin/env node
// Prepares the main package for `npm pack`: writes dist/, which mirrors the
// part of this repository that a native build uses. The files keep their
// paths, so every relative import and path works as it does in a checkout.
// The installed package has no ubrowser package, so its imports become relative.
//
// dist/packages/bundler/src/*.js     the command and both plugins, bundled for Node
// dist/packages/bundler/src/...      compile.ts and what it imports, for the pinned Bun
// dist/packages/host/...             the host that is compiled into each app
//
// Usage: node stage.mjs   (needs bun for the bundle)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bundler = join(dirname(fileURLToPath(import.meta.url)), "..");
const repository = resolve(bundler, "../..");

/** Files that Bun or Node load from the installed package, and everything they import. */
const entries = [
  "packages/bundler/src/compile.ts",
  "packages/bundler/src/script.ts",
  "packages/bundler/src/text-key.ts",
  "packages/host/blitz-dom/page.ts",
  "packages/host/blitz-dom/run.ts",
  "packages/host/blitz-dom/dev.ts",
  "packages/host/blitz-dom/splash-preview.ts",
  "packages/host/webgpu/adapter-probe.ts",
  "packages/host/workers/dev-worker.ts",
  "packages/host/workers/run-text.ts",
  // worker-stage.ts names these by path.
  "packages/host/workers/app-files.ts",
  "packages/host/workers/send-origin.ts",
  "packages/host/webgpu/audio/native-binding.ts",
  "packages/host/blitz-dom/bake.mjs",
  "packages/host/blitz-dom/icon.mjs",
  // A phone app. bundle.ts and the kit name these files by path.
  "packages/bundler/src/phone-compile.ts",
  "packages/host/runtime/hermes/wasm-build.ts",
  "packages/host/workers/hermes/ready.ts",
  "packages/host/workers/hermes/polls.awk",
  "packages/host/runtime/hermes/bundle.ts",
  "packages/host/runtime/hermes/start.ts",
  "packages/host/runtime/hermes/bun-ffi.ts",
  "packages/host/runtime/hermes/host-paths.ts",
  "packages/host/runtime/hermes/audio/native.ts",
  "packages/host/runtime/hermes/audio/worklet.ts",
  "packages/host/runtime/hermes.ts",
  "packages/host/runtime/hermes/phone/run-app.ts",
  "packages/host/runtime/hermes/phone/dev-app.ts",
  "packages/host/runtime/hermes/phone/dev-worker.ts",
  "packages/host/runtime/hermes/phone/dev-read-text.ts",
  "packages/host/runtime/hermes/phone/host.ts",
  "packages/host/runtime/hermes/phone/provider.ts",
  "packages/host/runtime/hermes/phone/pipeline-recorder.ts",
];

/** What Node or Bun runs: the command, the plugins, and the modules that the Vite plugin loads by address. */
const commands = [
  "cli.ts",
  "vite.ts",
  "bun.ts",
  "build.ts",
  "dev.ts",
  "dev-gaps.ts",
  "phone-dev.ts",
  "oxlint.ts",
];

/** The files behind the imports of μBrowser by name. */
const ubrowser = { "ubrowser/core": "packages/ubrowser/core.ts" };
const byName = /(\bfrom\s*|\bimport\s*|\bimport\(\s*)["'](ubrowser(?:\/[^"']+)?)["']/g;

/** The source of the file at `path`, with each import of μBrowser by name as a relative import. */
export function withRelativeUbrowser(path, text) {
  return text.replace(byName, (_, before, name) => {
    if (!Object.hasOwn(ubrowser, name))
      throw new Error(`${path} imports ${name}, which is not packed`);
    const target = relative(dirname(path), ubrowser[name]).replaceAll("\\", "/");
    return before + JSON.stringify(target.startsWith(".") ? target : "./" + target);
  });
}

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
    for (const specifier of relativeImports(withRelativeUbrowser(path, read(join(root, path))))) {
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

const dist = join(bundler, "dist");
if (process.argv[1] !== fileURLToPath(import.meta.url)) {
  // Imported by a test.
} else if (process.argv.includes("--clean")) {
  // After packing: with dist/ present, a checkout would run the packed code.
  rmSync(dist, { recursive: true, force: true });
} else {
  rmSync(dist, { recursive: true, force: true });
  const files = closure(repository, entries);
  for (const file of files) {
    cpSync(join(repository, file), join(dist, file));
    if (!/\.(?:ts|mjs|js)$/.test(file)) continue;
    const text = readFileSync(join(repository, file), "utf8");
    const packed = withRelativeUbrowser(file, text);
    if (packed !== text) writeFileSync(join(dist, file), packed);
  }
  // Files that the sources read by path, not by import.
  for (const entry of readdirSync(join(bundler, "src"), { withFileTypes: true }))
    if (entry.isFile() && !/\.ts$/.test(entry.name))
      cpSync(join(bundler, "src", entry.name), join(dist, "packages/bundler/src", entry.name));
  // The command finds the platform package from this manifest. The host finds
  // its packages upwards, in the node_modules that the main package is in.
  cpSync(join(bundler, "package.json"), join(dist, "packages/bundler/package.json"));
  writeFileSync(join(dist, "package.json"), '{ "type": "module" }\n');
  const source = join(dist, "packages/bundler/src");
  execFileSync(
    "bun",
    [
      "build",
      ...commands.map((file) => join(bundler, "src", file)),
      "--target=node",
      "--format=esm",
      "--splitting",
      "--outdir=" + source,
    ],
    { stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" },
  );
  for (const file of commands)
    if (!existsSync(join(source, file.replace(/\.ts$/, ".js"))))
      throw new Error(file + " was not bundled");
  console.log(`dist: ${files.length} host files and the command`);
}
