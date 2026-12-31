import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { targetPasses, type DecisionRecord, type Pass, type TargetOptimization } from "@hylo/core";
import { hylo } from "@hylo/plugin-vite";
import { networkOf, webAddressOf } from "./hosts.ts";
import { addressGaps } from "./address-gaps.ts";
import { checkOutput } from "./output.ts";
import { describeGaps, gameGaps, type Gap } from "./gaps.ts";
import { soundGaps } from "./sounds.ts";
import { transformNativeCss } from "../../host/dom-composition/native-css.mjs";
import {
  describeShaders,
  metalToolchain,
  NO_METAL_TOOLCHAIN,
  packShaders,
  type ShaderSummary,
} from "./shaders.ts";
import {
  mergeRecordings,
  parseRecording,
  readRecordings,
  RECORDINGS_FOLDER,
  type Recording,
} from "./recordings.ts";
import { saveFonts, type SavedFonts } from "./fonts.ts";
import { checkPreload, preload, type Preloaded, requestsOf } from "./preload.ts";
import { precacheScenes } from "./scene-precache.ts";
import { editMap, type Edit } from "./source-maps.ts";
import { readSplash } from "./splash.ts";
import { appIcon, appId, appVersion, NO_ICON } from "./app-info.ts";
import { makeMacApp, type AppOptions } from "./mac-app.ts";
import { desktopLicenses } from "./app-licenses.ts";
import { copyLibraries, hardwareAdapter, hostFolder, nativeFiles } from "./native-app.ts";
import { buildPhone, checkPhone, phoneCompiler } from "./phone-app.ts";
import type { PhonePgo } from "./phone-pgo.ts";
import { isPhone, type Kit, type PhoneTarget } from "./phone-tools.ts";
import { PAGE_BUILD, type ModuleTransform } from "./vite.ts";
import { resolveWindowAccess, type DynamicAccess } from "./window-access.ts";
import { stageWorkers, writeAddresses, writeNetwork } from "./worker-stage.ts";
import { phoneGaps } from "./phone-gaps.ts";
import { prepareWorkers, type Workers } from "./workers.ts";

const host = join(hostFolder, "blitz-dom");

/** Override which code the Hylo optimizer changes: none, the game's, or also eligible three.js. */
export type Optimize = "none" | "game" | "all";

export interface BuildOptions {
  /** The game's project folder, with its own Vite config and dependencies. */
  readonly root: string;
  readonly out?: string;
  readonly name?: string;
  /** The window's title. The default is the page's own. */
  readonly title?: string;
  /** Test input compiled into the executable. */
  readonly play?: string;
  readonly optimize?: Optimize;
  /**
   * Run the app once and pack the Metal shaders that it compiles. The run
   * lasts as long as `play`, or else this many seconds. 0 packs no shaders.
   */
  readonly shaderSeconds?: number;
  /**
   * Also compile the recorded shaders to .metallib files with Xcode's Metal
   * toolchain. Without the toolchain the build says so and packs the source.
   */
  readonly metallib?: boolean;
  /**
   * Compile the pipelines of three.js objects that a scene has but does not
   * show yet, so that showing them does not stall a frame. The default is true.
   */
  readonly precacheScenes?: boolean;
  /**
   * The page to show while the app makes its recorded pipelines. The default is
   * hylo-splash.html in the game's folder, or else a built-in page. false shows none.
   */
  readonly splash?: string | false;
  /**
   * The id, version and icon of the app. A macOS build makes an app bundle,
   * `<name>.app`, and false makes a plain folder with an executable instead,
   * as other systems get. On Windows the executable has the icon and version. On Linux the window has the icon.
   */
  readonly app?: false | AppOptions;
  /** Print what Bun keeps of the runtime, or where each object is allocated. */
  readonly explain?: "trim" | "allocations";
  /**
   * Compile the app ahead of time, which is the default. On Linux such an app
   * forbids its process to make memory executable, and Mesa's software Vulkan
   * driver then stops it. The Steam profile starts with Bun's usual runtime. Pass false for an app that runs on that driver.
   * Android release builds opt in to Static Hermes with true. Android otherwise uses bytecode.
   */
  readonly aot?: boolean;
  /** Collect or use an Android Static Hermes app profile. */
  readonly pgo?: PhonePgo;
  /** Build for a phone. The default is the system that the build runs on. */
  readonly target?: PhoneTarget;
  /**
   * Make a debug variant: readable code with source maps, tools for debugging, and an app id
   * that ends with ".dev". The default is a release.
   */
  readonly debug?: boolean;
  /** Keep the page clear of a phone's camera cutout, also when it has viewport-fit=cover. */
  readonly safeArea?: boolean;
  /**
   * The servers that the app may reach, such as `["cdn.example.com", "*.example.org"]`, for
   * images, fetch and WebSocket. The default is true, for every server. With false it reaches
   * none, and an Android app has no INTERNET permission.
   */
  readonly network?: boolean | readonly string[];
  /**
   * The game's address on the web, such as `https://play.example.com/`. The page sees it in
   * `location`, so requests that are relative to the page reach that server. The app still
   * answers from its own files where it has them. Without it `location` is a `file:` address.
   */
  readonly webAddress?: string;
  /**
   * Images on other servers that the build puts into the app, such as
   * `["https://cdn.example.com/art/*"]`. The game keeps its addresses. A `*` stands for any text,
   * and means the addresses that the build finds in the page's files and in what the page
   * requests in Chrome.
   */
  readonly preload?: readonly string[];
}

