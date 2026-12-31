import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { displayOf, orientationOf, shortNameOf } from "../../host/runtime/hermes/phone/manifest.ts";
import { fromRoot } from "../src/build.ts";
import { checkOutput } from "../src/output.ts";
import {
  androidManifest,
  checkPhone,
  chooseKey,
  documentFiles,
  keysIn,
  makesCode,
  partsOfDev,
  phoneId,
  versionCode,
  type PhoneScriptsOptions,
} from "../src/phone-app.ts";
import { desktopLicenses, licensesOf } from "../src/app-licenses.ts";
import { phoneTools, type Machine } from "../src/phone-tools.ts";
import { stageWorkers, writeNetwork } from "../src/worker-stage.ts";

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "hylo-phone-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("many AOT workers share one Hermes unit and preserve file and compiled Blob selection", () => {
  const workers = [
    ...Array.from({ length: 5 }, (_, i) => ({ file: i + ".js", type: "module" as const })),
    { file: "inline.js", text: { site: 3 }, type: "module" as const },
  ];
  const common = { page: folder, stage: folder, interpret: false, limited: false, workers };
  expect(stageWorkers({ ...common, target: "hermes" })).toEqual(["worker-group"]);
  const group = readFileSync(join(folder, "worker-group.ts"), "utf8");
  for (const i of workers.keys())
    expect(group).toContain(`case "worker-${i}": await import("./worker-${i}.ts")`);
  const result = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { moduleOf } from "./worker-table.ts";
    const base = "https://app.test/game/";
    const blob = globalThis.hyloWorkerText("blob:example", 3, "");
    console.log(JSON.stringify([moduleOf(base + "4.js?v=1", base), moduleOf(blob, base), moduleOf(base + "unknown.js", base)]));
  `,
    ],
    { cwd: folder, encoding: "utf8" },
  );
  expect(JSON.parse(result)).toEqual(["worker-group#worker-4", "worker-group#worker-5", null]);
  const separate = workers.map((_, i) => "worker-" + i);
  expect(stageWorkers({ ...common, target: "hermes", workers: workers.slice(0, 4) })).toEqual(
    separate.slice(0, 4),
  );
  expect(stageWorkers({ ...common, target: "hermes", bytecode: true })).toEqual(separate);
  expect(stageWorkers({ ...common, target: "bun" })).toEqual(separate);
});

test.runIf(process.platform === "darwin" && process.arch === "arm64")(
  "a symlinked phone build resolves imports and configures the worker address before reading its location",
  () => {
    const page = join(folder, "page");
    // On macOS /var points at /private/var. Exercise unequal path depths even
    // when TMPDIR itself is canonical and when the page is outside the stage.
    const stage = join(folder, "stage");
    const actual = join(folder, "physical", "scripts");
    mkdirSync(page);
    mkdirSync(actual, { recursive: true });
    symlinkSync(actual, stage, "dir");
    writeFileSync(
      join(page, "index.html"),
      '<title>Worker test</title><script type="module" src="./main.js"></script>',
    );
    writeFileSync(join(page, "main.js"), 'console.log("Page script");');
    writeFileSync(join(page, "worker.js"), "postMessage(location.href);");
    writeFileSync(
      join(folder, "event-target-shim.mjs"),
      `export const { Event, EventTarget } = globalThis;
