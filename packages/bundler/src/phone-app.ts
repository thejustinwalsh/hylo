// `hylo build --target ios|android`: turns a built page into an app for a phone. The app's own
// parts are prebuilt in a kit (native/hermes/kit.sh). A release for iOS compiles the game to
// machine code. Android has Hermes' JIT, and a debug build starts faster to build, so those
// two run the game as bytecode.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appId, appVersion, NO_ICON, phoneIcon } from "./app-info.ts";
import { certificateOf, checkProfile, entitlementsOf, readProfile } from "./ios-profile.ts";
import { hostFolder } from "./native-app.ts";
import { lowerForHermes, readableSyntaxError } from "./hermes-syntax.ts";
import { plist, type AppOptions, type PlistValue } from "./mac-app.ts";
import { follow, followMap, mapsBy } from "./source-maps.ts";
import { licensesOf } from "./app-licenses.ts";
import { phonePgoCheckpoint, preparePhonePgo, type PhonePgo } from "./phone-pgo.ts";
import { NO_NDK, phoneTools, type PhoneTarget, type PhoneTools } from "./phone-tools.ts";
import { phoneTypedUnit } from "./phone-typed-unit.ts";
import type { Recording } from "./recordings.ts";
import { stageWorkers, writeAddresses, writeNetwork } from "./worker-stage.ts";
import type { Workers } from "./workers.ts";

/** What phone-compile.ts gets. */
export interface PhoneScriptsOptions {
  readonly page: string;
  readonly stage: string;
  readonly kit: string;
  readonly id: string;
  readonly title: string | null;
  readonly splash: string | null;
  readonly safeArea: boolean;
  readonly workers: readonly string[];
  /** The page's and the workers' own scripts, which it prepares for the app. */
  readonly code: readonly string[];
  /** The app of `hylo dev`, which gets its page from there. */
  readonly live: boolean;
  /** worker-stage.ts wrote network.ts, for the hosts that the app may reach or its web address. */
  readonly limited: boolean;
}
/** What it says about the page. */
export interface PhoneScripts {
  /** The app's name under its icon: the build's title, or the web app manifest's short name. */
  readonly label: string | null;
  readonly orientation: "any" | "landscape" | "portrait";
  /** The color before the first picture: #rgb or #rrggbb. */
  readonly background: string;
  /** The WebAssembly modules, one file for each. */
  readonly wasm: { readonly file: string; readonly from: string }[];
  readonly warning: string | null;
}

export interface PhoneOptions {
  readonly target: PhoneTarget;
  readonly debug: boolean;
  /** Opt in to Static Hermes on Android. */
  readonly aot?: boolean;
  readonly pgo?: PhonePgo;
  readonly safeArea: boolean;
  /** Whether the app may use the network. */
  readonly network: boolean;
  /** The only ones that it may reach. */
  readonly hosts?: readonly string[];
  /** The page's address on the web. */
  readonly webAddress?: string;
  readonly name: string;
  readonly title?: string;
  readonly root: string;
  readonly app: AppOptions;
}

/** Select the compiler used for the game and its workers. */
export function phoneCompiler({
  target,
  debug,
  aot,
}: Pick<PhoneOptions, "target" | "debug" | "aot">): "hermes-static" | "hermes-bytecode" {
  return !debug && (target === "ios" || aot === true) ? "hermes-static" : "hermes-bytecode";
}

const keyAlias = (app: AppOptions) => app.android?.keyAlias ?? process.env.HYLO_KEY_ALIAS;
/** The names of the private keys in what `keytool -list` prints. */
export const keysIn = (list: string): string[] =>
  [...list.matchAll(/^(.+?), .*\bPrivateKeyEntry\b/gm)].map(([, name]) => name!);
/** Reads the password from the environment, since other processes can see a command line. */
function keyNames(keystore: string, java: string): string[] {
  const list = run(join(java, "bin/keytool"), [
    "-J-Duser.language=en",
    "-list",
    "-keystore",
    keystore,
    "-storepass:env",
    "HYLO_KEYSTORE_PASSWORD",
  ]);
  return keysIn(list);
}
/** The key to sign with. Never one of several without being told. */
export function chooseKey(names: readonly string[], wanted?: string): string {
  const all = names.join(", ") || "none";
  // A keystore keeps the names in lower case.
  const found = names.find((name) => name.toLowerCase() === wanted?.toLowerCase());
  if (wanted !== undefined && !found)
    throw new Error(`The keystore has no key ${wanted}. Its keys: ${all}`);
  if (found) return found;
  if (names.length !== 1)
    throw new Error(
      names.length
        ? `The keystore has more than one key. Set HYLO_KEY_ALIAS to one of: ${all}`
        : "The keystore has no private key",
    );
  return names[0]!;
}

/** Texts that are only in a program with the part. */
const devParts = {
  "the debugger": "Hermes profile output could not be parsed",
  "the connection to hylo dev": "HYLO_DEV",
  "the JavaScript compiler": "invalid statement encountered",
};
/** What a program has that must not be in a release. */
export const partsOfDev = (program: Buffer): string[] =>
  Object.entries(devParts).flatMap(([part, text]) => (program.includes(text) ? [part] : []));