/** What Bun writes into a Windows executable. */
export interface WindowsDetails {
  readonly hideConsole: boolean;
  readonly icon?: string;
  readonly title: string;
  readonly description: string;
  readonly version: string;
}

export interface BuildResult {
  /** The macOS or iOS app bundle or the Android package, when the build made one. */
  readonly app?: string;
  /** What to know about the app's icon, id and signature. */
  readonly notes?: readonly string[];
  readonly executable: string;
  readonly executableBytes: number;
  /** The whole folder, with the native libraries and assets. */
  readonly bytes: number;
  readonly dynamic: readonly (DynamicAccess & { readonly file: string })[];
  /** Where the game uses what the app cannot do like a browser. */
  readonly gaps: readonly Gap[];
  /** The scripts that the page starts as workers. */
  readonly workers: Workers;
  readonly fonts: SavedFonts;
  /** What the `preload` option put into the app. */
  readonly preloaded?: Preloaded;
  /** The number of changes that each optimizer pass made. */
  readonly optimizations: Readonly<Record<string, number>>;
  /** The packed shaders, or why there are none. */
  readonly shaders: ShaderSummary | string;
  /** The number of recorded pipelines that a phone app prepares as it starts. */
  readonly prepared?: number;
}

/** Run the app off screen and pack the shaders that it compiles into its folder. */
function recordShaders(
  app: string,
  name: string,
  capture: string,
  seconds: number | undefined,
  metallib: boolean,
  recorded: { sessions: number; recording: Recording },
  /** Why the app does not run here, in which case only the committed recordings are packed. */
  skip?: string,
) {
  const notes: string[] = [];
  const replay = capture + "-replay.json";
  const session = capture + "-session.json";
  const pipelines = Object.keys(recorded.recording.pipelines).length;
  if (pipelines) writeFileSync(replay, JSON.stringify(recorded.recording));
  if (skip) notes.push(skip);
  else
    try {
      const output = execFileSync(
        join(app, name),
        [
          "--hylo-offscreen",
          "--hylo-record-shaders=" + capture,
          "--hylo-record-pipelines=" + session,
          ...(seconds === undefined ? [] : ["--hylo-seconds=" + seconds]),
          ...(pipelines ? ["--hylo-replay-pipelines=" + replay] : []),
        ],
        { stdio: ["ignore", "pipe", "pipe"], timeout: 180_000, encoding: "utf8" },
      );
      if (pipelines) {
        const { replayed } = JSON.parse(output.trim().split("\n").at(-1)!) as {
          replayed: { failures: string[] };
        };
        notes.push(
          `${pipelines - replayed.failures.length} of ${pipelines} recorded pipelines ` +
            `from ${recorded.sessions} files in ${RECORDINGS_FOLDER}`,
          ...replayed.failures.map((failure) => "could not create pipeline " + failure),
        );
      }
    } catch (error) {
      const { stderr, signal, status, code } = error as {
        code?: string;
        stderr?: string;
        signal?: string | null;
        status?: number | null;
      };
      const output = String(stderr ?? "").trim();
      const crash = output.split("\n").find((line) => /^panic: |Segmentation fault/.test(line));
      // A crash is not a missing recording: the app would crash for a player too.
      if (code !== "ETIMEDOUT" && (crash || signal || (status ?? 0) >= 128))
        throw new Error(
          `The app crashed in its recording run (${crash ?? signal ?? "exit code " + status}), so there is no build. ` +
            `Run it again with --shader-seconds 0 to build without that run.`,
        );
      notes.push("the recording run failed: " + (output.split("\n").at(-1) || String(error)));
    }
  // A run that fails late, such as a play script, has still recorded its shaders.
  // The app makes these pipelines on other threads as it starts, on any GPU.
  const seen = existsSync(session)
    ? [parseRecording(readFileSync(session, "utf8"), "the recording run")]
    : [];
  const known = mergeRecordings([...seen, recorded.recording]);
  const count = Object.keys(known.pipelines).length;
  if (count) {
    mkdirSync(join(app, "shaders"), { recursive: true });
    writeFileSync(join(app, "shaders", "pipelines.json"), JSON.stringify(known));
  }
  // Only Metal has a shader cache to pack. Other systems keep the pipelines alone.
  if (!existsSync(join(capture, "capture.json")))
    return skip
      ? (count ? `${count} recorded pipelines to prepare; ` : "") + skip
      : (notes[0] ??
          (count ? `${count} pipelines to prepare, no Metal shaders` : "the run recorded nothing"));
  const compiler = metallib ? metalToolchain() : undefined;
  const summary = packShaders(
    capture,
    join(app, "shaders"),
    compiler ? { metallib: compiler } : {},
  );
  if (metallib && !compiler) notes.push(NO_METAL_TOOLCHAIN);
  return { ...summary, notes: [...summary.notes, ...notes] };
}

