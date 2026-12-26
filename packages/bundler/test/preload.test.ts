import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fontFile } from "../src/fonts.ts";
import { addresses, checkPreload, isImage, matching, preload } from "../src/preload.ts";

let dist: string;
beforeEach(() => void (dist = mkdtempSync(join(tmpdir(), "hylo-preload-"))));
afterEach(() => rmSync(dist, { recursive: true, force: true }));
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const at = (name: string) => `https://cdn.test/${name}`;
const server = (names: string[]) => {
  const loaded: string[] = [];
  const load = async (url: string) => {
    loaded.push(url);
    if (!names.some((name) => at(name) === url)) throw new Error(`${url} answered 404`);
    return png;
  };
  return { load, loaded };
};

it("a pattern takes what the files name and what the page requests", async () => {
  writeFileSync(
    join(dist, "a.js"),
    `f("${at("art/a.png")}");g('https:\\/\\/cdn.test\\/art\\/b.png');h(\`${at("art/${name}.png")}\`)`,
  );
  writeFileSync(
    join(dist, "a.css"),
    `a{background:url(${at("art/c.png?v=1")})}b{background:url(${at("other.png")})}`,
  );
  const { load, loaded } = server(["art/a.png", "art/b.png", "art/c.png?v=1", "art/d.png"]);
  const result = await preload([at("art/*")], dist, [at("art/d.png")], load);
  expect(result).toEqual({ count: 4, bytes: 32, warnings: [] });
  expect(loaded.sort()).toEqual(["art/a.png", "art/b.png", "art/c.png?v=1", "art/d.png"].map(at));
  const list = JSON.parse(readFileSync(join(dist, "hylo-fonts/preload.json"), "utf8")) as object;
  expect(list).toHaveProperty([at("art/d.png")], fontFile(at("art/d.png")));
  expect(existsSync(join(dist, "hylo-fonts", fontFile(at("art/a.png"))))).toBe(true);
});

it("a missing file stops the build only when the option names it", async () => {
  const { load } = server(["a.png"]);
  await expect(preload([at("b.png")], dist, [], load)).rejects.toThrow("b.png answered 404");
  const { count, warnings } = await preload([at("*")], dist, [at("a.png"), at("b.png")], load);
  expect([count, warnings]).toEqual([1, [`preload: ${at("b.png")} answered 404`]]);
  const none = await preload(["https://none.test/*"], dist, [], load);
  expect(none.warnings).toEqual(["preload: the build found no address like https://none.test/*"]);
});

it("takes only images", async () => {
  const page = async () => new TextEncoder().encode("<!doctype html><svg></svg>");
  await expect(preload([at("a.png")], dist, [], page)).rejects.toThrow("is not an image");
  const image = (text: string) => isImage(new TextEncoder().encode(text));
  expect(isImage(png)).toBe(true);
  expect(isImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
  expect(image("RIFF1234WEBPVP8 ")).toBe(true);
  expect(image('<?xml version="1.0"?>\n<!-- a -->\n<svg xmlns="">')).toBe(true);
  expect(image("RIFF1234WAVEfmt ")).toBe(false);
  expect(image("")).toBe(false);
});

it("every other sign of a pattern stands for itself", () => {
  const known = [at("a.png"), at("axpng"), at("a.png?x=1"), "https://cdn.test.evil.test/a.png"];
  expect(matching(at("a.png"), known)).toEqual([at("a.png")]);
  expect(matching(at("*.png"), known)).toEqual([at("a.png")]);
  expect(matching(at("art/*"), [at("art/"), at("art/?a"), at("art/a.png")])).toEqual([
    at("art/a.png"),
  ]);
  expect(matching(at("a.png?*"), known)).toEqual([at("a.png?x=1")]);
  expect(addresses("https://cdn.test/a&amp;b https://")).toEqual([at("a&b")]);
});

it("a wrong address stops the build at once", () => {
  checkPreload([at("a.png"), at("*")]);
  for (const wrong of [
    "a.png",
    "//cdn.test/a.png",
    "https://*.test/a.png",
    "https://cdn.test",
    "file:///a.png",
  ])
    expect(() => checkPreload([wrong])).toThrow("is not a complete address");
});
