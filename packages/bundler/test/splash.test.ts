import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { inlineSplash, readSplash, SPLASH_FILE } from "../src/splash.ts";

const root = mkdtempSync(join(tmpdir(), "hylo-splash-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "game/art"), { recursive: true });
const game = join(root, "game");
const page = join(game, SPLASH_FILE);
writeFileSync(join(game, "art/logo.png"), "logo");
writeFileSync(join(game, "art/a.css"), "b { background: url(logo.png) }");
writeFileSync(join(root, "secret.png"), "secret");
const logo = "data:image/png;base64," + Buffer.from("logo").toString("base64");

it("puts images, styles and fonts into the page", () => {
  const html = inlineSplash(
    `<link rel="stylesheet" href="art/a.css"><link rel="icon" href="x.ico">
     <style>i { background: url('art/logo.png') }</style><img alt="" src="art/logo.png?v=1">`,
    page,
  );
  expect(html).toContain(`<style>b { background: url("${logo}") }</style>`);
  expect(html).toContain(`<style>i { background: url("${logo}") }</style>`);
  expect(html).toContain(`<img alt="" src="${logo}">`);
  expect(html).not.toContain("x.ico");
});

it("rejects what the app could not show", () => {
  const load = (src: string) => () => inlineSplash(`<img src="${src}">`, page);
  expect(load("https://example.com/a.png")).toThrow("only use files beside it");
  expect(load("../secret.png")).toThrow("outside its folder");
  expect(load("missing.png")).toThrow("does not exist");
  expect(load("art/a.css")).toThrow("Use .png");
  expect(() => inlineSplash("<script>1</script>", page)).toThrow("only HTML and CSS");
});

it("takes the game's page, a given one or the built-in one", () => {
  expect(readSplash(game)).toContain("--progress");
  writeFileSync(page, "<p>mine</p>");
  expect(readSplash(game)).toBe("<p>mine</p>");
  writeFileSync(join(root, "other.html"), "<p>other</p>");
  expect(readSplash(game, join(root, "other.html"))).toBe("<p>other</p>");
  expect(() => readSplash(game, join(root, "none.html"))).toThrow("There is no splash page");
});
