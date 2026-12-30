// What a phone build needs of this machine. Everything that is missing is found before the
// build starts, and one message says how to install it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { platformOf, platformPackageName } from "./platforms.ts";

export const phoneTargets = ["ios", "android"] as const;
export type PhoneTarget = (typeof phoneTargets)[number];
export const isPhone = (target: string | undefined): target is PhoneTarget =>
  phoneTargets.includes(target as PhoneTarget);

/** The prebuilt parts of an app, which native/hermes/kit.sh makes. */
export interface Kit {
  readonly folder: string;
  readonly system: "ios" | "ios-sim" | "android";
  readonly variant: "release" | "dev";
  readonly hermes: string;
  readonly linkTimeOptimization: boolean;
  readonly fastPaths?: true;
  /** Checked float-view types and the corresponding native dispatch guards. */
  readonly typedFloatArrays?: true;
  /** Guarded vector kernels installed by this kit's Static Hermes host. */
  readonly simd?: true;
  /** Flags for the C compiler and the linker, without folders. */
  readonly compile: readonly string[];
  readonly link: readonly string[];
}

/** The programs that a phone build calls, by their full path. */
export interface PhoneTools {
  readonly kit: Kit;
  readonly bun: string;
  /** The compilers for the phone, with the flags that choose it. Android has them only with an NDK. */
  readonly cc?: readonly string[];
  readonly cxx?: readonly string[];
  readonly strip?: string;
  readonly android?: AndroidTools;
}
export interface AndroidTools {
  /** The folder with aapt2, zipalign and apksigner. */
  readonly tools: string;
  readonly platform: string;
  readonly java: string;
  readonly adb: string;
}

