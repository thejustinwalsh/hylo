#!/usr/bin/env node
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build, describe, unsupported } from "./build.ts";
import {
  buildInContainer,
  containerTargets,
  forwarded,
  type ContainerTarget,
} from "./container.ts";
import { serve } from "./dev.ts";
import { check } from "./gaps.ts";
import { readPlist } from "./mac-app.ts";
import { installBrowser } from "./native-app.ts";
import { record } from "./record.ts";
import { previewSplash, readSplash } from "./splash.ts";

const usage = `Usage: hylo dev [folder]
       hylo build [folder] [--out folder] [--name name] [--title title] [--optimize none|game|all] [--explain trim|allocations] [--shader-seconds N] [--metallib] [--splash file|none] [--no-scene-precache] [--aot | --no-aot]
                  [--no-app] [--app-id id] [--app-version version] [--icon file]
                  [--category type] [--info-plist file] [--entitlements file] [--sign identity]
                  [--target linux-x64|linux-arm64]
       hylo record [folder] [--scripts] [--play script]... [--seconds N] [--check | --replace]
       hylo splash [folder] [--splash file] [--shot out.png]
       hylo check [folder]
       hylo browser [--with-deps]

hylo dev starts the game's Vite dev server and opens the game in a native window, with hot updates.

hylo build makes a native app folder from a Vite game, for the system that it runs on:
macOS on arm64, Linux on x64 or arm64, or Windows on x64. The game's files don't change.
--optimize runs the Hylo optimizer on the game's code, or also on three.js.
--shader-seconds is how long the build runs the app to record its shaders. The default is 4, and 0 records none.
--metallib also compiles the recorded shaders with Xcode's Metal toolchain. This path is not verified yet.
On macOS the result is an app bundle with an icon and a signature. --no-app makes a plain folder with an executable.
--app-id is the app's identifier, such as com.example.game. --app-version defaults to the one in package.json.
--icon is a square image, or an .icns file on macOS or an .ico file on Windows. The default is the page's favicon.
--category is the App Store category, such as public.app-category.puzzle-games.
--info-plist and --entitlements are property list files. Their entries are added to the ones that the build writes.
--sign is the certificate to sign with. The default signs for use on this Mac only.
hylo build doesn't read the options of the plugin in vite.config. Give them here, or use vite build.
--title is the window's title. The default is the page's own.
--splash is the page to show while the app prepares its shaders. The default is hylo-splash.html in the game's folder, or a plain one.
--no-scene-precache compiles hidden three.js objects only when they are first shown.
The app is compiled ahead of time. --no-aot keeps Bun's interpreter and JIT, about 13 MB more.
On Linux use --no-aot for a copy that runs on Mesa's software Vulkan driver, as on a CI runner: an app that is compiled ahead of time stops there.
On a Linux machine without a GPU the build does not run the app, and packs the recordings in hylo-shaders/ only.
--target builds a Linux app from any system, in a Docker container of that CPU. It needs the docker command, and
works with a remote Docker through DOCKER_HOST. Run it in the game's folder and give paths from there.
The container has no GPU, so the app is not run: the shaders come from the recordings in hylo-shaders/.
--explain prints which parts of the runtime are kept, or where objects are allocated.

hylo record opens the game to play, and keeps the shaders and pipelines it uses in hylo-shaders/.
Later builds compile everything in that folder. Record as many sessions as you like.
--scripts runs every script in hylo-shaders/ off screen instead of opening a window.
--play runs one script off screen instead of opening a window. Repeat it for more scripts.
--seconds stops the session after that long.
--check writes nothing and fails if the sessions use a pipeline that is not recorded yet.
--replace drops the earlier recordings, for example after a three.js update.

hylo splash shows the splash page with made-up progress. --shot writes one frame to a PNG instead.

hylo check lists where the game uses CSS, HTML or browser APIs that the app cannot reproduce, and what to use instead.
It reads every source file in the folder and fails if it finds any. hylo build gives the same warnings for the files in the game.

hylo browser downloads a Chromium for builds on a system without Google Chrome.
--with-deps also installs the system packages that it needs.`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      play: { type: "string", multiple: true },
      seconds: { type: "string" },
      check: { type: "boolean" },
      scripts: { type: "boolean" },
      replace: { type: "boolean" },
      optimize: { type: "string" },
      explain: { type: "string" },
      "shader-seconds": { type: "string" },
      metallib: { type: "boolean" },
      splash: { type: "string" },
      title: { type: "string" },
      "no-app": { type: "boolean" },
      "app-id": { type: "string" },
      "app-version": { type: "string" },
      icon: { type: "string" },
      category: { type: "string" },
      "info-plist": { type: "string" },
      entitlements: { type: "string" },
      sign: { type: "string" },
      shot: { type: "string" },
      "no-scene-precache": { type: "boolean" },
      "with-deps": { type: "boolean" },
      aot: { type: "boolean" },
      "no-aot": { type: "boolean" },
      target: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, root = ".", ...extra] = positionals;
  if (values.help) console.log(usage);
  else if (extra.length) throw new Error(usage);
  else if (command === "dev" && Object.keys(values).length === 0) {
    const reason = unsupported();
    if (reason) throw new Error(reason);
    await serve(root);
  } else if (command === "check" && Object.keys(values).length === 0) {
    const warnings = check(root);
    console.log(
      warnings.length ? warnings.join("\n") : "The app can do everything that the game uses.",
    );
    if (warnings.length) process.exitCode = 1;
  } else if (command === "browser") {
    if (!installBrowser(!!values["with-deps"])) process.exitCode = 1;
  } else if (command === "record") {
    const { play = [], seconds, check: verify = false } = values;
    if (verify && values.replace) throw new Error(usage);
    if (seconds !== undefined && !(Number(seconds) > 0)) throw new Error(usage);
    const result = await record({
      root,
      play,
      check: verify,
      scripts: !!values.scripts,
      replace: !!values.replace,
      ...(seconds !== undefined && { seconds: Number(seconds) }),
    });
    if (!result.ok) process.exitCode = 1;
  } else if (command === "splash") {
    previewSplash(readSplash(resolve(root), values.splash), basename(resolve(root)), values.shot);
  } else if (command === "build") {
    const { out, name, play, optimize = "none", explain, "shader-seconds": seconds } = values;
    if (
      (play?.length ?? 0) > 1 ||
      values.seconds !== undefined ||
      values.check ||
      values.scripts ||
      values.replace
    )
      throw new Error(usage);
    if (seconds !== undefined && !(Number(seconds) >= 0)) throw new Error(usage);
    if (values.target !== undefined) {
      if (!(values.target in containerTargets))
        throw new Error("--target is linux-x64 or linux-arm64. Other systems build on themselves.");
      buildInContainer({
        root,
        target: values.target as ContainerTarget,
        out: out ?? "dist-native",
        arguments: forwarded(process.argv.slice(2)),
      });
      console.log(`${resolve(out ?? "dist-native")} has the app for ${values.target}`);
      process.exit(0);
    }
    // Other systems make no bundle and have no plutil.
    const read = (file: string | undefined) =>
      file !== undefined && process.platform === "darwin" ? readPlist(file) : undefined;
    const infoPlist = read(values["info-plist"]);
    const entitlements = read(values.entitlements);
    const macos = {
      ...(values.category !== undefined && { category: values.category }),
      ...(infoPlist && { infoPlist }),
      ...(entitlements && { entitlements }),
      ...(values.sign !== undefined && { identity: values.sign }),
    };
    const app = {
      ...(values["app-id"] !== undefined && { id: values["app-id"] }),
      ...(values["app-version"] !== undefined && { version: values["app-version"] }),
      ...(values.icon !== undefined && { icon: values.icon }),
      ...(Object.keys(macos).length && { macos }),
    };
    if (optimize !== "none" && optimize !== "game" && optimize !== "all") throw new Error(usage);
    if (explain !== undefined && explain !== "trim" && explain !== "allocations")
      throw new Error(usage);
    console.log(
      describe(
        await build({
          root,
          optimize,
          ...(out !== undefined && { out }),
          ...(name !== undefined && { name }),
          ...(play && { play: play[0]! }),
          ...(explain && { explain }),
          ...(seconds !== undefined && { shaderSeconds: Number(seconds) }),
          ...(values.title !== undefined && { title: values.title }),
          ...(values.metallib && { metallib: true }),
          ...(values["no-app"] ? { app: false as const } : Object.keys(app).length && { app }),
          ...(values.splash !== undefined && {
            splash: values.splash === "none" ? false : values.splash,
          }),
          ...(values["no-scene-precache"] && { precacheScenes: false }),
          ...((values.aot || values["no-aot"]) && { aot: !values["no-aot"] }),
        }),
      ),
    );
  } else throw new Error(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
