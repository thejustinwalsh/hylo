// Turns a built app folder into a macOS app bundle, with an icon and a signature.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import { hostFolder } from "./native-app.ts";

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
   * An .icns file, or a square image of 1024 pixels, used as it is. The
   * default is the page's favicon on a rounded tile.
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

/** The attributes of the page's first `tag` with `attribute` set to a value that `matches`. */
function findTag(html: string, tag: string, attribute: string, matches: RegExp) {
  for (const [, text = ""] of html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, "gi"))) {
    const attributes: Record<string, string> = {};
    for (const [, name = "", double, single, bare] of text.matchAll(
      /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
    ))
      attributes[name.toLowerCase()] = double ?? single ?? bare ?? "";
    if (matches.test(attributes[attribute] ?? "")) return attributes;
  }
  return undefined;
}

/** The page's icon and theme color. */
export function pageIcon(html: string): { href?: string; background: string } {
  const href =
    findTag(html, "link", "rel", /^(?:shortcut )?icon$/i)?.href ??
    findTag(html, "link", "rel", /^apple-touch-icon$/i)?.href;
  const color = findTag(html, "meta", "name", /^theme-color$/i)?.content;
  return { ...(href && { href }), background: color || "#1c1c22" };
}

/** Write the page's own icon to a file in `folder`, or return undefined when it has none. */
function favicon(dist: string, href: string | undefined, folder: string): string | undefined {
  const data = href && /^data:image\/(svg\+xml|png|jpeg|webp|x-icon)(;base64)?,(.*)$/s.exec(href);
  if (data) {
    const extension = { "svg+xml": "svg", jpeg: "jpg", "x-icon": "ico" }[data[1]!] ?? data[1]!;
    const file = join(folder, "favicon." + extension);
    writeFileSync(file, data[2] ? Buffer.from(data[3]!, "base64") : decodeURIComponent(data[3]!));
    return file;
  }
  if (!href || /^[a-z]+:/i.test(href)) return undefined;
  const path = decodeURIComponent(new URL(href, "http://page/").pathname);
  return [join(dist, path)].find((file) => existsSync(file));
}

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
  const id = options.id ?? "local." + app.name.replaceAll("_", "-");
  if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id))
    throw new Error(`The app id ${id} must look like com.example.game`);
  if (!options.id) notes.push(`the app id is ${id}; set your own before you share the app`);
  const manifest = join(app.root, "package.json");
  const version =
    options.version ??
    (existsSync(manifest)
      ? (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version
      : undefined) ??
    "1.0.0";
  // macOS takes up to three numbers, without the suffix of a prerelease.
  const numbers = /^\d+(?:\.\d+){0,2}/.exec(version)?.[0];
  if (!numbers) throw new Error(`The app version ${version} must start with a number`);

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
  ] as const)
    if (existsSync(join(app.folder, from))) renameSync(join(app.folder, from), join(resources, to));

  const page = pageIcon(readFileSync(join(app.dist, "index.html"), "utf8"));
  const icon = options.icon ?? favicon(app.dist, page.href, app.work);
  if (!icon) notes.push("the app has no icon, because the page has no favicon file");
  else if (extname(icon) === ".icns") copyFileSync(icon, join(resources, "icon.icns"));
  else {
    const set = join(app.work, "icon.iconset");
    execFileSync(
      process.execPath,
      [
        join(hostFolder, "blitz-dom/icon.mjs"),
        icon,
        set,
        page.background,
        ...(options.icon ? ["--finished"] : []),
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    execFileSync("iconutil", ["-c", "icns", set, "-o", join(resources, "icon.icns")]);
  }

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
      CFBundleShortVersionString: numbers,
      CFBundleVersion: numbers,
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
