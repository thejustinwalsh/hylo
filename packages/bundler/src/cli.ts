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
import { isPhone, phoneTools } from "./phone-tools.ts";

const artworkTargets = ["steam", "wavedash", "ios", "android"];
const artworkUsage = `hylo artwork [folder] [--target ${artworkTargets.join("|")}] [--out folder] [--template path]`;
const usage = `Usage: hylo dev [folder] [--target ios|android] [--device name]
       hylo build [folder] [--out folder] [--name name] [--title title] [--optimize none|game|all] [--explain trim|allocations] [--shader-seconds N] [--metallib] [--splash file|none] [--no-scene-precache] [--aot | --no-aot]
                  [--no-app] [--app-id id] [--app-version version] [--icon file]
                  [--category type] [--info-plist file] [--entitlements file] [--sign identity] [--profile file]
                  [--target ios|android|linux-x64|linux-arm64|steam] [--dev] [--safe-area] [--network <hosts>] [--no-network] [--web-address <address>] [--preload <address>]...
                  [--container-input <file>]...
       hylo deploy <app-folder> --target steam-deck --device <ssh-host> --name <id> [--entry file] [--dry-run]
       ${artworkUsage}
       hylo record [folder] [--scripts] [--play script]... [--seconds N] [--check | --replace]
       hylo splash [folder] [--splash file] [--shot out.png]
       hylo check [folder]
       hylo browser [--with-deps]

hylo dev starts the game's Vite dev server and opens the game in a native window, with hot updates.
--target ios opens the game in the iOS Simulator. Needs Xcode.
--target android opens the game on an emulator, or on a phone with USB debugging. Needs the Android SDK and Java.
--device chooses the simulator by its name, or the Android device by the serial that adb devices shows.
Without it hylo takes the device that runs, or starts one.
On a phone or a simulator, Chrome's DevTools can debug the game: open chrome://inspect in Chrome.

hylo build makes a native app folder from a Vite game, for the system that it runs on:
macOS on arm64, Linux on x64 or arm64, or Windows on x64. The game's files don't change.
--optimize game runs Hylo's JavaScript passes on the game. all also includes eligible three.js modules.
--optimize none disables source passes. Static Hermes defaults to numeric loops and eligible @hyloTyped or .hermes.ts functions.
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
Container builds omit local env files, .npmrc, and common credential files and directories. Use --container-input
with a specific project-relative env file or .npmrc only when you want that file sent to the configured Docker daemon.
--target steam builds for Steam Linux Runtime 4.0 on x64. It uses Valve's SDK and its own native kit.
The Steam build keeps Bun's JIT by default. Load recorded shaders from hylo-shaders/ and use the Deck to test rendering.
--target ios makes <name>.app for the iOS Simulator. Needs Xcode.
With --profile and --sign it makes the app for a real iPhone or iPad. --profile is the .mobileprovision file from your
Apple developer account, and --sign the full name of a certificate that it allows. Without --sign the app has no
signature, and no device installs it.
--target android makes <name>.apk for phones with arm64 and Android 8 or newer. Needs the Android SDK and Java, and
Android NDK 28 or newer for WebAssembly or --aot. Android uses Hermes bytecode with a JIT by default.
Use --aot for an experimental Static Hermes release build, or --no-aot to explicitly select bytecode.
On Android 11 and later --android-frame-rate <Hz> requests a display rate for the game surface. Android
chooses the actual rate. Omit the option to leave the default unchanged.
With Android --aot, --pgo-train creates a local training APK and --pgo-use <raw-profile> applies a matching capture.
Both take the shaders from the recordings in hylo-shaders/. Both need a Mac with Apple silicon.
For a phone, --app-id, --app-version, --icon, --title, --name, --out, --optimize, --splash and --no-scene-precache work as
described here, and --info-plist adds to the iOS app's Info.plist. The page's web app manifest gives the orientation, and
"display" says whether the system's bars show.
On Android --sign signs the app with the key in your keystore file. Needs its password in HYLO_KEYSTORE_PASSWORD, the
key's in HYLO_KEY_PASSWORD when it is another one, and the key's name in HYLO_KEY_ALIAS when the file has several.
Without --sign a release has no signature, and a phone does not install it. The build never looks for a key by itself.
A release for a phone has no compiler for JavaScript, so eval and new Function throw there.
--safe-area keeps the page clear of the camera cutout, also when it has viewport-fit=cover.
A phone app gets files and data from https addresses with fetch and WebSocket, so an Android app has the INTERNET permission.

An app can reach every server. --network lets it reach only the ones you name, for images, fetch and WebSocket:
--network "cdn.example.com,*.example.org". A name with *. means the names below it, and one can have a port. The build
itself still downloads web fonts from other servers and puts them into the app. --no-network lets it reach none, and
an Android app then has no INTERNET permission.
--web-address is the game's address on the web, as in --web-address https://play.example.com/. The page sees it in
location, so a request that is relative to the page, such as a WebSocket to /play, reaches that server. The app still
answers from its own files where it has them. Requests name that address as their Origin, as in a browser.
Without it location is a file: address, and such a request fails.
An app downloads the page's images from other servers as it runs, and keeps them on the disk. --preload puts one into
the app instead, under the same address: --preload https://cdn.example.com/logo.png. Repeat it for more. A * stands
for any text, as in "https://cdn.example.com/art/*", and means the addresses that the build finds in the page's files
and in what the page requests in Chrome.
--dev makes a debug variant: readable code with source maps, and an app id that ends with .dev, so that it can be
installed beside the release. On Android it is signed with a key for tests. A Linux build with --target stops with an
error, because its container makes releases only.
--explain prints which parts of the runtime are kept, or where objects are allocated.

hylo deploy copies a built app to a Steam Deck over SSH and rsync. Use an SSH host whose key you have already verified.
--dry-run prints the upload plan without contacting the Deck. --entry chooses which file to start from a Steam shortcut.

hylo artwork renders storefront artwork in headless Chromium. The default target is steam.
Relative --out and --template paths are resolved from the project folder. Use hylo browser to install Chromium.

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
      template: { type: "string" },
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
      "pgo-train": { type: "boolean" },
      "pgo-use": { type: "string" },
      "android-frame-rate": { type: "string" },
      target: { type: "string" },
      "container-input": { type: "string", multiple: true },
      dev: { type: "boolean" },
      device: { type: "string" },
      entry: { type: "string" },
      "dry-run": { type: "boolean" },
      profile: { type: "string" },
      "safe-area": { type: "boolean" },
      network: { type: "string" },
      preload: { type: "string", multiple: true },
      "no-network": { type: "boolean" },
      "web-address": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, root = ".", ...extra] = positionals;
  const rate = values["android-frame-rate"];
  if (rate !== undefined && !values.help) {
    if (command !== "build" || values.target !== "android")
      throw new Error("Use --android-frame-rate with hylo build --target android.");
    if (!/^[1-9][0-9]{0,2}$/.test(rate))
      throw new Error("--android-frame-rate needs a whole number of Hz from 1 to 999.");
  }
  const train = values["pgo-train"];
  const profileData = values["pgo-use"];
  if ((train || profileData !== undefined) && command !== "build" && !values.help)
    throw new Error("Use --pgo-train or --pgo-use with hylo build.");
  if (values.help) console.log(usage);
  else if (extra.length) throw new Error(usage);
  else if (values.template !== undefined && command !== "artwork")
    throw new Error("--template is for hylo artwork.");
  else if (
    values["container-input"] &&
    (command !== "build" ||
      values.target === undefined ||
      !Object.hasOwn(containerTargets, values.target))
  )
    throw new Error("--container-input requires hylo build with a Linux or Steam target.");
  else if (command === "deploy") {
    const { target, device, name, entry, "dry-run": dryRun = false } = values;
    if (
      positionals.length !== 2 ||
      target !== "steam-deck" ||
      !device ||
      !name ||
      !Object.keys(values).every((key) =>
        ["target", "device", "name", "entry", "dry-run"].includes(key),
      )
    )
      throw new Error(
        "Use hylo deploy <app-folder> --target steam-deck --device <ssh-host> --name <id>.",
      );
    const { deployDeck } = await import("./deck-deploy.ts");
    deployDeck({ folder: root, device, name, dryRun, ...(entry !== undefined && { entry }) });
  } else if (values.entry !== undefined || values["dry-run"])
    throw new Error("--entry and --dry-run are for hylo deploy.");
  else if (command === "artwork") {
    const { out, target = "steam", template } = values;
    if (!Object.keys(values).every((key) => ["target", "out", "template"].includes(key)))
      throw new Error(`Use ${artworkUsage}.`);
    if (!artworkTargets.includes(target))
      throw new Error(`hylo artwork --target must be one of: ${artworkTargets.join(", ")}.`);
    const { renderArtwork } = await import("./artwork.ts");
    const files = await renderArtwork({
      root: resolve(root),
      target,
      ...(out !== undefined && { out }),
      ...(template !== undefined && { template }),
    });
    for (const file of files) console.log(file);
  } else if (
    command === "dev" &&
    Object.keys(values).every((name) => name === "target" || name === "device")
  ) {
    const { target, device } = values;
    if (target !== undefined && !isPhone(target))
      throw new Error("hylo dev --target is ios or android. Without it the game opens here.");
    if (device !== undefined && !target) throw new Error("--device needs --target ios or android.");
    // What is missing shows before Vite starts.
    if (target) phoneTools({ target, debug: true });
    const reason = target ? undefined : unsupported();
    if (reason) throw new Error(reason);
    await serve(root, target, device);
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
    const { out, name, play, optimize, explain, "shader-seconds": seconds } = values;
    if (
      (play?.length ?? 0) > 1 ||
      values.seconds !== undefined ||
      values.check ||
      values.scripts ||
      values.replace
    )
      throw new Error(usage);
    if (seconds !== undefined && !(Number(seconds) >= 0)) throw new Error(usage);
    if (values.device !== undefined) throw new Error("--device is for hylo dev or hylo deploy.");
    const hosts = values.network?.split(",").map((host) => host.trim());
    if (hosts && values["no-network"]) throw new Error("Use --network or --no-network, not both.");
    const { target } = values;
    if (train && profileData !== undefined)
      throw new Error("Choose either --pgo-train or --pgo-use.");
    if (
      (train || profileData !== undefined) &&
      (target !== "android" || !values.aot || values["no-aot"] || values.dev)
    )
      throw new Error("PGO requires an Android release build with --aot.");
    if (profileData === "") throw new Error("--pgo-use needs a raw profile file.");
    if (isPhone(target)) {
      const other = (
        [
          ...(target === "ios" ? (["aot", "no-aot"] as const) : []),
          "category",
          "entitlements",
          "explain",
          "metallib",
          "no-app",
          "play",
          "shader-seconds",
        ] as const
      ).find((name) => values[name] !== undefined);
      if (other) throw new Error(`--${other} is not for --target ${target}. See hylo --help.`);
      if (target === "android" && values.aot && values["no-aot"])
        throw new Error("Choose either --aot or --no-aot for an Android build.");
      if (target === "android" && values["info-plist"] !== undefined)
        throw new Error("--info-plist is not for --target android. See hylo --help.");
      if (target === "android" && values.profile !== undefined)
        throw new Error("--profile is for --target ios. See hylo --help.");
    } else if (values.profile !== undefined) throw new Error("--profile is for --target ios.");
    else if (values["safe-area"]) throw new Error("--safe-area is for --target ios and android.");
    if (target !== undefined && !isPhone(target)) {
      if (!Object.hasOwn(containerTargets, target))
        throw new Error(
          "--target is ios, android, linux-x64, linux-arm64 or steam. Other systems build on themselves.",
        );
      if (values.dev)
        throw new Error("--dev does not work with a Linux build from another system.");
      const folder = out ?? (target === "steam" ? "dist-steam" : "dist-native");
      buildInContainer({
        root,
        target: target as ContainerTarget,
        out: folder,
        arguments: forwarded(process.argv.slice(2)),
        ...(values["container-input"] && { inputs: values["container-input"] }),
      });
      console.log(`${resolve(folder)} has the app for ${target}`);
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
      ...(target === undefined && Object.keys(macos).length && { macos }),
      ...(target === "ios" && {
        ios: {
          ...(infoPlist && { infoPlist }),
          ...(values.sign !== undefined && { identity: values.sign }),
          ...(values.profile !== undefined && { profile: resolve(values.profile) }),
        },
      }),
      ...(target === "android" &&
        (values.sign !== undefined || rate !== undefined) && {
          android: {
            ...(values.sign !== undefined && { keystore: resolve(values.sign) }),
            ...(rate !== undefined && { frameRate: Number(rate) }),
          },
        }),
    };
    if (optimize !== undefined && optimize !== "none" && optimize !== "game" && optimize !== "all")
      throw new Error(usage);
    if (explain !== undefined && explain !== "trim" && explain !== "allocations")
      throw new Error(usage);
    console.log(
      describe(
        await build({
          root,
          ...(optimize !== undefined && { optimize }),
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
          ...(isPhone(target) && { target }),
          ...(values.dev && { debug: true }),
          ...(values["safe-area"] && { safeArea: true }),
          ...(values["no-network"] && { network: false }),
          ...(hosts && { network: hosts }),
          ...(values["web-address"] !== undefined && { webAddress: values["web-address"] }),
          ...(values.preload && { preload: values.preload }),
          ...((values.aot || values["no-aot"]) && { aot: !values["no-aot"] }),
          ...(train && { pgo: { mode: "train" as const } }),
          ...(profileData !== undefined && {
            pgo: { mode: "use" as const, file: resolve(profileData) },
          }),
        }),
      ),
    );
  } else throw new Error(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
