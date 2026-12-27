// Runs in the pinned Bun: compiles a built page and the native host into one
// executable. build.ts passes the options as JSON.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { inlinePage } from "../../host/blitz-dom/inline-page.ts";
import { webScript } from "../../host/workers/web-script.ts";
import type { WindowsDetails } from "./build.ts";
import { platformOf } from "./platforms.ts";

const hostFile = (path: string) => fileURLToPath(new URL("../../host/" + path, import.meta.url));
// wgpu-bun does not export these modules by name, so the entry imports them by path.
const wgpuSource = dirname(Bun.resolveSync("wgpu-bun", hostFile("webgpu")));

const {
  page,
  entry,
  outfile,
  inputs,
  play,
  explain,
  aot,
  windows,
  workers,
  wasm,
  interpret,
  audio,
  splash,
  title: named,
  id,
  debug,
  limited,
} = JSON.parse(process.argv[2]!) as {
  page: string;
  entry: string;
  outfile: string;
  /** Gets the path of each file in the app, as JSON, for its licenses. */
  inputs: string;
  play?: string;
  explain?: "trim" | "allocations";
  /** Compile ahead of time, or keep Bun's usual runtime. */
  aot: boolean;
  /** The icon and details of a Windows executable. */
  windows?: WindowsDetails;
  /** The modules of worker-stage.ts, beside the entry. */
  workers: string[];
  /** The game's WebAssembly files. */
  wasm: string[];
  /** Keep the interpreter, for workers whose code only exists at run time. */
  interpret: boolean;
  /** The platform package's own build of the audio binding, or null for the package's. */
  audio: string | null;
  /** The splash page, or null for none. */
  splash: string | null;
  title: string | null;
  /** Names the folder of the player's data. */
  id: string;
  /** Keep names, source maps and Bun's inspector. */
  debug: boolean;
  /** worker-stage.ts wrote network.ts, with the desktop file and network policies. */
  limited: boolean;
};
const { html, scripts, title } = inlinePage(page);
const specifier = (path: string) => {
  // On Windows a file on another drive has no relative path.
  const from = relative(dirname(entry), path).replaceAll("\\", "/");
  if (isAbsolute(from)) return JSON.stringify(from);
  return JSON.stringify(from.startsWith(".") ? from : "./" + from);
};
const stage = dirname(entry);
const hostWorkers = (name: string) => specifier(hostFile("workers/" + name));
const usesWorkers = workers.length > 0;
const source = `${limited ? '\nimport "./network.ts";' : ""}
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openPage } from ${specifier(hostFile("blitz-dom/page.ts"))};
import { cacheFolder, dataFolder } from ${specifier(hostFile("blitz-dom/browser-state.ts"))};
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
const icon = join(resources, "hylo-icon.png");
const baseUrl = pathToFileURL(join(resources, "index.html")).href;
const seconds = process.argv.find((arg) => arg.startsWith("--hylo-seconds="));
const record = process.argv.find((arg) => arg.startsWith("--hylo-record-shaders="));
const pipelines = process.argv.find((arg) => arg.startsWith("--hylo-record-pipelines="));
const replay = process.argv.find((arg) => arg.startsWith("--hylo-replay-pipelines="));
const recording = record || pipelines;
const data = process.argv.find((arg) => arg.startsWith("--hylo-data="));
// A player keeps the game after an error, as in a browser. A check must fail.
const stopOnError = Boolean(seconds || recording || replay || ${!!play});
const packed =
  !recording && !process.argv.includes("--hylo-no-shaders") && existsSync(join(shaders, "pipelines.json"));
// The page loaded itself again, and says where it was.
const resume = process.argv.find((arg) => arg.startsWith("--hylo-resume="));
const isTest = stopOnError || process.argv.includes("--hylo-offscreen");
const page = openPage({
  resume: resume && JSON.parse(resume.slice(14)),
  restart: isTest
    ? undefined
    : [process.execPath, ...process.argv.slice(2).filter((arg) => arg !== resume)],
  title: ${JSON.stringify(named ?? title)},
  ...(existsSync(icon) && { icon }),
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
  stopOnError,
  // A test or a recording must not read or change the player's data.
  storage: data
    ? join(data.slice(12), "local-storage.json")
    : recording || process.argv.includes("--hylo-offscreen")
      ? undefined
      : join(dataFolder(${JSON.stringify(id)}), "local-storage.json"),
  cache: data
    ? join(data.slice(12), "cache")
    : recording || process.argv.includes("--hylo-offscreen")
      ? undefined
      : join(cacheFolder(${JSON.stringify(id)}), "files"),
  trace: process.argv.includes("--hylo-trace"),
  times: process.argv.includes("--hylo-times"),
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
${usesWorkers ? "installWorkers({ href: baseUrl, base: baseUrl, compiled: true, module: (href) => moduleOf(href, baseUrl) });" : ""}
Object.assign(globalThis.window, builtins);
await page.splash();
const report = await page.run([
${scripts.map((script) => `  () => import(${specifier(script)}),`).join("\n")}
]);
if (seconds || record || pipelines || process.argv.includes("--hylo-times") || ${!!play}) console.log(JSON.stringify(report));
quit(stopOnError && report.errors.length ? 1 : 0);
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
].filter(
  (name) => (name !== "interpreter" || (aot && !interpret)) && (name !== "inspector" || !debug),
);
await Bun.write(entry, source);
try {
  const result = await Bun.build({
    // Bun compiles a WebAssembly file that is an entry point, and finds the code again
    // from the bytes, wherever the game reads them. It interprets any other, slowly.
    entrypoints: [
      entry,
      ...workers.map((name) => join(stage, name + ".ts")),
      ...(aot ? wasm.map((file) => join(dirname(page), file)) : []),
    ],
    // The workers are found beside the entry.
    root: stage,
    target: "bun",
    minify: !debug,
    metafile: true,
    ...(debug && { sourcemap: "inline" }),
    plugins: [
      {
        name: "hylo:web-script",
        setup(build) {
          build.onLoad({ filter: /\.(?:m?js|cjs)$/ }, async ({ path }) => {
            const name = relative(dirname(page), path);
            if (name.startsWith("..") || isAbsolute(name)) return undefined;
            return { loader: "js", contents: webScript(await Bun.file(path).text()) };
          });
        },
      },
      {
        name: "hylo:audio",
        setup(build) {
          // The package names the binary of every platform, and each would be embedded.
          build.onLoad({ filter: /node-web-audio-api[\\/]load-native\.js$/ }, () => ({
            loader: "js",
            contents: `import native from ${JSON.stringify(audio ?? "./" + platformOf().audio)};\nexport default native;`,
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
  else {
    if (!result.metafile) throw new Error("Bun did not say which files are in the app");
    writeFileSync(inputs, JSON.stringify(Object.keys(result.metafile.inputs)));
  }
} finally {
  rmSync(entry, { force: true });
}