export const getEventAttributeValue = () => {};
export const setEventAttributeValue = () => {};
export const setErrorHandler = () => {};
export const setWarningHandler = () => {};`,
    );
    const address = "https://play.test/game/";
    const limited = writeNetwork(stage, { web: { address, files: [] } }, "hermes");
    const workers = stageWorkers({
      workers: [{ file: "worker.js", type: "module" }],
      page,
      stage,
      target: "hermes",
      interpret: false,
      limited,
    });
    const options: PhoneScriptsOptions = {
      page: join(page, "index.html"),
      stage,
      kit: folder,
      id: "dev.hylo.test",
      title: null,
      splash: null,
      safeArea: false,
      workers,
      code: [],
      live: false,
      limited,
    };
    execFileSync("bun", [
      fileURLToPath(new URL("../src/phone-compile.ts", import.meta.url)),
      JSON.stringify(options),
    ]);
    const bundle = readFileSync(join(stage, "worker-0.js"), "utf8");
    const configuration = bundle.indexOf(JSON.stringify(address));
    expect(configuration).toBeGreaterThan(-1);
    expect(bundle.search(/new URL\w*\(onWeb\w*\(/)).toBeGreaterThan(configuration);
  },
);

/** A Mac with these files, on which no command works. */
const mac = (files: string[] = [], env = {}): Machine => ({
  platform: "darwin",
  arch: "arm64",
  env: { HYLO_KITS: "/kits", ...env },
  home: "/home",
  exists: (path) => files.some((file) => file === path || file.startsWith(path + "/")),
  list: (path) => [
    ...new Set(
      files
        .filter((file) => file.startsWith(path + "/"))
        .map((file) => file.slice(path.length + 1).split("/")[0]!),
    ),
  ],
  ask: () => undefined,
});
const message = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("nothing was thrown");
};

test("one message names everything that a build for Android needs", () => {
  const text = message(() => phoneTools({ target: "android", debug: false }, mac()));
  expect(text).toContain("android-release");
  expect(text).toContain('sdkmanager "build-tools;36.0.0" "platforms;android-36" "platform-tools"');
  expect(text).toContain("JAVA_HOME");
  expect(text).not.toContain("Android NDK");
});

test("Android release AOT reports a missing NDK and an incomplete Static Hermes kit", () => {
  const machine = mac(["/kits/android-release/kit.json"]);
  const text = message(() => phoneTools({ target: "android", debug: false, aot: true }, machine));
  expect(text).toContain("The Static Hermes parts of android-release");
  expect(text).toContain("Android NDK 28 or newer for --aot");
});

const fastKitFiles = ["include/hylo-fast.h", "objects/fast.o", "objects/main-static.o"];
test.each(fastKitFiles)("an advertised fast-path kit requires %s", (missing) => {
  const kit = join(folder, "android-release");
  mkdirSync(kit);
  const manifest = join(kit, "kit.json");
  writeFileSync(
    manifest,
    JSON.stringify({ system: "android", variant: "release", fastPaths: true }),
  );
  const sdk = "/home/Library/Android/sdk";
  const machine = mac(
    [
      manifest,
      ...fastKitFiles.filter((file) => file !== missing).map((file) => join(kit, file)),
      join(sdk, "build-tools/36.0.0/aapt2"),
      join(sdk, "platforms/android-36/android.jar"),
      join(sdk, "platform-tools/adb"),
      "/java/bin/java",
    ],
    { HYLO_KITS: folder, JAVA_HOME: "/java" },
  );
  expect(() => phoneTools({ target: "android", debug: false }, machine)).toThrow(
    `Missing ${missing}.`,
  );
  writeFileSync(manifest, JSON.stringify({ system: "ios", variant: "release" }));
  expect(() => phoneTools({ target: "android", debug: false }, machine)).toThrow(
    "Expected android-release, found ios-release",
  );
});

test("Android debug builds reject machine code before checking the toolchain", () => {
  expect(() =>
    checkPhone({
      target: "android",
      debug: true,
      aot: true,
      safeArea: false,
      network: false,
      name: "game",
      root: folder,
      app: {},
    }),
  ).toThrow("--aot needs an Android release build");
});

test("the message leaves out what is installed", () => {
  const sdk = "/home/Library/Android/sdk/";
  const files = [
    "build-tools/9.0.0/aapt2",
    "build-tools/36.0.0/aapt2",
    "platforms/android-36/android.jar",
    "platform-tools/adb",
  ].map((file) => sdk + file);
  const text = message(() =>
    phoneTools(
      { target: "android", debug: true },
      mac([...files, "/java/bin/java"], { JAVA_HOME: "/java" }),
    ),
  );
  expect(text).toContain("android-dev");
  expect(text).not.toMatch(/sdkmanager|JAVA_HOME/);
});

test("a build for iOS asks for Xcode, and another system hears that it cannot", () => {
  expect(message(() => phoneTools({ target: "ios", debug: false }, mac()))).toContain("Xcode");
  expect(
    message(() => phoneTools({ target: "ios", debug: false }, { ...mac(), platform: "linux" })),
  ).toContain("needs a Mac with Apple silicon");
});

test("signing needs a keystore that exists, and its password", () => {
  const phone = { target: "android", debug: false, safeArea: false, name: "game", root: folder };
  const keystore = join(folder, "release.jks");
  const check = () => checkPhone({ ...phone, target: "android", app: { android: { keystore } } });
  const before = process.env.HYLO_KEYSTORE_PASSWORD;
  delete process.env.HYLO_KEYSTORE_PASSWORD;
  try {
    expect(message(check)).toContain("there is no " + keystore);
    writeFileSync(keystore, "");
    expect(message(check)).toContain("HYLO_KEYSTORE_PASSWORD");
  } finally {
    if (before !== undefined) process.env.HYLO_KEYSTORE_PASSWORD = before;
  }
  expect(
    message(() => checkPhone({ ...phone, target: "ios", app: { ios: { identity: "Someone" } } })),
  ).toContain("also needs --profile");
});

test("the app id fits the system, and a debug build has its own", () => {
  expect(phoneId("ios", "my_game", undefined, false)).toBe("local.my-game");
  expect(phoneId("android", "my-game", undefined, false)).toBe("local.my_game");
  expect(phoneId("android", "3d", undefined, true)).toBe("local.app3d.dev");
  expect(phoneId("ios", "game", "com.example.my-game", true)).toBe("com.example.my-game.dev");
  expect(message(() => phoneId("android", "game", "com.example.my-game", false))).toContain(
    "letters, digits and _",
  );
});

test("a later version has a larger number on Android", () => {
  expect(["1", "1.0.1", "1.2.0", "1.10.0", "2.0.0"].map(versionCode)).toEqual([
    1000000, 1000001, 1002000, 1010000, 2000000,
  ]);
  expect(versionCode("0.0.0")).toBe(1);
  expect(() => versionCode("1.1000.0")).toThrow("too large");
});

test("only a debug build can be debugged on Android", () => {
  const app = {
    id: "com.example.game",
    label: `Q & "A"`,
    version: "1.2.3",
    orientation: "landscape",
    icon: true,
  } as const;
  const release = androidManifest({ ...app, debug: false });
  expect(release).not.toContain("debuggable");
  expect(release).toContain('android:label="Q &amp; &quot;A&quot;"');
  expect(release).toContain('android:screenOrientation="sensorLandscape"');
  expect(release).not.toContain("uses-permission");
  expect(androidManifest({ ...app, debug: true })).toContain('android:debuggable="true"');
});

test("the web app manifest gives the orientation, the bars and the name", () => {
  const page = join(folder, "index.html");
  writeFileSync(page, `<link rel="manifest" href="app.webmanifest">`);
  const write = (manifest: object) =>
    writeFileSync(join(folder, "app.webmanifest"), JSON.stringify(manifest));
  write({ orientation: "landscape-primary", display: "standalone", short_name: " ", name: "Game" });
  expect([orientationOf(page), displayOf(page), shortNameOf(page)]).toEqual([
    "landscape",
    "standalone",
    "Game",
  ]);
  write({ orientation: "natural" });
  expect([orientationOf(page), displayOf(page), shortNameOf(page)]).toEqual([
    "any",
    "fullscreen",
    undefined,
  ]);
});

test("a build replaces an earlier phone app, and no other folder", () => {
  mkdirSync(join(folder, "game.app"));
  expect(() => checkOutput(folder)).toThrow("not a native build");
  writeFileSync(join(folder, "hylo-build.json"), "{}");
  expect(() => checkOutput(folder)).not.toThrow();
});

test("the plugin's paths start at the game's folder", () => {
  const { app } = fromRoot("/game", {
    target: "android",
    app: { android: { keystore: "keys/release.jks" } },
  });
  expect(app).toEqual({ android: { keystore: "/game/keys/release.jks" } });
});

test("finds the files that a document reads by itself", () => {
  expect(
    documentFiles([
      "assets/b.PNG",
      "assets/app.js",
      "assets\\style.css",
      "hylo-canvas/1x1.png",
      "hylo-fonts/00ff",
      "a.mp3",
      "face.woff2",
    ]),
  ).toEqual(["assets/b.PNG", "assets/style.css", "face.woff2", "hylo-fonts/00ff"]);
});

test("sees scripts that make code from text", () => {
  for (const script of ["x=new Function('a')", "(0,eval)(s)", ";eval(s)"])
    expect(makesCode(script)).toBe(true);
  for (const script of ["a.eval(s)", "medieval(s)", "newFunction()", "function eval2(){}"])
    expect(makesCode(script)).toBe(false);
});

test("chooses a key only when there is no doubt", () => {
  const list = `Keystore type: PKCS12

