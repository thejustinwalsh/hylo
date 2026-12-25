// The version and icon that an app shows in its system.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { hostFolder } from "./native-app.ts";

export const NO_ICON = "the app has no icon, because the page has no favicon file";

/** The name of the app's data folder, and its identifier on macOS. */
export const appId = (name: string, wanted?: string): string =>
  wanted ?? "local." + name.replaceAll("_", "-");

/** The version as up to three numbers, which every system takes, without the suffix of a prerelease. */
export function appVersion(root: string, wanted?: string): string {
  const manifest = join(root, "package.json");
  const version =
    wanted ??
    (existsSync(manifest)
      ? (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version
      : undefined) ??
    "1.0.0";
  const numbers = /^\d+(?:\.\d+){0,2}/.exec(version)?.[0];
  if (!numbers) throw new Error(`The app version ${version} must start with a number`);
  return numbers;
}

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

/**
 * Write the app's icon to `target`, an .icns, .ico or .png file. `wanted` is the
 * user's own icon. Returns false when there is none and the page has no favicon.
 */
export function appIcon(dist: string, target: string, work: string, wanted?: string): boolean {
  const page = pageIcon(readFileSync(join(dist, "index.html"), "utf8"));
  const icon = wanted ?? favicon(dist, page.href, work);
  if (!icon) return false;
  if (wanted && extname(icon) === extname(target)) {
    copyFileSync(icon, target);
    return true;
  }
  const mac = extname(target) === ".icns";
  const drawn = mac ? join(work, "icon.iconset") : target;
  // Windows and Linux have no tile behind an icon, so a favicon is used as it is.
  const finished = wanted || !mac ? ["--finished"] : [];
  execFileSync(
    process.execPath,
    [join(hostFolder, "blitz-dom/icon.mjs"), icon, drawn, page.background, ...finished],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (mac) execFileSync("iconutil", ["-c", "icns", drawn, "-o", target]);
  return true;
}

/**
 * Write the icon of a phone app: a PNG file of 1024 pixels without transparent parts. It returns
 * the color behind the art, or undefined when there is no icon.
 */
export function phoneIcon(
  dist: string,
  target: string,
  work: string,
  wanted?: string,
): string | undefined {
  const page = pageIcon(readFileSync(join(dist, "index.html"), "utf8"));
  const icon = wanted ?? favicon(dist, page.href, work);
  if (!icon) return undefined;
  execFileSync(
    process.execPath,
    [
      join(hostFolder, "blitz-dom/icon.mjs"),
      icon,
      target,
      page.background,
      "--phone",
      ...(wanted ? ["--finished"] : []),
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  return page.background;
}
