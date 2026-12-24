import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveWindowAccess, type DynamicAccess } from "./window-access.ts";

const repository = fileURLToPath(new URL("../../..", import.meta.url));
const host = join(repository, "examples/ubrowser/blitz-dom");
const webgpu = join(repository, "examples/ubrowser/webgpu");

export interface BuildOptions {
  /** The game's project folder, with its own Vite config and dependencies. */
  readonly root: string;
  readonly out?: string;
  readonly name?: string;
  /** Test input compiled into the executable. */
  readonly play?: string;
  /** Print which parts of the runtime are kept or removed, and why. */
  readonly explain?: boolean;
}

export interface BuildResult {
  readonly executable: string;
  readonly executableBytes: number;
  /** The whole folder, with the native libraries and assets. */
  readonly bytes: number;
  readonly dynamic: readonly (DynamicAccess & { readonly file: string })[];
}

/** Build the page with the game's own Vite and config, without changing its files. */
async function buildPage(root: string, dist: string): Promise<BuildResult["dynamic"]> {
  const entry = createRequire(join(root, "package.json")).resolve("vite/package.json");
  const { exports, module } = createRequire(entry)(entry) as {
    exports: Record<string, { import?: string | { default: string } } | string>;
    module?: string;
  };
  const main = exports["."];
  const target = typeof main === "string" ? main : main?.import;
  const file = (typeof target === "string" ? target : target?.default) ?? module;
  if (!file) throw new Error("Cannot find the entry point of Vite in " + root);
  const vite = await import(pathToFileURL(join(entry, "..", file)).href);
  const dynamic: (DynamicAccess & { file: string })[] = [];
  // Some configs read the working directory.
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await vite.build({
      root,
      base: "./",
      logLevel: "warn",
      build: { outDir: dist, emptyOutDir: true, sourcemap: false, modulePreload: false },
      experimental: {
        // Assets sit beside the page, but the code moves into the executable.
        renderBuiltUrl: (name: string, { hostType }: { hostType: string }) =>
          hostType === "js"
            ? { runtime: `new URL(${JSON.stringify(name)}, location.href).href` }
            : { relative: true },
      },
      plugins: [
        {
          name: "hylo:window",
          enforce: "post",
          generateBundle(_: unknown, bundle: Record<string, { type: string; code: string }>) {
            for (const [name, chunk] of Object.entries(bundle)) {
              if (chunk.type !== "chunk") continue;
              const result = resolveWindowAccess(chunk.code);
              chunk.code = result.code;
              for (const access of result.dynamic) dynamic.push({ file: name, ...access });
            }
          },
        },
      ],
    });
  } finally {
    process.chdir(cwd);
  }
  if (!existsSync(join(dist, "index.html"))) throw new Error("The build has no index.html");
  return dynamic;
}

function* files(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

export async function build(options: BuildOptions): Promise<BuildResult> {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Native builds need macOS on arm64.");
  const root = resolve(options.root);
  const name = options.name ?? basename(root);
  if (!/^[\w.-]+$/.test(name)) throw new Error("The name can use letters, digits, ., _ and -");
  const out = resolve(options.out ?? join(root, "dist-native"));
  // Replace only a folder that an earlier build made.
  if (
    existsSync(out) &&
    readdirSync(out).length &&
    !existsSync(join(out, "lib/libhylo_blitz_dom.dylib"))
  )
    throw new Error(out + " is not a native build. Choose another output folder.");
  mkdirSync(join(out, ".."), { recursive: true });
  // Build beside the output so that a failed build leaves the last one in place.
  const stage = mkdtempSync(out + ".tmp-");
  try {
    const dist = join(stage, "dist");
    const dynamic = await buildPage(root, dist);
    execFileSync(process.execPath, [join(host, "bake.mjs"), join(dist, "index.html")], {
      stdio: ["ignore", "ignore", "inherit"],
    });

    const app = join(stage, "app");
    mkdirSync(join(app, "lib"), { recursive: true });
    const native = join(webgpu, "node_modules/@wgpu-bun/darwin-arm64/lib");
    for (const library of [
      join(native, "libwgpu_native.dylib"),
      join(native, "libwgpu_bun_shim.dylib"),
      join(host, "target/release/libhylo_blitz_dom.dylib"),
    ])
      cpSync(library, join(app, "lib", basename(library)));
    execFileSync("bash", [join(webgpu, "build-window.sh"), join(app, "lib")], { stdio: "inherit" });

    execFileSync(
      join(webgpu, "node_modules/@oven/bun-darwin-aarch64/bin/bun"),
      [
        fileURLToPath(new URL("compile.ts", import.meta.url)),
        JSON.stringify({
          page: join(dist, "index.html"),
          entry: join(host, "." + basename(stage) + ".ts"),
          outfile: join(app, name),
          ...(options.play && { play: resolve(options.play) }),
          explain: options.explain ?? false,
        }),
      ],
      { stdio: ["ignore", "inherit", "inherit"] },
    );

    // The code and styles are in the executable. Everything else stays a file.
    for (const file of files(dist)) {
      const path = relative(dist, file);
      if (!/\.(?:js|css|map)$|^index\.html$/.test(path))
        cpSync(file, join(app, "resources", path), { recursive: true });
    }
    rmSync(out, { recursive: true, force: true });
    renameSync(app, out);
    let bytes = 0;
    for (const file of files(out)) bytes += statSync(file).size;
    const executable = join(out, name);
    return { executable, executableBytes: statSync(executable).size, bytes, dynamic };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function describe(result: BuildResult): string {
  const size = (bytes: number) => (bytes / 1e6).toFixed(1) + " MB";
  const lines = [
    `${result.executable} (${size(result.executableBytes)}, ${size(result.bytes)} with its files)`,
  ];
  for (const { file, line, text } of result.dynamic)
    lines.push(`warning: ${file}:${line} reads the window by a run-time name: ${text}`);
  return lines.join("\n");
}
