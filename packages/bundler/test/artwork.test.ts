import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { artworkPlan, renderArtwork } from "../src/artwork.ts";

let base: string;
let root: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "hylo-artwork-")));
  root = join(base, "game name");
  mkdirSync(root);
  writeFileSync(join(root, "store-artwork.html"), "<!doctype html><b>Game</b>");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("keeps store media separate from game builds and screenshots", () => {
  const specs = (target: string) =>
    artworkPlan({ root, target }).assets.map(({ name, width, height, destination }) => {
      expect(destination).toBe(join(root, "dist-artwork", target, name));
      return [name, width, height];
    });
  expect(specs("steam")).toEqual([
    ["header.png", 920, 430],
    ["small.png", 462, 174],
    ["main.png", 1232, 706],
    ["vertical.png", 748, 896],
    ["library-capsule.png", 600, 900],
    ["library-hero.png", 3840, 1240],
    ["library-logo.png", 1280, 720],
    ["library-header.png", 920, 430],
    ["shortcut-icon.png", 256, 256],
    ["app-icon.jpg", 184, 184],
  ]);
  expect(specs("wavedash")).toEqual([["cover.jpg", 1920, 1080]]);
  expect(specs("ios")).toEqual([
    ["app-icon.png", 1024, 1024],
    ["product-page-header.png", 3840, 1646],
    ["search-results.png", 3840, 2560],
  ]);
  expect(specs("android")).toEqual([
    ["app-icon.png", 512, 512],
    ["feature-graphic.png", 1024, 500],
  ]);
});

it("prefers an asset override, then the platform page, unless --template is explicit", () => {
  const templates = join(root, "store-artwork");
  mkdirSync(join(templates, "steam"), { recursive: true });
  const small = join(templates, "steam", "small.html");
  const platform = join(templates, "steam.html");
  writeFileSync(small, "Small");
  writeFileSync(platform, "Other");
  const options = { root, target: "steam", out: "art" };
  const [header, capsule] = artworkPlan(options).assets;
  expect(header?.html).toBe(platform);
  expect(capsule?.html).toBe(small);
  expect(capsule?.destination).toBe(join(root, "art", "small.png"));
  const explicit = artworkPlan({ ...options, template: "store-artwork.html" });
  expect(explicit.assets.every((item) => item.html === join(root, "store-artwork.html"))).toBe(
    true,
  );
});

it("rejects missing and external templates before launching Chrome", async () => {
  const options = { root, target: "wavedash" };
  writeFileSync(join(base, "outside.html"), "Private");
  await expect(renderArtwork({ ...options, template: "missing.html" })).rejects.toThrow(
    "missing.html",
  );
  await expect(renderArtwork({ ...options, template: "../outside.html" })).rejects.toThrow(
    "inside",
  );
  await expect(renderArtwork({ ...options, target: "constructor" })).rejects.toThrow("Unknown");
});

it("does not follow linked directories outside the project", () => {
  const options = { root, target: "wavedash" };
  writeFileSync(join(base, "wavedash.html"), "Private");
  symlinkSync(base, join(root, "store-artwork"), "junction");
  expect(() => artworkPlan(options)).toThrow("inside");
  symlinkSync(base, join(root, "dist-artwork"), "junction");
  expect(() => artworkPlan({ ...options, template: "store-artwork.html" })).toThrow("--out");
});

// Run on machines with Chrome. No native kit, app build, or web server is needed.
it("renders local CSS, preserves other media, and fails before replacing a partial set", async () => {
  const options = { root, target: "android", out: "exports" };
  const css = join(root, "local.css");
  writeFileSync(css, "html[data-target=android] {background: #123456}");
  writeFileSync(
    join(root, "store-artwork.html"),
    '<!doctype html><link href="local.css" rel="stylesheet"><b>Game</b>',
  );
  const [icon, feature] = await renderArtwork(options);
  const original = readFileSync(icon!);
  expect(original[25]).toBe(6); // PNG RGBA
  expect(readFileSync(feature!)[25]).toBe(2); // PNG RGB
  const screenshot = join(root, "exports", "screenshot.png");
  writeFileSync(screenshot, "recording");
  writeFileSync(
    css,
    'html {background: red} [data-asset="feature-graphic"] {background-image:url(missing.png)}',
  );
  await expect(renderArtwork(options)).rejects.toThrow("missing.png");
  expect(readFileSync(icon!)).toEqual(original);
  expect(readFileSync(screenshot, "utf8")).toBe("recording");
  writeFileSync(css, "html {background:url(https://example.invalid/art.png)}");
  await expect(renderArtwork(options)).rejects.toThrow("local images");
}, 30000);