/** What to look at. Tests replace it. */
export interface Machine {
  readonly platform: string;
  readonly arch: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  exists(path: string): boolean;
  list(folder: string): string[];
  /** What a command prints, or undefined when it fails. */
  ask(command: string, args: string[]): string | undefined;
}
export const thisMachine: Machine = {
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  home: homedir(),
  exists: existsSync,
  list: (folder) => (existsSync(folder) ? readdirSync(folder) : []),
  ask(command, args) {
    try {
      return execFileSync(command, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return undefined;
    }
  },
};

const manifest = fileURLToPath(new URL("../package.json", import.meta.url));
const { name: mainPackage } = JSON.parse(readFileSync(manifest, "utf8")) as { name: string };

/** The folder of a kit: from HYLO_KITS, from an installed package, or from this checkout. */
function findKit(name: string, machine: Machine): string | undefined {
  const own = machine.env.HYLO_KITS;
  if (own) return machine.exists(join(own, name, "kit.json")) ? join(own, name) : undefined;
  try {
    const at = createRequire(manifest).resolve(`${mainPackage}-${name}/package.json`);
    return join(dirname(at), "kit");
  } catch {
    const checkout = fileURLToPath(new URL("../../../.reports/kits/" + name, import.meta.url));
    return machine.exists(join(checkout, "kit.json")) ? checkout : undefined;
  }
}

/** The pinned Bun of this machine's platform package. */
function pinnedBun(): string {
  const platform = platformOf();
  const own = createRequire(manifest).resolve(
    platformPackageName(mainPackage, platform.key) + "/package.json",
  );
  const bun = createRequire(own).resolve(platform.bun.package + "/package.json");
  return join(dirname(bun), platform.bun.executable);
}

/** The newest folder whose name starts with a version, from `least` on. */
function newest(folder: string, machine: Machine, least: number, prefix = ""): string | undefined {
  const numbers = (name: string) => name.slice(prefix.length).split(/[.-]/).map(Number);
  const compare = (a: string, b: string) => {
    const [x, y] = [numbers(a), numbers(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  };
  const found = machine
    .list(folder)
    .filter((name) => name.startsWith(prefix) && /^\d+(?:\.\d+)*$/.test(name.slice(prefix.length)))
    .filter((name) => numbers(name)[0]! >= least)
    .sort(compare)
    .at(-1);
  return found && join(folder, found);
}

export interface Needs {
  readonly target: PhoneTarget;
  /** The debug variant. */
  readonly debug: boolean;
  /** Android needs the Static Hermes compiler and the NDK even without WebAssembly. */
  readonly aot?: boolean;
  /** For a real iPhone or iPad, not for the simulator. Android has one kind for both. */
  readonly device?: boolean;
  /** Also what starts the app in a simulator or an emulator. */
  readonly run?: boolean;
}

/** Finds everything, or throws one error with all that is missing. */
export function phoneTools(
  { target, debug, aot, device = false }: Needs,
  machine: Machine = thisMachine,
): PhoneTools {
  const missing: string[] = [];
  if (machine.platform !== "darwin" || machine.arch !== "arm64")
    throw new Error(
      `--target ${target} needs a Mac with Apple silicon for now: Hylo's compilers for phones run only there.`,
    );
  const system = target === "android" ? target : device ? "ios" : "ios-sim";
  const kitName = `${system}-${debug ? "dev" : "release"}`;
  const folder = findKit(kitName, machine);
  if (!folder)
    missing.push(
      `Hylo's files for ${kitName}. Set HYLO_KITS to the parent folder or in a Hylo checkout run ` +
        `packages/bundler/native/hermes/kit.sh ${kitName.replace(/-(?=\w+$)/, " ")}.`,
    );
  let compilers: Pick<PhoneTools, "cc" | "cxx" | "strip"> = {};
  let android: AndroidTools | undefined;
  if (target === "ios") {
    const sdkName = device ? "iphoneos" : "iphonesimulator";
    const sdk = machine.ask("xcrun", ["--sdk", sdkName, "--show-sdk-path"]);
    const find = (name: string) => machine.ask("xcrun", ["--sdk", sdkName, "--find", name]);
    const clang = sdk && find("clang");
    if (!sdk || !clang)
      missing.push(
        "Xcode with its iOS platform. Install Xcode from the App Store, open it once, and choose iOS " +
          "when it asks for platforms. If Xcode is installed already, choose it with " +
          "`sudo xcode-select -s /Applications/Xcode.app`: the command line tools alone have no iOS.",
      );
    else {
      const flags = [
        "-target",
        "arm64-apple-ios16.0" + (device ? "" : "-simulator"),
        "-isysroot",
        sdk,
      ];
      compilers = { cc: [clang, ...flags], cxx: [clang + "++", ...flags], strip: find("strip")! };
    }
  } else {
    if (
      aot &&
      folder &&
      !["bin/shermes", "objects/main-static.o"].every((file) => machine.exists(join(folder, file)))
    )
      missing.push(
        `The Static Hermes parts of ${kitName}. Rebuild the kit with packages/bundler/native/hermes/kit.sh android release.`,
      );
    const sdk =
      machine.env.ANDROID_HOME ??
      machine.env.ANDROID_SDK_ROOT ??
      join(machine.home, "Library/Android/sdk");
    const tools = newest(join(sdk, "build-tools"), machine, 35);
    const platform = newest(join(sdk, "platforms"), machine, 36, "android-");
    const adb = join(sdk, "platform-tools/adb");
    const packages = [
      ...(tools ? [] : ['"build-tools;36.0.0"']),
      ...(platform ? [] : ['"platforms;android-36"']),
      ...(machine.exists(adb) ? [] : ['"platform-tools"']),
    ];
    if (packages.length)
      missing.push(
        `Parts of the Android SDK, which Hylo looks for in ${sdk} (ANDROID_HOME). Install Android Studio, ` +
          `or with the SDK's command line tools: sdkmanager ${packages.join(" ")}`,
      );
    const studio = "/Applications/Android Studio.app/Contents/jbr/Contents/Home";
    const java =
      machine.env.JAVA_HOME ??
      (machine.exists(studio) ? studio : machine.ask("/usr/libexec/java_home", ["-v", "17+"]));
    if (!java || !machine.exists(join(java, "bin/java")))
      missing.push(
        "Java 17 or newer. Android Studio has one. Otherwise install a JDK and set JAVA_HOME to its folder.",
      );
    const ndk =
      machine.env.ANDROID_NDK_HOME ??
      newest(join(sdk, "ndk"), machine, 28) ??
      join(sdk, "ndk/none");
    const bin = join(ndk, "toolchains/llvm/prebuilt/darwin-x86_64/bin");
    if (machine.exists(join(bin, "clang"))) {
      const flags = ["-target", "aarch64-linux-android26", "-fPIC", "-fstack-protector-strong"];
      const harden = ["-D_FORTIFY_SOURCE=2"];
      compilers = {
        cc: [join(bin, "clang"), ...flags, ...harden],
        cxx: [join(bin, "clang++"), ...flags, ...harden],
        strip: join(bin, "llvm-strip"),
      };
    } else if (aot)
      missing.push(
        'Android NDK 28 or newer for --aot. Install it with Android Studio, or with: sdkmanager "ndk;28.2.13676358"',
      );
    if (tools && platform && java)
      android = { tools, platform: join(platform, "android.jar"), java, adb };
  }
  if (missing.length)
    throw new Error(
      `--target ${target} needs more on this Mac:\n` +
        missing.map((each) => "- " + each).join("\n"),
    );
  const about = JSON.parse(readFileSync(join(folder!, "kit.json"), "utf8")) as Omit<Kit, "folder">;
  if (about.system !== system || about.variant !== (debug ? "dev" : "release"))
    throw new Error(`Expected ${kitName}, found ${about.system}-${about.variant} in ${folder}.`);
  if ((about.typedFloatArrays === true || about.simd === true) && about.fastPaths !== true)
    throw new Error(`${kitName} needs Static Hermes fast paths for native array kernels.`);
  if (about.fastPaths === true) {
    const absent = ["include/hylo-fast.h", "objects/fast.o", "objects/main-static.o"].filter(
      (file) => !machine.exists(join(folder!, file)),
    );
    if (about.variant !== "release" || absent.length)
      throw new Error(
        `${kitName} advertises Static Hermes fast paths, which need a complete release kit.` +
          (absent.length ? ` Missing ${absent.join(", ")}.` : ""),
      );
  }
  return {
    kit: { ...about, folder: folder! },
    bun: pinnedBun(),
    ...compilers,
    ...(android && { android }),
  };
}

export const NO_NDK =
  "The game has WebAssembly, and on Android the build compiles that with the Android NDK 28 or newer. " +
  'Install it with Android Studio, or with: sdkmanager "ndk;28.2.13676358"';