Your keystore contains 3 entries

upload, Dec 25, 2026, PrivateKeyEntry,
Certificate fingerprint (SHA-256): 00:11
root, Dec 25, 2026, trustedCertEntry,
old, Dec 24, 2026, PrivateKeyEntry,
`;
  expect(keysIn(list)).toEqual(["upload", "old"]);
  expect(chooseKey(["upload"])).toBe("upload");
  expect(chooseKey(["upload", "old"], "OLD")).toBe("old");
  expect(() => chooseKey(["upload", "old"])).toThrow("HYLO_KEY_ALIAS to one of: upload, old");
  expect(() => chooseKey(["upload"], "x")).toThrow("no key x");
  expect(() => chooseKey([])).toThrow("no private key");
});

test("finds the parts of a debug build in a program", () => {
  expect(partsOfDev(Buffer.from("\0a release\0"))).toEqual([]);
  expect(partsOfDev(Buffer.from("\0HYLO_DEV\0"))).toEqual(["the connection to hylo dev"]);
});

test("an Android app asks for the network, unless the build leaves it out", () => {
  const app = {
    id: "com.example.game",
    label: "Game",
    debug: false,
    version: "1.0.0",
    orientation: "any",
    icon: false,
  } as const;
  const release = androidManifest({ ...app, network: true });
  expect(release).toContain("android.permission.INTERNET");
  // The system's own list of issuers, and nothing that is not encrypted.
  expect(release).not.toMatch(/networkSecurityConfig|usesCleartextTraffic/);
  expect(androidManifest({ ...app, network: false })).not.toContain("INTERNET");
});

test("an app has the licenses of the kit and of the page's packages", () => {
  expect(message(() => licensesOf(folder, folder))).toContain("no licenses.txt");
  writeFileSync(join(folder, "licenses.txt"), "Hermes: MIT\n");
  expect(licensesOf(folder, folder)).toBe("Hermes: MIT\n");
  const three = join(folder, "node_modules/three");
  mkdirSync(join(three, "src"), { recursive: true });
  mkdirSync(join(folder, "dist/assets"), { recursive: true });
  const about = { name: "three", version: "0.184.0", license: "MIT" };
  writeFileSync(join(three, "package.json"), JSON.stringify(about));
  writeFileSync(join(three, "LICENSE"), "Copyright three.js authors");
  const sources = ["../../src/main.ts", "../../node_modules/three/src/Three.js"];
  writeFileSync(join(folder, "dist/assets/main.js.map"), JSON.stringify({ sources }));
  const text = licensesOf(folder, join(folder, "dist"));
  expect(text).toMatch(
    /^Hermes: MIT\n[^]*three 0\.184\.0: MIT\n=+\n\nCopyright three\.js authors\n$/,
  );
});

test("a desktop app has the licenses of its libraries and of both kinds of packages", () => {
  const write = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  for (const [name, license] of [
    ["host-package", "Copyright host"],
    ["game-package", "Copyright game"],
  ] as const) {
    write(
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version: "1.0.0", license: "MIT" }),
    );
    write(`node_modules/${name}/LICENSE`, license);
  }
  write("out/main.js.map", JSON.stringify({ sources: ["../node_modules/game-package/index.js"] }));
  write("platform/LICENSE", "Copyright Hylo");
  write("platform/LICENSE-SDL3.txt", "Copyright SDL");
  write("wgpu/LICENSE-WGPU-NATIVE", "Copyright wgpu");
  const native = { libraries: join(folder, "platform/lib"), wgpu: join(folder, "wgpu/lib") };
  const inputs = [join(folder, "node_modules/host-package/index.js"), join(folder, "own.ts")];
  const own = join(folder, "platform/THIRD-PARTY-LICENSES.txt");
  expect(desktopLicenses(native, inputs, join(folder, "out")).missing).toEqual([own]);
  writeFileSync(own, "Copyright crates\n");
  const { text, missing } = desktopLicenses(native, inputs, join(folder, "out"));
  expect(missing).toEqual([]);
  const order = ["Hylo", "SDL", "wgpu", "crates", "host", "game"];
  expect([...text.matchAll(/Copyright (\w+)/g)].map((match) => match[1])).toEqual(order);
});

test("the Android surface preference is opt-in and cannot inject manifest entries", () => {
  const app = {
    id: "com.example.game",
    label: "Game",
    version: "1.0",
    orientation: "any",
    debug: false,
    network: false,
    icon: false,
  } as const;
  expect(androidManifest(app)).not.toContain("dev.hylo.frameRate");
  expect(androidManifest({ ...app, frameRate: 90 })).toContain(
    '<meta-data android:name="dev.hylo.frameRate" android:value="90" />',
  );
  for (const frameRate of [0, 90.1, Infinity, NaN, -1, 1000]) {
    expect(() => androidManifest({ ...app, frameRate })).toThrow("frameRate");
  }
});
