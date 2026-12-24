// Runs in the pinned Bun: compiles a built page and the native host into one
// executable. build.ts passes the options as JSON.
import { rmSync } from "node:fs";
import { relative, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inlinePage } from "../../host/blitz-dom/inline-page.ts";
import type { WindowsDetails } from "./build.ts";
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
const source = `
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openPage } from ${specifier(hostFile("blitz-dom/page.ts"))};
import { dataFolder } from ${specifier(hostFile("blitz-dom/browser-state.ts"))};
import { quit } from ${specifier(hostFile("blitz-dom/quit.ts"))};
import { appFolders } from ${specifier(hostFile("webgpu/app-folders.ts"))};
import { provideWgpuInternals } from ${specifier(hostFile("webgpu/wgpu-internals.ts"))};
import { Arena } from ${specifier(join(wgpuSource, "desc/build.ts"))};
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from ${specifier(join(wgpuSource, "desc/pipeline.ts"))};
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
${play ? `import play from ${specifier(play)};` : ""}
const { resources, shaders } = appFolders;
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
  baseUrl: pathToFileURL(join(resources, "index.html")).href,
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
];
await Bun.write(entry, source);
try {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    minify: true,
    plugins: [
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
          disallowCodeGenerationFromStrings: true,
          explain: explain ?? false,
        }
      : // Bun's usual runtime, trimmed, which runs the code with its interpreter and JIT.
        {
          outfile,
          ...(windows && { windows }),
          trim: { remove: unreachable.filter((name) => name !== "interpreter") },
          disallowCodeGenerationFromStrings: true,
        },
  } as Bun.BuildConfig);
  for (const log of result.logs) console.error(String(log));
  if (!result.success) process.exitCode = 1;
} finally {
  rmSync(entry, { force: true });
}
