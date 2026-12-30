// Turns a built app folder into a macOS app bundle, with an icon and a signature.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appIcon, appId, appVersion, NO_ICON } from "./app-info.ts";

/** A value of a property list, such as Info.plist. */
export type PlistValue =
  | string
  | number
  | boolean
  | readonly PlistValue[]
  | { readonly [key: string]: PlistValue };

export interface AppOptions {
  /** The app's identifier, such as com.example.game. Set your own before you share the app. */
  readonly id?: string;
  /** The default is the version in the game's package.json. */
  readonly version?: string;
  /**
   * A square image of at least 1024 pixels, used as it is. macOS also takes an
   * .icns file and Windows an .ico file. The default is the page's favicon,
   * which macOS shows on a rounded tile.
   */
  readonly icon?: string;
  /** Settings of the macOS app. */
  readonly macos?: {
    /** The App Store category, such as public.app-category.puzzle-games. */
    readonly category?: string;
    /** More entries for Info.plist. They replace the ones that the build writes. */
    readonly infoPlist?: { readonly [key: string]: PlistValue };
    /** More entitlements. false removes one of the two that the build sets. */
    readonly entitlements?: { readonly [key: string]: PlistValue };
    /** The certificate to sign with. The default signs for use on this Mac only. */
    readonly identity?: string;
  };
  /** Settings of the iPhone and iPad app. */
  readonly ios?: {
    /** More entries for Info.plist. They replace the ones that the build writes. */
    readonly infoPlist?: { readonly [key: string]: PlistValue };
    /**
     * The provisioning profile, a .mobileprovision file. With it the app is for iPhones and
     * iPads, and without it for the simulator.
     */
    readonly profile?: string;
    /**
     * The full name of the certificate to sign with, or its SHA-1 fingerprint. It needs the
     * profile. Without it an app for a device has no signature.
     */
    readonly identity?: string;
  };
  /** Settings of the Android app. */
  readonly android?: {
    /** Preferred frame rate in whole Hz for the game surface on Android 11 and later. */
    readonly frameRate?: number;
    /**
     * The keystore file to sign with. HYLO_KEYSTORE_PASSWORD has its password, and
     * HYLO_KEY_PASSWORD the key's when it is another one. Without it a release has no signature.
     */
    readonly keystore?: string;
    /** The key in that file, when it has more than one. HYLO_KEY_ALIAS names it too. */
    readonly keyAlias?: string;
  };
}

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function value(item: PlistValue): string {
  if (typeof item === "string") return `<string>${escape(item)}</string>`;
  if (typeof item === "boolean") return item ? "<true/>" : "<false/>";
  if (typeof item === "number")
    return Number.isInteger(item) ? `<integer>${item}</integer>` : `<real>${item}</real>`;
  if (Array.isArray(item)) return `<array>${item.map(value).join("")}</array>`;
  const entries = Object.entries(item).map(
    ([key, entry]) => `<key>${escape(key)}</key>${value(entry)}`,
  );
  return `<dict>${entries.join("\n")}</dict>`;
}

export const plist = (item: PlistValue): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${value(item)}</plist>
`;

/** Read a property list file, such as an entitlements file from Xcode. */
export const readPlist = (file: string): Record<string, PlistValue> =>
  JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }),
  ) as Record<string, PlistValue>;

export interface MacApp {
  /** The folder with the executable, lib/, resources/ and shaders/. */
  readonly folder: string;
  /** The file name of the executable. */
  readonly name: string;
  readonly title: string;
  /** The game's project folder. */
  readonly root: string;
  /** The built page. */
  readonly dist: string;
  /** An empty folder for temporary files. */
  readonly work: string;
}

/** Make `<name>.app` in `target` from a built folder, and return notes for the user. */
export function makeMacApp(target: string, app: MacApp, options: AppOptions): string[] {
  const notes: string[] = [];
  const { macos = {} } = options;
  const id = appId(app.name, options.id);
  if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id))
    throw new Error(`The app id ${id} must look like com.example.game`);
  if (!options.id) notes.push(`the app id is ${id}; set your own before you share the app`);
  const version = appVersion(app.root, options.version);

  const bundle = join(target, app.name + ".app");
  const contents = join(bundle, "Contents");
  const resources = join(contents, "Resources");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(resources);
  renameSync(join(app.folder, app.name), join(contents, "MacOS", app.name));
  renameSync(join(app.folder, "lib"), join(contents, "Frameworks"));
  for (const [from, to] of [
    ["resources", "web"],
    ["shaders", "shaders"],
    ["licenses.txt", "licenses.txt"],
  ] as const)
    if (existsSync(join(app.folder, from))) renameSync(join(app.folder, from), join(resources, to));

  const icon = appIcon(app.dist, join(resources, "icon.icns"), app.work, options.icon);
  if (!icon) notes.push(NO_ICON);

  writeFileSync(
    join(contents, "Info.plist"),
    plist({
      CFBundleDevelopmentRegion: "en",
      CFBundleDisplayName: app.title,
      CFBundleExecutable: app.name,
      ...(icon && { CFBundleIconFile: "icon" }),
      CFBundleIdentifier: id,
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: app.title,
      CFBundlePackageType: "APPL",
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      ...(macos.category && { LSApplicationCategoryType: macos.category }),
      LSMinimumSystemVersion: "13.0",
      NSHighResolutionCapable: true,
      ...macos.infoPlist,
    }),
  );

  const entitlements = join(app.work, "entitlements.plist");
  writeFileSync(
    entitlements,
    plist({
      "com.apple.security.cs.allow-jit": true,
      // The audio library is unpacked from the executable with a signature of its own.
      "com.apple.security.cs.disable-library-validation": true,
      ...macos.entitlements,
    }),
  );
  const identity = macos.identity ?? "-";
  const sign = (path: string, ...more: string[]) =>
    execFileSync(
      "codesign",
      [
        "--force",
        "--sign",
        identity,
        "--options",
        "runtime",
        // Only a real certificate can have a time from Apple's server.
        identity === "-" ? "--timestamp=none" : "--timestamp",
        ...more,
        path,
      ],
      { stdio: "pipe" },
    );
  // From the inside out: the signature of the app covers those of its libraries.
  for (const file of readdirSync(join(contents, "Frameworks")))
    sign(join(contents, "Frameworks", file));
  sign(bundle, "--entitlements", entitlements);
  execFileSync("codesign", ["--verify", "--strict", "--deep", bundle], { stdio: "pipe" });
  if (!macos.identity) notes.push("signed for this Mac only; set macos.identity to share the app");
  return notes;
}