/** What the build checks before it starts, so that a mistake costs no time. */
export function checkPhone(options: PhoneOptions): PhoneTools {
  checkPhonePgo(options);
  if (options.target === "android") checkFrameRate(options.app.android?.frameRate);
  const { target, debug, aot, app, name } = options;
  if (target === "android" && debug && aot)
    throw new Error(
      "--aot needs an Android release build. Remove --dev, or use --no-aot for bytecode.",
    );
  const { identity, profile } = (target === "ios" && app.ios) || {};
  if (identity !== undefined && profile === undefined)
    throw new Error(
      "An app for a real iPhone or iPad also needs --profile, the .mobileprovision file from your " +
        "Apple developer account. Without --sign and --profile the app is for the simulator.",
    );
  const keystore = app.android?.keystore;
  if (target === "android" && keystore !== undefined) {
    if (!existsSync(keystore))
      throw new Error(`--sign is the keystore file for Android, and there is no ${keystore}`);
    if (!process.env.HYLO_KEYSTORE_PASSWORD)
      throw new Error("Set HYLO_KEYSTORE_PASSWORD to the password of the keystore");
  }
  const id = phoneId(target, name, app.id, debug);
  if (profile !== undefined) {
    const read = readProfile(profile);
    checkProfile(read, id);
    if (identity !== undefined) certificateOf(read, identity);
  }
  const tools = phoneTools({
    target,
    debug,
    device: profile !== undefined,
    ...(aot && { aot }),
  });
  if (target === "android" && keystore !== undefined)
    chooseKey(keyNames(keystore, tools.android!.java), keyAlias(app));
  return tools;
}

/** The app's identifier. A debug build has its own, so that both can be on one phone. */
export function phoneId(
  target: PhoneTarget,
  name: string,
  wanted: string | undefined,
  debug: boolean,
): string {
  const own = appId(name, wanted);
  // Android allows no hyphen, and no part that starts with a digit.
  const id =
    target === "android" && !wanted ? own.replaceAll("-", "_").replace(/\.(?=\d)/g, ".app") : own;
  const valid =
    target === "android"
      ? /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/
      : /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
  if (!valid.test(id))
    throw new Error(
      `The app id ${id} must look like com.example.game` +
        (target === "android" ? ", with letters, digits and _ only" : ""),
    );
  return debug ? id + ".dev" : id;
}

const run = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd?: string,
) => {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    encoding: "utf8",
    env,
    ...(cwd && { cwd }),
    maxBuffer: 2 ** 28,
  });
  if (status !== 0)
    throw new Error(
      `${basename(command)} failed: ${error?.message ?? (stderr.trim() || stdout.trim()).slice(-2000)}`,
    );
  return stdout;
};