/** The game's own Vite. */
export async function loadVite(root: string) {
  const entry = createRequire(join(root, "package.json")).resolve("vite/package.json");
  const { exports, module } = createRequire(entry)(entry) as {
    exports: Record<string, { import?: string | { default: string } } | string>;
    module?: string;
  };
  const main = exports["."];
  const target = typeof main === "string" ? main : main?.import;
  const file = (typeof target === "string" ? target : target?.default) ?? module;
  if (!file) throw new Error("Cannot find the entry point of Vite in " + root);
  return import(pathToFileURL(join(entry, "..", file)).href);
}

/** Vite's transform of a module's code to a function, for an engine without modules. */
export async function moduleTransform(
  root: string,
  server: { readonly ssrTransform?: ModuleTransform },
): Promise<(code: string, url: string, map: object | null) => ReturnType<ModuleTransform>> {
  const vite = (await loadVite(root)) as { moduleRunnerTransform?: ModuleTransform };
  const transform = vite.moduleRunnerTransform ?? server.ssrTransform?.bind(server);
  if (!transform) throw new Error("hylo dev for a phone needs Vite 5 or newer");
  return (code, url, map) => transform(code, map, url, code);
}

/** Bundles the game's page into `dist` for the app. */
export type PageBundler = (root: string, dist: string, options: PageOptions) => Promise<void>;
type ArrayFeatures = Pick<Kit, "typedFloatArrays" | "simd">;
export interface PageOptions {
  readonly arrayFeatures?: ArrayFeatures;
  readonly onTypedScript?: (code: string) => void;
  readonly optimize: Optimize;
  readonly passes?: readonly Pass[];
  /** Change three.js so that it prepares hidden objects. */
  readonly scenes: boolean;
  /** Keep the names in the page's code. */
  readonly debug: boolean;
  /** Write a source map beside each script. The app does not get it. */
  readonly maps: boolean;
  /** Takes the optimizer's record of its changes to one file. */
  onDecisions(file: string, decisions: readonly DecisionRecord[]): void;
  /** Takes the path of each file that the page is made from. */
  source(path: string): void;
  /** Changes one bundled script so that Bun can drop unused parts of its runtime. */
  script(name: string, code: string, edited?: (edits: readonly Edit[]) => void): string;
}

