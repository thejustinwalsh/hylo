// Reads a splash page and puts its files into it. The app has no other copy of them.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostCommand } from "./native-app.ts";

export const SPLASH_FILE = "hylo-splash.html";
const builtIn = fileURLToPath(new URL("splash.html", import.meta.url));

const types: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

/** The splash page of a game: `file`, or its hylo-splash.html, or the built-in one. */
export function readSplash(root: string, file?: string): string {
  const own = join(root, SPLASH_FILE);
  const path = file !== undefined ? resolve(file) : existsSync(own) ? own : builtIn;
  if (!existsSync(path)) throw new Error("There is no splash page at " + path);
  return inlineSplash(readFileSync(path, "utf8"), path);
}

export function inlineSplash(html: string, path: string): string {
  const load = (url: string, from: string) => {
    if (/^[a-z][a-z+.-]*:|^\/\//i.test(url))
      throw new Error(`${path} loads ${url}. A splash page can only use files beside it.`);
    const file = resolve(dirname(from), decodeURIComponent(url.replace(/[?#].*/, "")));
    if (relative(dirname(path), file).startsWith(".."))
      throw new Error(`${path} loads ${url}, which is outside its folder`);
    if (!existsSync(file)) throw new Error(`${path} loads ${url}, which does not exist`);
    return file;
  };
  const data = (url: string, from: string) => {
    if (/^data:/i.test(url)) return url;
    const file = load(url, from);
    const type = types[extname(file).toLowerCase()];
    if (!type) throw new Error(`${path} loads ${url}. Use ${Object.keys(types).join(", ")} files.`);
    return `data:${type};base64,${readFileSync(file).toString("base64")}`;
  };
  const css = (text: string, from: string) =>
    text.replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi,
      (_, a?: string, b?: string, c?: string) => `url("${data(a ?? b ?? c ?? "", from)}")`,
    );
  if (/<script\b/i.test(html))
    throw new Error(path + " has a script. A splash page is only HTML and CSS.");
  return html
    .replace(
      /<style\b([^>]*)>([^]*?)<\/style>/gi,
      (_, attributes: string, text: string) => `<style${attributes}>${css(text, path)}</style>`,
    )
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const href = /\shref\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
      if (!href || !/\srel\s*=\s*["']?stylesheet/i.test(tag)) return "";
      const file = load(href, path);
      return `<style>${css(readFileSync(file, "utf8"), file)}</style>`;
    })
    .replace(
      /(<img\b[^>]*?\ssrc\s*=\s*)["']([^"']*)["']/gi,
      (_, before: string, url: string) => `${before}"${data(url, path)}"`,
    );
}

/** Open the page in a window with made-up progress, or write one frame of it to a PNG. */
export function previewSplash(html: string, title: string, shot?: string): void {
  const libraries = mkdtempSync(join(tmpdir(), "hylo-splash-"));
  const runner = hostCommand("blitz-dom/splash-preview.ts", libraries);
  const { status } = spawnSync(runner.command, [...runner.arguments, runner.script], {
    env: runner.env,
    input: JSON.stringify({
      html,
      title,
      seconds: shot ? 1 : 4,
      ...(shot && { shot: { file: resolve(shot), progress: 0.6 } }),
    }),
    stdio: ["pipe", "ignore", "inherit"],
  });
  rmSync(libraries, { recursive: true, force: true });
  if (status !== 0) throw new Error("The splash page could not be shown");
}