/** Follows the places in the scripts for Hermes to the page's source files. */
function sourcesOf(root: string, dist: string, scripts: string, kit: string) {
  const mapOf = mapsBy((file) => {
    if (!existsSync(file + ".map")) return;
    const map = JSON.parse(readFileSync(file + ".map", "utf8")) as { sources: string[] };
    const sources = map.sources.map((source) => {
      const near = resolve(dirname(file), source);
      // Bun names the files from the folder that it runs in.
      return existsSync(near) || !existsSync(source) ? near : resolve(source);
    });
    return { ...map, sources };
  });
  const nameOf = (file: string) => {
    for (const [folder, name] of [
      [dist, ""],
      [scripts, "hylo/"],
      [kit, "hylo/"],
      [dirname(hostFolder), "hylo/"],
      [root, ""],
    ] as const)
      if (file.startsWith(folder + "/")) return name + file.slice(folder.length + 1);
    return file.replace(/^.*\/node_modules\//, "node_modules/");
  };
  return { mapOf, nameOf };
}
type Sources = ReturnType<typeof sourcesOf>;

/** Runs one of Hermes' compilers on a script. An error names the place in the page. */
function compileScript(
  compiler: string,
  script: string,
  args: readonly string[],
  { mapOf, nameOf }: Sources,
  cwd?: string,
): void {
  try {
    run(compiler, args, undefined, cwd);
  } catch (error) {
    const placeOf = (line: number, column: number) => {
      const place = follow({ file: script, line: line - 1, column: column - 1 }, mapOf);
      return `${nameOf(place.file)}:${place.line + 1}:${place.column + 1}`;
    };
    throw new Error(
      readableSyntaxError((error as Error).message, readFileSync(script, "utf8"), placeOf),
      { cause: error },
    );
  }
}

const threads = (path: string) => join(hostFolder, "workers/hermes", path);

export interface PhoneBuild extends PhoneOptions {
  readonly tools: PhoneTools;
  /** The built page. */
  readonly dist: string;
  /** An empty folder. */
  readonly stage: string;
  /** Where the finished files go. */
  readonly out: string;
  readonly scripts: ReadonlySet<string>;
  /** Optional TypeScript source that initializes synchronously before a Static Hermes page. */
  readonly typedScript?: string;
  readonly workers: Workers;
  readonly splash: string | null;
  readonly recorded: Recording;
  /** The app of `hylo dev`, which gets its page from there. */
  readonly live?: boolean;
  /** The files that stay files in the app, as addresses from the page. */
  appFiles(compiled: ReadonlySet<string>): string[];
  /** Copies what the page reads as files. */
  copyFiles(into: string, compiled: ReadonlySet<string>): void;
}
export interface PhoneResult {
  /** The .app folder or the .apk file, in `out`. */
  readonly app: string;
  readonly id: string;
  readonly notes: string[];
  /** The number of recorded pipelines. */
  readonly pipelines: number;
}

/** Whether a script can make code from text. */
export const makesCode = (script: string): boolean =>
  /\bnew Function\s*\(|(?<![\w$.])eval\s*\(|\(\s*0\s*,\s*eval\s*\)/.test(script);

function checkPhonePgo(options: PhoneOptions): void {
  if (!options.pgo) return;
  if (options.target !== "android" || phoneCompiler(options) !== "hermes-static")
    throw new Error("PGO requires an Android release build with --aot.");
  if (options.pgo.mode === "train" && options.app.android?.keystore)
    throw new Error("PGO training uses a test key. Remove --sign or the Android keystore option.");
}

/** What Blitz reads from a page's folder by itself. It cannot read inside an APK. */
export const documentFiles = (names: readonly string[]): string[] =>
  names
    .map((name) => name.replaceAll("\\", "/"))
    .filter(
      (name) =>
        name.startsWith("hylo-fonts/") ||
        (/\.(?:png|jpe?g|webp|gif|avif|svg|bmp|ico|css|woff2?|ttf|otf)$/i.test(name) &&
          !name.startsWith("hylo-canvas/")),
    )
    .sort();
/** Lists them for host/runtime/hermes/phone/document-files.ts, which unpacks them. */
function writeDocumentFiles(files: string): void {
  const web = join(files, "web");
  const names = documentFiles(
    readdirSync(web, { recursive: true, encoding: "utf8" }).filter((name) =>
      statSync(join(web, name)).isFile(),
    ),
  );
  if (!names.length) return;
  const all = createHash("sha256");
  for (const name of names) all.update(name + "\0").update(readFileSync(join(web, name)));
  const version = all.digest("hex").slice(0, 16);
  writeFileSync(join(files, "document.json"), JSON.stringify({ version, files: names }));
}

export function buildPhone(build: PhoneBuild): PhoneResult {
  const { target, debug, tools, dist, stage, out, name, root, app, workers, splash } = build;
  const { kit } = tools;
  checkPhonePgo(build);
  const id = phoneId(target, name, app.id, debug);
  const training = build.pgo?.mode === "train";
  const packagedId = training ? id + ".pgo" : id;
  const notes: string[] = [];
  const machineCode = phoneCompiler(build) === "hermes-static";
  if (build.typedScript !== undefined && !machineCode)
    throw new Error(
      "Phone typed startup requires a Static Hermes release build (iOS or Android --aot)",
    );
  const fastPaths = machineCode && kit.fastPaths === true;
  if (machineCode && !fastPaths)
    notes.push(
      "This kit uses standard Static Hermes operations. Rebuild the pinned release kit for fast paths.",
    );

  // The scripts.
  const scripts = join(stage, "scripts");
  mkdirSync(scripts, { recursive: true });
  // `hylo dev` has one, which loads any worker of the page. See dev-worker.ts of the host.
  const names = build.live
    ? ["worker-live"]
    : workers.entries.length
      ? stageWorkers({
          workers: workers.entries,
          page: dist,
          stage: scripts,
          target: "hermes",
          bytecode: !machineCode,
          interpret: false,
          limited: !!build.hosts || !!build.webAddress,
        })
      : [];
  const compiled = new Set([
    ...build.scripts,
    ...workers.entries.flatMap(({ file }) => [file, file + ".cjs"]),
  ]);
  const web = build.webAddress && { address: build.webAddress, files: build.appFiles(compiled) };
  const limited = writeNetwork(scripts, { hosts: build.hosts, web: web || undefined }, "hermes");
  if (!build.live) writeAddresses(dist);
  for (const file of workers.dynamic)
    notes.push(
      `warning: ${file} can start a worker from text or a run-time address. A phone app has only ` +
        'the code of the build, so give it a file: new Worker(new URL("./worker.js", import.meta.url))',
    );
  const code = [...compiled].map((file) => join(dist, file)).filter((file) => existsSync(file));
  const page = JSON.parse(
    run(tools.bun, [
      fileURLToPath(new URL("phone-compile.ts", import.meta.url)),
      JSON.stringify({
        page: join(dist, "index.html"),
        stage: scripts,
        kit: kit.folder,
        id,
        title: build.title ?? null,
        splash,
        safeArea: build.safeArea,
        workers: names,
        code,
        live: !!build.live,
        limited,
      } satisfies PhoneScriptsOptions),
    ])
      .trim()
      .split("\n")
      .at(-1)!,
  ) as PhoneScripts;
  // Hermes' compilers name places in these scripts, which the author has never seen.
  for (const name of ["app", ...names]) {
    const file = join(scripts, name + ".js");
    const map = JSON.parse(readFileSync(file + ".map", "utf8")) as object;
    const lowered = lowerForHermes(readFileSync(file, "utf8"), map);
    if (!lowered) continue;
    writeFileSync(file, lowered.code);
    writeFileSync(file + ".map", JSON.stringify(lowered.map));
  }
  if (page.warning && !build.safeArea) notes.push("warning: " + page.warning);

  if (!debug && !build.live && code.some((file) => makesCode(readFileSync(file, "utf8"))))
    notes.push(
      "the page's scripts name eval or new Function. A release for a phone has no compiler for " +
        "JavaScript, so such a call throws there",
    );

  // The files beside the program.
  const files = join(stage, "files");
  mkdirSync(files);
  const licenses = licensesOf(kit.folder, dist);
  writeFileSync(join(files, "licenses.txt"), licenses);
  build.copyFiles(join(files, "web"), compiled);
  if (target === "android" && !build.live) writeDocumentFiles(files);
  const pipelines = Object.keys(build.recorded.pipelines).length;
  if (pipelines) {
    mkdirSync(join(files, "shaders"));
    writeFileSync(join(files, "shaders/pipelines.json"), JSON.stringify(build.recorded));
  }

  // The program.
  const symbols = join(out, "symbols");
  mkdirSync(symbols, { recursive: true });
  const sources = sourcesOf(resolve(root), dist, scripts, kit.folder);
  const bytecode = (script: string, file: string, worker: boolean) => {
    const source = join(scripts, script + ".js");
    const args = [
      "-w",
      ...(debug ? ["-Og", "-g"] : ["-O"]),
      "-Xes6-block-scoping",
      ...(worker ? ["-emit-async-break-check"] : []),
      "-emit-binary",
      "-output-source-map",
      "-out",
      file,
      source,
    ];
    compileScript(join(kit.folder, "bin/hermesc"), source, args, sources);
    // Not in the app: it has the names of the game's files.
    const map = JSON.parse(readFileSync(file + ".map", "utf8")) as object;
    rmSync(file + ".map");
    writeFileSync(
      join(symbols, basename(file) + ".map"),
      JSON.stringify(followMap(map, sources.mapOf, sources.nameOf)),
    );
  };
  let program: string;
  let pgo: { readonly mode: string; readonly key: string } | undefined;
  if (machineCode || page.wasm.length) {
    if (!tools.cc) throw new Error(NO_NDK);
    ({ program, pgo } = link(
      build,
      scripts,
      names,
      page.wasm,
      { machineCode, fastPaths },
      sources,
    ));
  } else program = join(kit.folder, "program", target === "ios" ? "HyloApp" : "libmain.so");
  const unwanted = debug || build.live ? [] : partsOfDev(readFileSync(program));
  if (unwanted.length) throw new Error(`This release would contain ${unwanted.join(" and ")}`);
  if (!machineCode) {
    bytecode("app", join(files, "app.hbc"), false);
    for (const worker of names) bytecode(worker, join(files, worker), true);
  }
  if (!kit.linkTimeOptimization && !debug)
    notes.push(
      "Hermes in this app was built without link-time optimization, so it is a bit slower",
    );

  const label = (page.label ?? name) + (training ? " PGO training" : debug ? " dev" : "");
  const common = { ...build, id: packagedId, label, files, program, symbols, page, notes };
  const finished = target === "ios" ? makeIosApp(common) : makeApk(common);
  // For the game's credits, or a page about it.
  writeFileSync(join(out, "licenses.txt"), licenses);
  writeFileSync(
    join(out, "hylo-build.json"),
    JSON.stringify(
      {
        target: kit.system,
        variant: kit.variant,
        id: packagedId,
        version: appVersion(root, app.version),
        hermes: kit.hermes,
        linkTimeOptimization: kit.linkTimeOptimization,
        code: machineCode ? "machine code" : "bytecode",
        fastPaths,
        ...(pgo && { pgo }),
        ...(fastPaths && kit.typedFloatArrays && { typedFloatArrays: true }),
        ...(fastPaths && kit.simd && { simd: true }),
      },
      null,
      2,
    ) + "\n",
  );
  if (training)
    notes.push(`PGO training app: ${packagedId}. See hylo-pgo.json for the profile name.`);
  else if (!app.id) notes.push(`the app id is ${id}; set your own before you share the app`);
  return {
    app: finished,
    id: packagedId,
    notes,
    pipelines,
  };
}

/** The app that `hylo dev` starts. It has no page of its own. */
export function buildDevApp(options: {
  readonly target: PhoneTarget;
  readonly tools: PhoneTools;
  readonly root: string;
  readonly cache: string;
  readonly name: string;
  readonly app: AppOptions;
  readonly hosts?: readonly string[];
}): PhoneResult {
  const { target, tools, root, cache, name, app, hosts } = options;
  const stage = join(cache, "phone-stage");
  const out = join(cache, "phone-app");
  rmSync(stage, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  // The page's head, for the icon and the web app manifest, with their files where Vite serves them.
  const dist = join(stage, "dist");
  mkdirSync(dist, { recursive: true });
  const page = readFileSync(join(root, "index.html"), "utf8");
  const html = page
    .replace(/<script\b[^>]*>[^]*?<\/script>/gi, "")
    .replace(
      /(<link\b[^>]*\bhref\s*=\s*["']?)([^"'\s>]+)/gi,
      (all, before: string, link: string) => {
        if (/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(link)) return all;
        const file = link.replace(/[?#].*/, "").replace(/^(?:\.?\/)+/, "");
        const from = [join(root, "public", file), join(root, file)].find((path) =>
          existsSync(path),
        );
        if (from) cpSync(from, join(dist, file), { recursive: true });
        return before + file;
      },
    );
  writeFileSync(join(dist, "index.html"), html);
  const result = buildPhone({
    target,
    tools,
    root,
    name,
    app,
    title: name,
    live: true,
    debug: true,
    safeArea: false,
    network: true,
    ...(hosts && { hosts }),
    dist,
    stage,
    out,
    scripts: new Set(),
    workers: { entries: [], dynamic: [] },
    splash: null,
    recorded: { version: 1, modules: {}, pipelines: {} },
    appFiles: () => [],
    copyFiles() {},
  });
  rmSync(stage, { recursive: true, force: true });
  return result;
}

/** Links the kit's parts with the game's machine code or its WebAssembly. */
function link(
  { tools, stage, target, typedScript, pgo, out }: PhoneBuild,
  scripts: string,
  workers: readonly string[],
  wasm: PhoneScripts["wasm"],
  { machineCode, fastPaths }: { machineCode: boolean; fastPaths: boolean },
  sources: Sources,
): { program: string; pgo: { mode: string; key: string } | undefined } {
  const kit = pgo ? { ...tools.kit, folder: resolve(tools.kit.folder) } : tools.kit;
  const [cc, ...system] = tools.cc!;
  const [cxx] = tools.cxx!;
  const compile = (source: string, more: readonly string[] = [], profile = false) => {
    const object = source.replace(/\.c$/, ".o");
    run(
      cc!,
      [
        ...system,
        ...(profile ? kit.compile.filter((flag) => flag !== "-w") : kit.compile),
        "-I" + join(kit.folder, "include"),
        ...more,
        "-c",
        profile ? basename(source) : source,
        "-o",
        object,
      ],
      undefined,
      profile ? scripts : undefined,
    );
    return object;
  };
  const unit = (script: string, exported: string, profile = false) => {
    const source = join(scripts, script + ".c");
    const from = join(scripts, script + ".js");
    const args = [
      "-w",
      "-O",
      "-Xes6-block-scoping",
      "-emit-c",
      "-exported-unit=" + exported,
      profile ? basename(from) : from,
      "-o",
      profile ? basename(source) : source,
    ];
    compileScript(
      join(kit.folder, "bin/shermes"),
      from,
      args,
      sources,
      profile ? scripts : undefined,
    );
    return source;
  };
  const objects: string[] = [];
  const table: string[] = [];
  let profile: ReturnType<typeof preparePhonePgo> | undefined;
  if (machineCode) {
    const fast = fastPaths ? ["-include", join(kit.folder, "include/hylo-fast.h")] : [];
    const app = unit("app", typedScript === undefined ? "app" : "page", !!pgo);
    if (pgo) profile = preparePhonePgo(pgo, { app, kit, cc: cc!, system, out, run });
    objects.push(compile(app, [...fast, ...(profile?.flags ?? [])], !!profile));
    if (profile?.train) {
      const checkpoint = join(scripts, "pgo-checkpoint.c");
      writeFileSync(checkpoint, phonePgoCheckpoint(profile.key));
      objects.push(compile(checkpoint));
    }
    if (typedScript !== undefined) {
      try {
        const [startup, entry] = phoneTypedUnit(
          scripts,
          typedScript,
          workers.length,
          kit.hermes,
          (args) => run(join(kit.folder, "bin/shermes"), args),
        );
        objects.push(compile(startup, fast), compile(entry));
      } catch (error) {
        throw new Error(
          `Phone typed startup failed with Hermes kit ${kit.hermes}: ${(error as Error).message}`,
          { cause: error },
        );
      }
    }
    workers.forEach((worker, index) => {
      const source = unit(worker, "worker" + index);
      // Lets terminate() stop a loop.
      writeFileSync(source, run("awk", ["-f", threads("polls.awk"), source]));
      objects.push(compile(source));
      table.push(`{"${worker}", sh_export_worker${index}}`);
    });
    const file = join(scripts, "worker-units.c");
    writeFileSync(
      file,
      `#include "native.h"
${workers.map((_, index) => `SHUnit *sh_export_worker${index}(void);`).join("\n")}
struct Unit { const char *name; HyloUnit unit; };
const struct Unit hylo_worker_units[] = {${[...table, "{0, 0}"].join(", ")}};
`,
    );
    objects.push(compile(file));
  }
  for (const { file } of wasm) {
    const name = run(tools.bun, [
      join(hostFolder, "runtime/hermes/wasm-build.ts"),
      join(kit.folder, "bin/wasm2c"),
      file,
      scripts,
      "3",
    ]).trim();
    // WebAssembly rounds a * b + c twice, and an endless recursion must fill the stack.
    const exact = ["-std=gnu11", "-ffp-contract=off", "-fno-optimize-sibling-calls"];
    for (const part of ["_0", "_1", "_2", "-hylo"])
      if (existsSync(join(scripts, name + part + ".c")))
        objects.push(compile(join(scripts, name + part + ".c"), [...exact, "-I" + scripts]));
  }
  const left = new Set([
    machineCode ? "main-bytecode.o" : "main-static.o",
    ...(machineCode ? ["no-workers.o"] : []),
    ...(fastPaths ? [] : ["fast.o"]),
  ]);
  const own = (folder: string) =>
    run("ls", [join(kit.folder, folder)])
      .trim()
      .split("\n")
      .filter((file) => !left.has(file))
      .map((file) => join(kit.folder, folder, file));
  const program = join(stage, target === "ios" ? "HyloApp" : "libmain.so");
  const shared: string[] = [];
  if (target === "android") {
    const exports = join(stage, "exports");
    writeFileSync(exports, "{ global: SDL_main; JNI_OnLoad; local: *; };\n");
    // Phones with 16 KB pages need the alignment.
    shared.push(
      "-shared",
      "-Wl,-soname,libmain.so",
      "-Wl,-z,max-page-size=16384",
      "-Wl,-z,defs",
      "-Wl,--version-script=" + exports,
    );
  }
  run(cxx!, [
    ...system,
    ...objects,
    ...own("objects"),
    ...own("libraries"),
    ...kit.link,
    ...shared,
    ...(profile?.train ? ["-fprofile-generate", "-Wl,--wrap=SDL_PollEvent"] : []),
    "-o",
    program,
  ]);
  return { program, pgo: pgo && profile && { mode: pgo.mode, key: profile.key } };
}

interface Packing extends PhoneBuild {
  readonly id: string;
  readonly label: string;
  readonly files: string;
  readonly program: string;
  readonly symbols: string;
  readonly page: PhoneScripts;
  readonly notes: string[];
}

const orientations = {
  any: ["Portrait", "LandscapeLeft", "LandscapeRight"],
  portrait: ["Portrait"],
  landscape: ["LandscapeLeft", "LandscapeRight"],
};

/** #rgb or #rrggbb as red, green and blue from 0 to 1. */
function channels(color: string): number[] {
  const hex = color.slice(1);
  const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
  return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255);
}

function makeIosApp(build: Packing): string {
  const { app, name, stage, out, root, dist, tools, notes, page } = build;
  const { identity, profile } = app.ios ?? {};
  const device = profile !== undefined;
  const bundle = join(out, name + ".app");
  mkdirSync(bundle, { recursive: true });
  const executable = join(bundle, name);
  copyFileSync(build.program, executable);
  if (dirname(build.program) === stage) {
    copyFileSync(build.program, join(build.symbols, name));
    run(tools.strip!, [executable]);
  }
  cpSync(build.files, bundle, { recursive: true });

  // The icon, and the color of the launch screen.
  const assets = join(stage, "Assets.xcassets");
  const set = (folder: string, contents: object) => {
    mkdirSync(join(assets, folder), { recursive: true });
    const info = { author: "hylo", version: 1 };
    writeFileSync(join(assets, folder, "Contents.json"), JSON.stringify({ ...contents, info }));
  };
  set(".", {});
  const [red, green, blue] = channels(page.background);
  set("LaunchBackground.colorset", {
    colors: [
      {
        idiom: "universal",
        color: { "color-space": "srgb", components: { red, green, blue, alpha: 1 } },
      },
    ],
  });
  set("AppIcon.appiconset", {
    images: [{ filename: "icon.png", idiom: "universal", platform: "ios", size: "1024x1024" }],
  });
  const icon = phoneIcon(dist, join(assets, "AppIcon.appiconset/icon.png"), stage, app.icon);
  if (!icon) {
    notes.push(NO_ICON);
    rmSync(join(assets, "AppIcon.appiconset"), { recursive: true });
  }
  const partial = join(stage, "assets.plist");
  run("xcrun", [
    "actool",
    assets,
    "--compile",
    bundle,
    "--platform",
    device ? "iphoneos" : "iphonesimulator",
    "--minimum-deployment-target",
    "16.0",
    "--target-device",
    "iphone",
    "--target-device",
    "ipad",
    "--output-partial-info-plist",
    partial,
    ...(icon ? ["--app-icon", "AppIcon"] : []),
  ]);
  const version = appVersion(root, app.version);
  const drawn = JSON.parse(run("plutil", ["-convert", "json", "-o", "-", partial])) as Record<
    string,
    PlistValue
  >;
  writeFileSync(
    join(bundle, "Info.plist"),
    plist({
      CFBundleDevelopmentRegion: "en",
      CFBundleDisplayName: build.label,
      CFBundleExecutable: name,
      CFBundleIdentifier: build.id,
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: build.label,
      CFBundlePackageType: "APPL",
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      CFBundleSupportedPlatforms: [device ? "iPhoneOS" : "iPhoneSimulator"],
      LSRequiresIPhoneOS: true,
      MinimumOSVersion: "16.0",
      UIDeviceFamily: [1, 2],
      UILaunchScreen: { UIColorName: "LaunchBackground" },
      UIStatusBarHidden: true,
      UISupportedInterfaceOrientations: orientations[page.orientation].map(
        (each) => "UIInterfaceOrientation" + each,
      ),
      UIApplicationSupportsIndirectInputEvents: true,
      // iOS has no permission for the network. net-apple.mm reads this.
      ...(!build.network && { HyloNetwork: false }),
      ...drawn,
      ...app.ios?.infoPlist,
    }),
  );
  if (!device) {
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle]);
    notes.push("for the iOS Simulator. An app for an iPhone or iPad needs --sign and --profile");
    return bundle;
  }
  copyFileSync(profile, join(bundle, "embedded.mobileprovision"));
  if (identity === undefined) {
    notes.push(
      "for iPhone and iPad, without a signature, so no device installs it. Give your certificate " +
        "with --sign",
    );
    return bundle;
  }
  const read = readProfile(profile);
  const entitlements = join(stage, "entitlements.plist");
  writeFileSync(entitlements, plist(entitlementsOf(read, build.id)));
  const certificate = certificateOf(read, identity);
  run("codesign", ["--force", "--sign", certificate, "--entitlements", entitlements, bundle]);
  notes.push(`for iPhone and iPad, signed by ${identity} with the profile ${read.name}`);
  return bundle;
}

const xml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Android wants a whole number that grows with each version: 1.2.3 becomes 1002003. */
export function versionCode(version: string): number {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  if (minor > 999 || patch > 999 || major > 2000)
    throw new Error(
      `The app version ${version} is too large for Android: up to 2000, and the other numbers up to 999`,
    );
  return Math.max(1, major * 1_000_000 + minor * 1000 + patch);
}

function checkFrameRate(hz: number | undefined) {
  if (hz !== undefined && (!Number.isInteger(hz) || hz < 1 || hz > 999))
    throw new Error("Android frameRate must be a whole number of Hz from 1 to 999.");
}

export function androidManifest(
  app: Pick<Packing, "id" | "label" | "debug"> & {
    readonly network: boolean;
    readonly version: string;
    readonly orientation: PhoneScripts["orientation"];
    readonly frameRate?: number;
    readonly icon: boolean;
  },
): string {
  const turn = { any: "", portrait: "sensorPortrait", landscape: "sensorLandscape" };
  const orientation = turn[app.orientation];
  checkFrameRate(app.frameRate);
  const rate =
    app.frameRate === undefined
      ? ""
      : `    <meta-data android:name="dev.hylo.frameRate" android:value="${app.frameRate}" />\n`;
  // allowNativeHeapPointerTagging: JavaScript holds a native address as a number, and one
  // with a tag in its top byte does not fit.
  // configChanges: the page goes on through these. For others, as a new theme of the system,
  // Android ends it, and stateNotNeeded starts it again.
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${app.id}"
    android:versionCode="${versionCode(app.version)}" android:versionName="${app.version}">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="36" />
  <uses-feature android:name="android.hardware.vulkan.version" android:version="0x401000" />
${app.network ? '  <uses-permission android:name="android.permission.INTERNET" />\n' : ""}  <uses-feature android:name="android.hardware.touchscreen" android:required="false" />
  <application android:label="${xml(app.label)}"${app.icon ? ' android:icon="@mipmap/icon"' : ""}
      android:appCategory="game" android:hasCode="true" android:extractNativeLibs="false"
      android:allowNativeHeapPointerTagging="false"${app.debug ? ' android:debuggable="true"' : ""}>
${rate}    <activity android:name="dev.hylo.app.HyloActivity" android:exported="true" android:launchMode="singleTask"
        android:theme="@style/App"${orientation && ` android:screenOrientation="${orientation}"`}
        android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|navigation|uiMode|density|fontScale|fontWeightAdjustment|locale|layoutDirection|colorMode|touchscreen|mcc|mnc"
        android:stateNotNeeded="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
  </application>
</manifest>
`;
}

function makeApk(build: Packing): string {
  const { app, name, stage, out, root, dist, tools, notes, page, debug } = build;
  const { tools: sdk, platform, java } = tools.android!;
  const testing = debug || build.pgo?.mode === "train";
  const env = { ...process.env, JAVA_HOME: java, PATH: join(java, "bin") + ":" + process.env.PATH };
  const folder = join(stage, "apk");
  const libraries = join(folder, "lib/arm64-v8a");
  mkdirSync(libraries, { recursive: true });
  const own = dirname(build.program) === stage;
  if (own) {
    copyFileSync(build.program, join(build.symbols, "libmain.so"));
    run(tools.strip!, ["-o", join(libraries, "libmain.so"), build.program]);
  } else copyFileSync(build.program, join(libraries, "libmain.so"));
  const kit = join(tools.kit.folder, "program");
  copyFileSync(join(kit, "libSDL3.so"), join(libraries, "libSDL3.so"));
  copyFileSync(join(kit, "classes.dex"), join(folder, "classes.dex"));

  // The icon, and the color of the window before the first picture.
  const res = join(stage, "res");
  const resource = (path: string, text: string) => {
    mkdirSync(dirname(join(res, path)), { recursive: true });
    writeFileSync(join(res, path), text);
  };
  mkdirSync(join(res, "drawable-nodpi"), { recursive: true });
  const icon = phoneIcon(dist, join(res, "drawable-nodpi/art.png"), stage, app.icon);
  if (!icon) notes.push(NO_ICON);
  else
    // The system cuts a circle or another shape out of the middle two thirds.
    resource(
      "mipmap-anydpi-v26/icon.xml",
      `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/icon" />
  <foreground><inset android:drawable="@drawable/art" android:inset="16.7%" /></foreground>
</adaptive-icon>
`,
    );
  const color = (text: string) => (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(text) ? text : "#1c1c22");
  resource(
    "values/app.xml",
    `<resources>
  <color name="background">${color(page.background)}</color>
  <color name="icon">${color(icon ?? "")}</color>
  <style name="App" parent="@android:style/Theme.NoTitleBar">
    <item name="android:windowBackground">@color/background</item>
  </style>
</resources>
`,
  );
  const version = appVersion(root, app.version);
  const manifest = join(stage, "AndroidManifest.xml");
  writeFileSync(
    manifest,
    androidManifest({
      ...build,
      debug: testing,
      ...(app.android?.frameRate !== undefined && { frameRate: app.android.frameRate }),
      network: build.network,
      version,
      orientation: page.orientation,
      icon: !!icon,
    }),
  );
  const compiled = join(stage, "res.zip");
  run(join(sdk, "aapt2"), ["compile", "--dir", res, "-o", compiled]);
  const base = join(folder, "base.apk");
  run(join(sdk, "aapt2"), [
    "link",
    "--manifest",
    manifest,
    "-I",
    platform,
    "-A",
    build.files,
    // The system maps the bytecode from the file.
    "-0",
    "hbc",
    "-o",
    base,
    compiled,
  ]);
  const zip = (...args: string[]) =>
    execFileSync("zip", ["-q", ...args], { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
  zip("base.apk", "classes.dex");
  zip("-0", "base.apk", "lib/arm64-v8a/libmain.so", "lib/arm64-v8a/libSDL3.so");
  if (build.network)
    notes.push(
      "with Android's INTERNET permission, for fetch and WebSocket. --no-network " +
        "(network: false) leaves it out",
    );
  const { keystore } = app.android ?? {};
  const alias = keyAlias(app);
  const signed = keystore !== undefined || testing;
  const apk = join(out, name + (signed ? "" : "-unsigned") + ".apk");
  run(join(sdk, "zipalign"), ["-f", "-P", "16", "4", base, apk]);
  if (!signed) {
    notes.push(
      "the app has no signature, so a phone does not install it. Give your keystore with --sign, " +
        "or use --dev for an app that you can try",
    );
    return apk;
  }
  const key = keystore ?? debugKey(root, java);
  run(
    join(sdk, "apksigner"),
    [
      "sign",
      "--ks",
      key,
      ...(keystore === undefined
        ? ["--ks-pass", "pass:android"]
        : [
            "--ks-pass",
            "env:HYLO_KEYSTORE_PASSWORD",
            ...(process.env.HYLO_KEY_PASSWORD ? ["--key-pass", "env:HYLO_KEY_PASSWORD"] : []),
            ...(alias ? ["--ks-key-alias", alias] : []),
          ]),
      "--v4-signing-enabled",
      "false",
      apk,
    ],
    env,
  );
  if (keystore === undefined) notes.push("signed with a key for tests, which no store accepts");
  return apk;
}

/** A key for debug builds of this game, made once. Android replaces an app only by one with the same key. */
function debugKey(root: string, java: string): string {
  const file = resolve(root, "node_modules/.cache/hylo/debug.keystore");
  if (existsSync(file)) return file;
  mkdirSync(dirname(file), { recursive: true });
  run(join(java, "bin/keytool"), [
    "-genkeypair",
    "-keystore",
    file,
    "-storepass",
    "android",
    "-keypass",
    "android",
    "-alias",
    "test",
    "-dname",
    "CN=Hylo test",
    "-keyalg",
    "RSA",
    "-validity",
    "10000",
  ]);
  return file;
}
