import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appIcon, pageIcon } from "../src/app-info.ts";
import { makeMacApp, plist, readPlist } from "../src/mac-app.ts";

describe("pageIcon", () => {
  it("reads the favicon and the theme color in any attribute order", () => {
    expect(
      pageIcon(`<link rel="stylesheet" href="a.css"><meta content='#123' name=theme-color>
        <link href="./icon.svg" type="image/svg+xml" rel="icon">`),
    ).toEqual({ href: "./icon.svg", background: "#123" });
  });
  it("falls back to the touch icon and a dark tile", () => {
    expect(pageIcon(`<link rel="apple-touch-icon" href="/t.png">`)).toEqual({
      href: "/t.png",
      background: "#1c1c22",
    });
    expect(pageIcon("<p>none</p>").href).toBeUndefined();
  });
});

it("writes every kind of property list value and escapes text", () => {
  const text = plist({ "a&b": "<x>", list: [1, 1.5, true], nested: { off: false } });
  expect(text).toContain("<key>a&amp;b</key><string>&lt;x&gt;</string>");
  expect(text).toContain("<array><integer>1</integer><real>1.5</real><true/></array>");
  expect(text).toContain("<dict><key>off</key><false/></dict>");
});

describe.runIf(process.platform === "darwin")("makeMacApp", () => {
  let folder: string;
  const app = (page = "<title>x</title>") => {
    const built = join(folder, "app");
    mkdirSync(join(built, "lib"), { recursive: true });
    mkdirSync(join(built, "resources"));
    writeFileSync(join(built, "resources/a.txt"), "a");
    writeFileSync(join(built, "game"), readFileSync("/usr/bin/true"));
    chmodSync(join(built, "game"), 0o755);
    mkdirSync(join(folder, "dist"));
    writeFileSync(join(folder, "dist/index.html"), page);
    writeFileSync(join(folder, "package.json"), '{ "version": "2.3.4-beta.1" }');
    return {
      folder: built,
      name: "game",
      title: "My & game",
      root: folder,
      dist: join(folder, "dist"),
      work: folder,
    };
  };
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "hylo-mac-app-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const read = (path: string) =>
    JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" }));

  it("puts each kind of file where Apple's signing expects it", () => {
    const out = join(folder, "out");
    const notes = makeMacApp(out, app(), {
      macos: { infoPlist: { LSMinimumSystemVersion: "14.0" } },
    });
    const contents = join(out, "game.app/Contents");
    expect(readFileSync(join(contents, "Resources/web/a.txt"), "utf8")).toBe("a");
    expect(read(join(contents, "Info.plist"))).toMatchObject({
      CFBundleIdentifier: "local.game",
      CFBundleName: "My & game",
      CFBundleShortVersionString: "2.3.4",
      LSMinimumSystemVersion: "14.0",
    });
    expect(notes.join("\n")).toMatch(/set your own[\s\S]*no icon/);
    execFileSync("codesign", ["--verify", "--strict", join(out, "game.app")]);
  });

  it("reads the property list files that it writes", () => {
    const entries = { "com.apple.security.network.client": true, list: ["a", 2] };
    const file = join(folder, "my.entitlements");
    writeFileSync(file, plist(entries));
    expect(readPlist(file)).toEqual(entries);
  });

  it("rejects an id or a version that macOS cannot use", () => {
    const built = app();
    const out = join(folder, "out");
    expect(() => makeMacApp(out, built, { id: "game" })).toThrow("com.example");
    expect(() => makeMacApp(out, built, { version: "next" })).toThrow("must start with a number");
  });
});

it("draws a favicon as an .ico file with every size that Windows uses, and as a .png file for Linux", () => {
  const folder = mkdtempSync(join(tmpdir(), "hylo-icon-"));
  try {
    writeFileSync(join(folder, "index.html"), `<link rel=icon href="icon.svg">`);
    writeFileSync(
      join(folder, "icon.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>`,
    );
    const target = join(folder, "icon.ico");
    expect(appIcon(folder, target, folder)).toBe(true);
    const file = readFileSync(target);
    const sizes = Array.from({ length: file.readUInt16LE(4) }, (_, index) => {
      const entry = 6 + 16 * index;
      const png = file
        .subarray(file.readUInt32LE(entry + 12))
        .subarray(0, file.readUInt32LE(entry + 8));
      expect(png.toString("latin1", 1, 4)).toBe("PNG");
      expect(png.readUInt32BE(16) % 256).toBe(file[entry]);
      return png.readUInt32BE(16);
    });
    expect(sizes).toEqual([16, 20, 24, 32, 40, 48, 64, 128, 256]);

    const linux = join(folder, "icon.png");
    expect(appIcon(folder, linux, folder)).toBe(true);
    expect(readFileSync(linux).readUInt32BE(16)).toBe(256);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 30_000);