/** Bundle the page with the game's own Vite and config, without changing its files. */
const vitePage: PageBundler = async (
  folder,
  dist,
  {
    optimize,
    passes,
    scenes,
    debug,
    maps,
    onTypedScript,
    arrayFeatures,
    onDecisions,
    source,
    script,
  },
) => {
  // Vite resolves index.html through symlinks before making it relative to root.
  const root = realpathSync(folder);
  const vite = await loadVite(root);
  // Some configs read the working directory.
  const cwd = process.cwd();
  process.chdir(root);
  // The config can have the plugin that started this build.
  process.env[PAGE_BUILD] = "1";
  try {
    await vite.build({
      root,
      base: "./",
      logLevel: "warn",
      build: {
        outDir: dist,
        emptyOutDir: true,
        sourcemap: maps && "hidden",
        modulePreload: false,
        ...(debug && { minify: false }),
      },
      experimental: {
        // Assets sit beside the page, but the code moves into the executable. The
        // address of a worker is its own script's, and it names its files from there.
        renderBuiltUrl: (
          name: string,
          { hostId, hostType }: { hostId: string; hostType: string },
        ) => {
          if (hostType !== "js") return { relative: true };
          const beside = posix.relative(posix.dirname(hostId), name);
          return {
            runtime: `new URL(typeof document === "undefined" ? ${JSON.stringify(beside)} : ${JSON.stringify(name)}, globalThis.hyloFiles ?? location.href).href`,
          };
        },
      },
      plugins: [
        {
          // An inline worker starts from a Blob, which Bun cannot compile. Its file is in the app anyway.
          name: "hylo:worker-files",
          enforce: "pre",
          resolveId(
            this: { resolve(id: string, importer?: string, options?: object): Promise<unknown> },
            id: string,
            importer: string | undefined,
          ) {
            if (!/[?&](?:worker|sharedworker)\b/.test(id) || !/[?&]inline\b/.test(id))
              return undefined;
            return this.resolve(
              id.replace(/([?&])inline\b&?/, "$1").replace(/[?&]$/, ""),
              importer,
              {
                skipSelf: true,
              },
            );
          },
        },
        ...(optimize === "none"
          ? []
          : [
              hylo({
                config: { dependencies: optimize === "all" ? ["three"] : [], ...arrayFeatures },
                ...(passes && { passes, preserveUnchanged: true }),
                ...(onTypedScript && { onTypedScript }),
                onDecisions,
              }),
            ]),
        ...(scenes
          ? [
              {
                name: "hylo:precache-scenes",
                transform(code: string, id: string) {
                  const changed = precacheScenes(code, id);
                  return changed === undefined ? undefined : { code: changed, map: null };
                },
              },
            ]
          : []),
        {
          name: "hylo:window",
          enforce: "post",
          generateBundle(
            this: { getModuleIds(): Iterable<string> },
            _: unknown,
            bundle: Record<string, { type: string; code: string; source?: string | Uint8Array }>,
          ) {
            for (const id of this.getModuleIds()) source(id.replace(/[?#].*$/, ""));
            for (const [name, chunk] of Object.entries(bundle))
              if (chunk.type === "chunk") {
                const { code } = chunk;
                chunk.code = script(name, code, (edits) => {
                  const map = bundle[name + ".map"];
                  if (map?.source)
                    map.source = JSON.stringify(
                      editMap(JSON.parse(String(map.source)) as object, code, edits),
                    );
                });
              }
          },
        },
      ],
    });
  } finally {
    process.chdir(cwd);
    delete process.env[PAGE_BUILD];
  }
};

/** Make the page and the images and fonts that the app needs for it. */
export async function buildPage(
  root: string,
  dist: string,
  optimization: Optimize | TargetOptimization,
  scenes = true,
  bundle = vitePage,
  debug = false,
  /** With the gaps that only phones have. */
  phone = false,
  /** Write the source maps, which name the packages in the scripts. */
  maps = phone,
  /** The build's option. */
  wanted: readonly string[] = [],
  /** Whether the build has the game's address on the web. */
  hasAddress = false,
  onTypedScript?: (code: string) => void,
  arrayFeatures?: ArrayFeatures,
): Promise<
  Pick<BuildResult, "dynamic" | "gaps" | "optimizations" | "fonts" | "workers" | "preloaded"> & {
    /** The page's own scripts, which go into the executable. */
    readonly scripts: ReadonlySet<string>;
  }
> {
  const dynamic: (DynamicAccess & { file: string })[] = [];
  const optimizations: Record<string, number> = {};
  const sources = new Set<string>();
  const scripts = new Set<string>();
  let optimize: Optimize;
  let passes: readonly Pass[] | undefined;
  if (typeof optimization === "string") {
    optimize = optimization;
  } else {
    passes = optimization.passes;
    optimize = !passes.length ? "none" : optimization.three ? "all" : "game";
  }
  await bundle(root, dist, {
    optimize,
    ...(passes?.length && { passes }),
    ...(onTypedScript &&
      optimize !== "none" && { onTypedScript, ...(arrayFeatures && { arrayFeatures }) }),
    scenes,
    debug,
    maps,
    onDecisions(_, decisions) {
      for (const { status, optimization } of decisions)
        if (status === "applied")
          optimizations[optimization] = (optimizations[optimization] ?? 0) + 1;
    },
    source: (path) => void sources.add(resolve(path)),
    script(file, code, edited) {
      scripts.add(file);
      const result = resolveWindowAccess(code);
      for (const access of result.dynamic) dynamic.push({ file, ...access });
      if (result.edits.length) edited?.(result.edits);
      return result.code;
    },
  });
  if (!existsSync(join(dist, "index.html"))) throw new Error("The build has no index.html");
  // Draw the page's canvas textures in a browser and keep them as images.
  // Beside the page's folder, whose files go into the app.
  const requests = dist + "-requests.json";
  const list = wanted.length ? ["--requests=" + requests] : [];
  execFileSync(process.execPath, [join(host, "bake.mjs"), join(dist, "index.html"), ...list], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const fonts = await saveFonts(dist);
  const preloaded = wanted.length ? await preload(wanted, dist, requestsOf(requests)) : undefined;
  rmSync(requests, { force: true });
  return {
    dynamic,
    gaps: [
      ...gameGaps(root, sources),
      ...fonts.gaps,
      ...(phone ? phoneGaps(root, sources) : []),
      ...(hasAddress ? [] : addressGaps(root, sources)),
      ...soundGaps(dist, files(dist)),
    ],
    optimizations,
    fonts,
    ...(preloaded && { preloaded }),
    workers: prepareWorkers(dist),
    scripts,
  };
}

/** Rename a folder. On Windows a scanner can hold a new executable for a moment. */
function moveFolder(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 20 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES"))
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

function* files(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

/** The files that stay files in the app, as addresses from the page. */
function appFiles(dist: string, inApp: ReadonlySet<string>): string[] {
  return [...files(dist)]
    .map((file) => relative(dist, file).replaceAll("\\", "/"))
    .filter(
      (path) =>
        // A script that is in no module of the page can be a library that the game fetches.
        !(/\.(?:m?js|cjs)$/.test(path) && inApp.has(path)) && !/\.map$|^index\.html$/.test(path),
    );
}

/** The code and the page's own styles are in the executable. The rest stay
 *  files, with the styles that the game links to when it loads a module. */
function copyFiles(dist: string, into: string, inApp: ReadonlySet<string>): void {
  for (const path of appFiles(dist, inApp)) {
    const [file, target] = [join(dist, path), join(into, path)];
    if (path.endsWith(".css")) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, transformNativeCss(readFileSync(file, "utf8")).css);
    } else cpSync(file, target, { recursive: true });
  }
}

/** Why this system cannot build an app, or undefined when it can. */
export function unsupported(): string | undefined {
  try {
    nativeFiles();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Resolve the paths of a plugin's options from the game's folder. */
export function fromRoot(root: string, options: Omit<BuildOptions, "root">): BuildOptions {
  const path = (file: string) => resolve(root, file);
  return {
    ...options,
    root,
    ...(options.out && { out: path(options.out) }),
    ...(options.play && { play: path(options.play) }),
    ...(options.splash && { splash: path(options.splash) }),
    ...(options.pgo?.mode === "use" && { pgo: { ...options.pgo, file: path(options.pgo.file) } }),
    ...(typeof options.app === "object" && {
      app: {
        ...options.app,
        ...(options.app.icon && { icon: path(options.app.icon) }),
        ...(options.app.ios?.profile && {
          ios: { ...options.app.ios, profile: path(options.app.ios.profile) },
        }),
        ...(options.app.android?.keystore && {
          android: { ...options.app.android, keystore: path(options.app.android.keystore) },
        }),
      },
    }),
  };
}

/** The build for a phone: the same page, in an app that phone-app.ts makes. */
async function buildForPhone(
  options: BuildOptions & { readonly target: PhoneTarget },
  bundle?: PageBundler,
): Promise<BuildResult> {
  const root = resolve(options.root);
  const name = options.name ?? basename(root);
  if (!/^[\w.-]+$/.test(name)) throw new Error("The name can use letters, digits, ., _ and -");
  const out = resolve(
    options.out ?? join(root, options.pgo?.mode === "train" ? "dist-pgo" : "dist-native"),
  );
  const phone = {
    target: options.target,
    debug: !!options.debug,
    ...(options.target === "android" && options.aot && { aot: true }),
    ...(options.pgo && { pgo: options.pgo }),
    safeArea: !!options.safeArea,
    ...networkOf(options.network),
    ...(options.webAddress !== undefined && {
      webAddress: webAddressOf(options.webAddress, true),
    }),
    name,
    root,
    app: options.app || {},
    ...(options.title !== undefined && { title: options.title }),
  };
  checkPreload(options.preload ?? []);
  const tools = checkPhone(phone);
  checkOutput(out);
  const { recording } = readRecordings(join(root, RECORDINGS_FOLDER));
  const splash = options.splash === false ? null : readSplash(root, options.splash);
  mkdirSync(join(out, ".."), { recursive: true });
  const stage = realpathSync(mkdtempSync(out + ".tmp-"));
  try {
    const dist = join(stage, "dist");
    const compiler = phoneCompiler(phone);
    const typed = new Set<string>();
    const { scripts, ...page } = await buildPage(
      root,
      dist,
      options.optimize ?? targetPasses[compiler],
      options.precacheScenes ?? true,
      bundle,
      !!options.debug,
      true,
      true,
      options.preload,
      options.webAddress !== undefined,
      compiler === "hermes-static" ? (code) => typed.add(code) : undefined,
      compiler === "hermes-static" && tools.kit.fastPaths
        ? {
            ...(tools.kit.typedFloatArrays && { typedFloatArrays: true }),
            ...(tools.kit.simd && { simd: true }),
          }
        : undefined,
    );
    const made = join(stage, "app");
    const result = buildPhone({
      ...phone,
      tools,
      dist,
      stage,
      out: made,
      scripts,
      ...(typed.size && { typedScript: [...typed].sort().join("\n") }),
      splash,
      workers: page.workers,
      recorded: recording,
      appFiles: (compiled) => appFiles(dist, compiled),
      copyFiles: (into, compiled) => copyFiles(dist, into, compiled),
    });
    rmSync(out, { recursive: true, force: true });
    moveFolder(made, out);
    const app = join(out, relative(made, result.app));
    let bytes = 0;
    const isApp = statSync(app).isDirectory();
    for (const file of isApp ? files(app) : [app]) bytes += statSync(file).size;
    return {
      ...page,
      // The notes say what a phone app does with these.
      workers: { ...page.workers, dynamic: [] },
      app,
      executable: app,
      executableBytes: statSync(isApp ? join(app, name) : app).size,
      bytes,
      notes: result.notes,
      shaders: `no recordings in ${RECORDINGS_FOLDER}/, which \`hylo record\` makes`,
      prepared: result.pipelines,
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function build(options: BuildOptions, bundle?: PageBundler): Promise<BuildResult> {
  if (options.pgo && options.target !== "android")
    throw new Error("PGO requires an Android release build with --aot.");
  if (isPhone(options.target)) return buildForPhone({ ...options, target: options.target }, bundle);
  // Fails here, with the reason, on a system that has no native files.
  const native = nativeFiles();
  const { platform } = native;
  checkPreload(options.preload ?? []);
  const debug = !!options.debug;
  const { hosts } = networkOf(options.network);
  const address = options.webAddress === undefined ? undefined : webAddressOf(options.webAddress);
  // Start with the JIT on Steam, where the native GPU AOT path still needs a hardware run.
  const aot = options.aot ?? (!debug && platform.target !== "steam");
  if (options.explain && !aot)
    throw new Error("--explain needs an app that is compiled ahead of time. Add --aot.");
  const root = resolve(options.root);
  const name = options.name ?? basename(root);
  if (!/^[\w.-]+$/.test(name)) throw new Error("The name can use letters, digits, ., _ and -");
  const out = resolve(options.out ?? join(root, "dist-native"));
  checkOutput(out, platform);
  // Read these first, so that a damaged file fails before the long steps.
  const recorded = readRecordings(join(root, RECORDINGS_FOLDER));
  const splash = options.splash === false ? null : readSplash(root, options.splash);
  mkdirSync(join(out, ".."), { recursive: true });
  // Build beside the output so that a failed build leaves the last one in place.
  const stage = realpathSync(mkdtempSync(out + ".tmp-"));
  try {
    const dist = join(stage, "dist");
    const { scripts, ...page } = await buildPage(
      root,
      dist,
      options.optimize ?? (aot ? targetPasses["bun-aot"] : "none"),
      options.precacheScenes ?? true,
      bundle,
      !!options.debug,
      false,
      true,
      options.preload,
      options.webAddress !== undefined,
    );

    const app = join(stage, "app");
    copyLibraries(native, join(app, "lib"));
    const file = name + platform.executableSuffix;
    const notes: string[] = [];
    let windows: WindowsDetails | undefined;
    if (platform.os === "win32") {
      const { icon: wanted, version } = options.app || {};
      const icon = join(stage, "icon.ico");
      const drawn = appIcon(dist, icon, stage, wanted);
      if (!drawn) notes.push(NO_ICON);
      windows = {
        // A console window would open beside the game.
        hideConsole: true,
        ...(drawn && { icon }),
        title: options.title ?? name,
        description: options.title ?? name,
        version: appVersion(root, version),
      };
    }

    if (platform.os === "linux") {
      const icon = join(dist, "hylo-icon.png");
      if (!appIcon(dist, icon, stage, options.app ? options.app.icon : undefined))
        notes.push(NO_ICON);
    }

    const { entries, dynamic } = page.workers;
    const interpret = dynamic.length > 0;
    const workers =
      entries.length || interpret
        ? stageWorkers({
            workers: entries,
            page: dist,
            stage,
            target: "bun",
            interpret,
            limited: true, // Desktop workers always install the packaged-file boundary.
          })
        : [];
    const inApp = new Set([...scripts, ...entries.flatMap(({ file }) => [file, file + ".cjs"])]);
    const web = address === undefined ? undefined : { address, files: appFiles(dist, inApp) };
    const limited = writeNetwork(stage, { hosts, web }, "bun");
    writeAddresses(dist);
    execFileSync(
      native.bun,
      [
        fileURLToPath(new URL("compile.ts", import.meta.url)),
        JSON.stringify({
          page: join(dist, "index.html"),
          entry: join(stage, "entry.ts"),
          outfile: join(app, file),
          inputs: join(stage, "inputs.json"),
          workers,
          wasm: [...files(dist)]
            .filter((path) => path.endsWith(".wasm"))
            .map((path) => relative(dist, path)),
          interpret,
          splash,
          title: options.title ?? null,
          id: appId(name, options.app ? options.app.id : undefined) + (debug ? ".dev" : ""),
          debug,
          limited,
          ...(options.play && { play: resolve(options.play) }),
          aot,
          ...(windows && { windows }),
          audio: native.audio ?? null,
          ...(options.explain && { explain: options.explain }),
        }),
      ],
      { stdio: ["ignore", "inherit", "inherit"] },
    );

    copyFiles(dist, join(app, "resources"), inApp);
    if (platform.target === "steam") {
      writeFileSync(
        join(app, "hylo-steam.json"),
        JSON.stringify({ target: "steam", runtime: "steamrt4", entry: file }, null, 2) + "\n",
      );
    }
    const inputs = JSON.parse(readFileSync(join(stage, "inputs.json"), "utf8")) as string[];
    const licenses = desktopLicenses(native, inputs, dist);
    writeFileSync(join(app, "licenses.txt"), licenses.text);
    for (const missing of licenses.missing)
      notes.push(
        `warning: licenses.txt is not complete, because ${missing} is missing. In a checkout, ` +
          `packages/bundler/native/build.sh and licenses.mjs make it`,
      );
    const seconds = options.shaderSeconds ?? 4;
    // An app that is compiled ahead of time stops on Linux's software Vulkan
    // driver, so the recording run needs a GPU there.
    let skip: string | undefined;
    if (seconds > 0 && platform.target === "steam") {
      skip =
        "no recording run in the Steam SDK container. Run hylo record on a machine with a GPU.";
    } else if (seconds > 0 && aot && platform.os === "linux") {
      const adapter = hardwareAdapter(join(stage, "probe-lib"));
      rmSync(join(stage, "probe-lib"), { recursive: true, force: true });
      if (!adapter.hardware)
        skip =
          `no recording run, because this machine has no GPU` +
          (adapter.name ? ` (only ${adapter.name})` : "") +
          `. The app's shaders come from the recordings in ${RECORDINGS_FOLDER}/, ` +
          `which \`hylo record\` makes on a machine with a GPU`;
    }
    const shaders =
      seconds > 0
        ? recordShaders(
            app,
            file,
            join(stage, "shaders"),
            options.play ? undefined : seconds,
            !!options.metallib,
            recorded,
            skip,
          )
        : "not recorded";
    let built = app;
    let macApp: string | undefined;
    let executable = join(out, file);
    if (options.app !== false && platform.os === "darwin") {
      built = join(stage, "bundle");
      notes.push(
        ...makeMacApp(
          built,
          { folder: app, name, title: options.title ?? name, root, dist, work: stage },
          debug
            ? { ...options.app, id: appId(name, options.app?.id) + ".dev" }
            : (options.app ?? {}),
        ),
      );
      macApp = join(out, name + ".app");
      executable = join(macApp, "Contents/MacOS", file);
    }
    rmSync(out, { recursive: true, force: true });
    moveFolder(built, out);
    let bytes = 0;
    for (const file of files(out)) bytes += statSync(file).size;
    return {
      ...(macApp && { app: macApp }),
      notes,
      executable,
      executableBytes: statSync(executable).size,
      bytes,
      shaders,
      ...page,
      // Without ahead-of-time code, every app has the interpreter.
      ...(!aot && { workers: { ...page.workers, dynamic: [] } }),
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function describe(result: BuildResult): string {
  const size = (bytes: number) => (bytes / 1e6).toFixed(1) + " MB";
  const lines = [
    `${result.app ?? result.executable} (${size(result.executableBytes)}, ${size(result.bytes)} with its files)`,
    ...(result.notes ?? []).map((note) => "app: " + note),
  ];
  const changes = Object.entries(result.optimizations);
  if (changes.length)
    lines.push("optimizer: " + changes.map(([name, count]) => `${name} ${count}`).join(", "));
  const { entries, dynamic } = result.workers;
  if (entries.length) lines.push("workers: " + entries.map(({ file }) => file).join(", "));
  if (dynamic.length)
    lines.push(
      `workers: ${dynamic.join(", ")} can start one from text or a run-time address. ` +
        `The app has Bun's interpreter for it, about 9 MB, and that code is slower`,
    );
  lines.push(
    result.prepared
      ? `shaders: the app prepares ${result.prepared} recorded pipelines as it starts`
      : typeof result.shaders === "string"
        ? `shaders: none, so the app compiles them as it runs (${result.shaders})`
        : describeShaders(result.shaders),
  );
  if (result.fonts.count) lines.push(`web fonts: ${result.fonts.count}`);
  lines.push(...result.fonts.warnings.map((text) => "warning: " + text));
  const { preloaded } = result;
  if (preloaded?.count)
    lines.push(`preloaded images: ${preloaded.count}, ${(preloaded.bytes / 1e6).toFixed(1)} MB`);
  lines.push(...(preloaded?.warnings ?? []).map((text) => "warning: " + text));
  for (const { file, line, text } of result.dynamic)
    lines.push(`warning: ${file}:${line} reads the window by a run-time name: ${text}`);
  lines.push(...describeGaps(result.gaps));
  return lines.join("\n");
}
