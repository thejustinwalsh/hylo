// Runs in the pinned Bun: compiles a built page and the native host into one
// executable. build.ts passes the options as JSON.
import { rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { inlinePage } from "../../host/blitz-dom/inline-page.ts";
import { textKey } from "../../host/workers/text-key.ts";
import { webScript } from "../../host/workers/web-script.ts";
import type { WindowsDetails } from "./build.ts";
import { classicScript } from "./classic-script.ts";
import type { WorkerEntry } from "./workers.ts";
import { platformOf } from "./platforms.ts";

const hostFile = (path: string) => fileURLToPath(new URL("../../host/" + path, import.meta.url));
// wgpu-bun does not export these modules by name, so the entry imports them by path.
const wgpuSource = dirname(Bun.resolveSync("wgpu-bun", hostFile("webgpu")));

const {
  page,
  entry,
  outfile,
  play,
  explain,
  aot,
  windows,
  workers,
  wasm,
  interpret,
  splash,
  title: named,
  id,
} = JSON.parse(process.argv[2]!) as {
  page: string;
  entry: string;
  outfile: string;
  play?: string;
  explain?: "trim" | "allocations";
  /** Compile ahead of time, or keep Bun's usual runtime. */
  aot: boolean;
  /** The icon and details of a Windows executable. */
  windows?: WindowsDetails;
  workers: WorkerEntry[];
  /** The game's WebAssembly files. */
  wasm: string[];
  /** Keep the interpreter, for workers whose code only exists at run time. */
  interpret: boolean;
  /** The splash page, or null for none. */
  splash: string | null;
  title: string | null;
  /** Names the folder of the player's data. */
  id: string;
};
const { html, scripts, title } = inlinePage(page);
const specifier = (path: string) => {
  // On Windows a file on another drive has no relative path.
  const from = relative(dirname(entry), path).replaceAll("\\", "/");
  if (isAbsolute(from)) return JSON.stringify(from);
  return JSON.stringify(from.startsWith(".") ? from : "./" + from);
};
// Bun starts a worker from an entry point of the executable. Each one here installs
// a browser's worker scope before the game's script, which can start other workers.
const stage = dirname(entry);
const hostWorkers = (name: string) => specifier(hostFile("workers/" + name));
const usesWorkers = workers.length > 0 || interpret;
const modules: Record<string, string> = {};
const texts: Record<string, string> = {};
for (const [index, { file, type, text }] of workers.entries()) {
  const path = join(dirname(page), file);
  const fill = text?.fill ? await Bun.file(join(dirname(page), text.fill)).text() : "";
  if (text) texts[`${text.site}:${textKey(fill)}`] = `./worker-${index}.ts`;
  else modules[file] = `./worker-${index}.ts`;
  if (type === "classic")
    await Bun.write(path + ".cjs", classicScript(await Bun.file(path).text()));
}
const generated: Record<string, string> = usesWorkers
  ? {
      "worker-table.ts": `
import { textKey } from ${hostWorkers("text-key.ts")};
const modules: Record<string, string> = ${JSON.stringify(modules)};
const texts: Record<string, string> = ${JSON.stringify(texts)};
/** The addresses of Blobs whose text the build compiled. */
const blobs = new Map<string, string>();
// The build put a call of this around the address of each such Blob.
(globalThis as any).hyloWorkerText = (href: string, site: number, gap: unknown) => {
  const file = texts[site + ":" + textKey(String(gap))];
  if (file) blobs.set(href, file);
  return href;
};
/** The entry point for a script at \`href\`, in an app whose page is at \`base\`. */
export function moduleOf(href: string, base: string): string | undefined {
  const folder = new URL(".", base).href;
  const path = href.startsWith(folder) ? decodeURI(href.slice(folder.length).replace(/[?#].*$/, "")) : "";
  const file = blobs.get(href) ?? (Object.hasOwn(modules, path) ? modules[path] : ${interpret ? '"./worker-text.ts"' : "undefined"});
  return file && new URL(file, import.meta.url).href;
}`,
      "worker-scope.ts": `
import { start } from ${hostWorkers("scope.ts")};
import { installWorkers } from ${hostWorkers("worker.ts")};
import { moduleOf } from "./worker-table.ts";
installWorkers({ href: start.href, base: start.base, module: (href) => moduleOf(href, start.base) });`,
      ...Object.fromEntries(
        workers.map(({ file, type }, index) => [
          `worker-${index}.ts`,
          `import "./worker-scope.ts";\nimport ${specifier(join(dirname(page), type === "classic" ? file + ".cjs" : file))};`,
        ]),
      ),
      ...(interpret && {
        "worker-text.ts": `import "./worker-scope.ts";\nimport ${hostWorkers("run-text.ts")};`,
      }),
    }
  : {};
const workerEntries = Object.keys(generated)
  .filter((name) => /^worker-(?:\d+|text)\.ts$/.test(name))
  .map((name) => join(stage, name));
const source = `
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openPage } from ${specifier(hostFile("blitz-dom/page.ts"))};
import { dataFolder } from ${specifier(hostFile("blitz-dom/browser-state.ts"))};
import { quit } from ${specifier(hostFile("blitz-dom/quit.ts"))};
import { builtins } from ${hostWorkers("builtins.ts")};
import ${hostWorkers("embind.ts")};
import { appFolders } from ${specifier(hostFile("webgpu/app-folders.ts"))};
import { provideWgpuInternals } from ${specifier(hostFile("webgpu/wgpu-internals.ts"))};
import { Arena } from ${specifier(join(wgpuSource, "desc/build.ts"))};
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from ${specifier(join(wgpuSource, "desc/pipeline.ts"))};
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
${play ? `import play from ${specifier(play)};` : ""}
${
  usesWorkers
    ? `import { installWorkers } from ${hostWorkers("worker.ts")};
import { moduleOf } from "./worker-table.ts";`
    : ""
}
const { resources, shaders } = appFolders;
const baseUrl = pathToFileURL(join(resources, "index.html")).href;
const seconds = process.argv.find((arg) => arg.startsWith("--hylo-seconds="));
const record = process.argv.find((arg) => arg.startsWith("--hylo-record-shaders="));
const pipelines = process.argv.find((arg) => arg.startsWith("--hylo-record-pipelines="));
const replay = process.argv.find((arg) => arg.startsWith("--hylo-replay-pipelines="));
const recording = record || pipelines;
const data = process.argv.find((arg) => arg.startsWith("--hylo-data="));
const packed =
  !recording && !process.argv.includes("--hylo-no-shaders") && existsSync(join(shaders, "pipelines.json"));
const page = openPage({
  title: ${JSON.stringify(named ?? title)},
  html: ${JSON.stringify(html)},
  baseUrl,
  drawing(name) {
    try {
      return readFileSync(join(resources, "hylo-canvas", name));
    } catch {
      return undefined;
    }
  },
  offscreen: process.argv.includes("--hylo-offscreen"),
  // A test or a recording must not read or change the player's data.
  storage: data
    ? join(data.slice(12), "local-storage.json")
    : recording || process.argv.includes("--hylo-offscreen")
      ? undefined
      : join(dataFolder(${JSON.stringify(id)}), "local-storage.json"),
  trace: process.argv.includes("--hylo-trace"),
  shaders: record
    ? { directory: record.slice(22), record: true }
    : existsSync(join(shaders, "manifest.json")) && !process.argv.includes("--hylo-no-shaders")
      ? { directory: shaders }
      : undefined,
  recordPipelines: pipelines?.slice(24),
  replay: replay && JSON.parse(readFileSync(replay.slice(24), "utf8")),
  precache: packed ? JSON.parse(readFileSync(join(shaders, "pipelines.json"), "utf8")) : undefined,
  splash: recording ? undefined : ${splash === null ? "undefined" : JSON.stringify(splash)},
  seconds: seconds ? Number(seconds.slice(15)) : Infinity,
  ${play ? "play," : ""}
});
${usesWorkers ? "installWorkers({ href: baseUrl, base: baseUrl, module: (href) => moduleOf(href, baseUrl) });" : ""}
Object.assign(globalThis.window, builtins);
await page.splash();
${scripts.map((script) => `await import(${specifier(script)});`).join("\n")}
const report = await page.run();
if (seconds || record || pipelines || ${!!play}) console.log(JSON.stringify(report));
quit(report.errors.length ? 1 : 0);
`;
// Parts of Bun that a web page has no name for. Bun cannot prove that they are
// unused, because the host loads native libraries, so remove them by name. A
// call to a removed feature throws ERR_FEATURE_REMOVED.
const unreachable = [
  "aot",
  "bundler",
  "check",
  "cli",
  "inspector",
  "install",
  "interpreter",
  "lint",
  "node-vm",
  "profiler",
  "redis",
  "run",
  "s3",
  "serve",
  "shell",
  "spawn",
  "sql",
  "sqlite",
  "test",
].filter((name) => name !== "interpreter" || (aot && !interpret));
await Bun.write(entry, source);
for (const [name, text] of Object.entries(generated)) await Bun.write(join(stage, name), text);
try {
  const result = await Bun.build({
    // Bun compiles a WebAssembly file that is an entry point, and finds the code again
    // from the bytes, wherever the game reads them. It interprets any other, slowly.
    entrypoints: [
      entry,
      ...workerEntries,
      ...(aot ? wasm.map((file) => join(dirname(page), file)) : []),
    ],
    // The workers are found beside the entry.
    root: stage,
    target: "bun",
    minify: true,
    plugins: [
      {
        // In the executable a script's own address is inside it. The game names its files
        // and workers from the address that the script has on the web.
        name: "hylo:address",
        setup(build) {
          build.onLoad({ filter: /\.(?:m?js|cjs)$/ }, async ({ path }) => {
            const name = relative(dirname(page), path)
              .replaceAll("\\", "/")
              .replace(/\.cjs$/, "");
            if (name.startsWith("..") || isAbsolute(name)) return undefined;
            const code = await Bun.file(path).text();
            // A worker's address is its own script's, and its modules are beside it.
            const own = `new URL(typeof document === "undefined" ? ${JSON.stringify(basename(name))} : ${JSON.stringify(name)}, globalThis.location.href).href`;
            return {
              loader: "js",
              contents: webScript(code).replace(/\bimport\.meta\.url\b/g, () => `(${own})`),
            };
          });
        },
      },
      {
        name: "hylo:audio",
        setup(build) {
          // The package names the binary of every platform, and each would be embedded.
          build.onLoad({ filter: /node-web-audio-api[\\/]load-native\.js$/ }, () => ({
            loader: "js",
            contents: `import native from "./${platformOf().audio}";\nexport default native;`,
          }));
          // A worklet starts a worker from a file and imports a run-time URL into it.
          build.onLoad({ filter: /node-web-audio-api[\\/]js[\\/]AudioWorklet\.js$/ }, () => ({
            loader: "js",
            contents: `
import { kCheckProcessorsCreated, kGetParameterDescriptors, kProcessorRegistered, kWorkletRelease } from "./lib/symbols.js";
export class AudioWorklet {
  port = null;
  async addModule() {
    throw new DOMException("AudioWorklet is not supported in a native build", "NotSupportedError");
  }
  async [kCheckProcessorsCreated]() {}
  async [kWorkletRelease]() {}
  [kProcessorRegistered]() { return false; }
  [kGetParameterDescriptors]() { return undefined; }
}`,
          }));
          // It also calls handlers by a run-time name, which keeps the whole runtime.
          build.onLoad(
            { filter: /node-web-audio-api[\\/]js[\\/]lib[\\/]events\.js$/ },
            async ({ path }) => {
              const code = await Bun.file(path).text();
              const dynamic =
                /if \(isFunction\(eventTarget\[`on\$\{event\.type\}`\]\)\) \{\s*eventTarget\[`on\$\{event\.type\}`\]\(event\);\s*\}/;
              if (!dynamic.test(code))
                throw new Error("node-web-audio-api changed its event dispatch");
              const names = [
                "ended",
                "statechange",
                "sinkchange",
                "update",
                "complete",
                "processorerror",
                "audioprocess",
              ];
              const cases = names
                .map((name) => `case "${name}": handler = eventTarget.on${name}; break;`)
                .join(" ");
              return {
                loader: "js",
                contents: code.replace(
                  dynamic,
                  () =>
                    `let handler; switch (event.type) { ${cases} } if (isFunction(handler)) handler.call(eventTarget, event);`,
                ),
              };
            },
          );
        },
      },
    ],
    compile: aot
      ? {
          outfile,
          ...(windows && { windows }),
          aot: true,
          trim: { remove: unreachable },
          disallowCodeGenerationFromStrings: !interpret,
          explain: explain ?? false,
        }
      : // Bun's usual runtime, trimmed, which runs the code with its interpreter and JIT.
        {
          outfile,
          ...(windows && { windows }),
          trim: { remove: unreachable },
          disallowCodeGenerationFromStrings: !interpret,
        },
  } as Bun.BuildConfig);
  for (const log of result.logs) {
    const text = String(log);
    // Bun warns about a Worker whose file it cannot tell. The table above has them all.
    if (!/TS10008[12]:/.test(text)) console.error(text);
  }
  if (!result.success) process.exitCode = 1;
} finally {
  rmSync(entry, { force: true });
  for (const name of Object.keys(generated)) rmSync(join(stage, name), { force: true });
}
