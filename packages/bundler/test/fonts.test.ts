import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { inlinePage } from "../../host/blitz-dom/inline-page.ts";
import { describeGaps } from "../src/gaps.ts";
import { fontFile, saveFonts, saveWebFonts, webFonts } from "../src/fonts.ts";

async function inFolder(run: (folder: string) => void | Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "hylo-fonts-"));
  try {
    await run(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const saved = (folder: string, url: string) =>
  readFileSync(join(folder, "hylo-fonts", fontFile(url)), "utf8");
/** A network with these files. */
function server(files: Readonly<Record<string, string>>) {
  const loaded: string[] = [];
  const load = (url: string) => {
    loaded.push(url);
    return files[url] === undefined
      ? Promise.reject(new Error("not found"))
      : Promise.resolve(new TextEncoder().encode(files[url]));
  };
  return { load, loaded };
}

it("names files like the host does", () => {
  // The reference values of FNV-1a.
  expect(fontFile("")).toBe("cbf29ce484222325");
  expect(fontFile("a")).toBe("af63dc4c8601ec8c");
});

it("finds the stylesheets in a page and its scripts", () => {
  const url = "https://fonts.googleapis.com/css2?family=A:wght@400;700&display=swap";
  const sheets = (source: string) => [...webFonts(source).stylesheets];
  expect(sheets(`link.href="${url}"; x('${url}')`)).toEqual([url]);
  expect(sheets(`<link href="${url.replace("&", "&amp;")}">`)).toEqual([url]);
  expect(sheets("`https://fonts.googleapis.com/css2?family=${name}`")).toEqual([]);
  const other = "https://cdn.test/a.css?x=1&y=2";
  expect(sheets(`<link rel="stylesheet" href="${other.replace("&", "&amp;")}">`)).toEqual([other]);
  expect(sheets(`<link href=${other} rel=stylesheet>`)).toEqual([other]);
  expect(sheets('<link rel="icon" href="https://cdn.test/a.png">')).toEqual([]);
  expect(sheets('<link rel="stylesheet" href="./own.css">@import "own.css";')).toEqual([]);
  for (const rule of [`"${other}"`, `url(${other})`, `url( '${other}' ) screen`])
    expect(sheets(`@import ${rule};a{}`)).toEqual([other]);
  expect(sheets("@import url(https://cdn.test/a.css?w=4;7);")).toEqual([
    "https://cdn.test/a.css?w=4;7",
  ]);
  expect(sheets(JSON.stringify(`@import "${other}";\na{}`))).toEqual([other]);
});

it("finds the font that Blitz takes in a font-face", () => {
  const fonts = (source: string, from?: string) => [...webFonts(source, from).fonts];
  const face = (src: string) => `@font-face { font-family: A; ${src}; font-weight: 400 }`;
  const at = (name: string) => "https://cdn.test/" + name;
  expect(fonts(face(`src:url(${at("a.woff2")})format("woff2"),url(${at("a.ttf")})`))).toEqual([
    at("a.woff2"),
  ]);
  const old = `src: url('${at("a.eot")}'); src: url('${at("a.eot?#iefix")}') format('embedded-opentype'), local("A"), url('${at("a.woff")}') format('woff')`;
  expect(fonts(face(old))).toEqual([at("a.woff")]);
  expect(fonts(face(`src:url(${at("a.svg#a")}),url(${at("a.ttf")})`))).toEqual([at("a.ttf")]);
  expect(fonts(JSON.stringify(face(`src: url("${at("a.ttf")}")`)))).toEqual([at("a.ttf")]);
  // The page's own file comes first.
  expect(fonts(face(`src:url(./a.woff2),url(${at("a.ttf")})`))).toEqual([]);
  expect(fonts(face("src:url(../a.woff2)"), at("css/a.css"))).toEqual([at("a.woff2")]);
  expect(fonts(face("src:url(data:font/ttf;base64,AAAA)"), at("a.css"))).toEqual([]);
  expect(fonts(face("src:url(http://cdn.test/a.ttf)"))).toEqual([]);
  expect(fonts(`a{background:url(${at("a.png")})}`)).toEqual([]);
});

it("leaves a link to a saved stylesheet in the page", async () => {
  await inFolder((dist) => {
    const page = join(dist, "index.html");
    writeFileSync(join(dist, "own.css"), "a{color:red}");
    for (const link of [
      '<link rel="stylesheet" href="https://cdn.test/a.css">',
      "<link href=https://cdn.test/a.css rel=stylesheet>",
    ]) {
      writeFileSync(page, `<head>${link}<link rel=stylesheet href=./own.css></head>`);
      expect(webFonts(link).stylesheets.size).toBe(1);
      expect(inlinePage(page).html).toContain(link);
      expect(inlinePage(page).html).toContain("a{color:red}");
      writeFileSync(page, link.replace("https:", "http:"));
      expect(() => inlinePage(page)).toThrow("from the network");
    }
  });
});

it("saves each stylesheet and font once", async () => {
  await inFolder(async (dist) => {
    const nothing = await saveFonts(dist, () => Promise.reject(new Error("nothing to load")));
    expect(nothing).toEqual({ count: 0, warnings: [], gaps: [] });
    const sheet = "https://fonts.googleapis.com/css2?family=A";
    const font = "https://fonts.gstatic.com/a.ttf";
    writeFileSync(join(dist, "a.js"), `"${sheet}"`);
    writeFileSync(join(dist, "b.js"), `"${sheet}"`);
    const css = `/* A */@font-face{src:url(${font})}@font-face{src:url("${font}")}`;
    const { load, loaded } = server({ [sheet]: css, [font]: "font" });
    expect(await saveFonts(dist, load)).toEqual({ count: 1, warnings: [], gaps: [] });
    expect(loaded).toEqual([sheet, font]);
    expect(readdirSync(join(dist, "hylo-fonts")).sort()).toEqual(
      [fontFile(sheet), fontFile(font)].sort(),
    );
    // With only fonts, it stays as it is.
    expect(saved(dist, sheet)).toBe(css);
    expect(saved(dist, font)).toBe("font");
    // What is there does not load again.
    expect(await saveFonts(dist, load)).toEqual({ count: 1, warnings: [], gaps: [] });
    expect(loaded).toHaveLength(2);
  });
});

it("follows imports, and keeps what loads when something does not", async () => {
  await inFolder(async (dist) => {
    const files = {
      "https://cdn.test/a.css":
        '@import "b/b.css"; @import url(https://fonts.googleapis.com/css2?family=A:wght@400;700); @font-face{src:url(a.woff2)}',
      "https://cdn.test/b/b.css":
        "@import url(../a.css); /* @import url(old.css); */ @import 'c.css'; @font-face{src:url(b.woff2)}",
      "https://cdn.test/a.woff2": "a",
    };
    writeFileSync(join(dist, "a.css"), "@import url(https://cdn.test/a.css);");
    const { count, warnings } = await saveFonts(dist, server(files).load);
    expect(count).toBe(1);
    // What the other stylesheet had is not known.
    expect(warnings).toEqual([
      "styles of the page, and any web fonts in them, are missing in the app: https://cdn.test/b/c.css: not found",
      "web fonts are missing in the app: https://fonts.googleapis.com/css2?family=A:wght@400;700: not found, https://cdn.test/b/b.woff2: not found",
    ]);
    expect(readdirSync(join(dist, "hylo-fonts")).sort()).toEqual(
      Object.keys(files).map(fontFile).sort(),
    );
  });
});

it("translates a stylesheet with rules for Blitz", async () => {
  await inFolder(async (folder) => {
    const url = "https://cdn.test/css/a.css";
    const css =
      '@import "b.css";@font-face{font-family:A;src:url(a.woff2)}.c::backdrop{color:red}.d{background:url(../d.png)}.e{background:url(data:image/png;base64,AA)}';
    const files: Record<string, string> = {
      [url]: css,
      "https://cdn.test/css/b.css": "",
      "https://cdn.test/css/a.woff2": "a",
    };
    const found = webFonts(`@import "${url}";`);
    const { load, loaded } = server(files);
    const originals = join(folder, "originals");
    // An older version saved it without a translation.
    mkdirSync(join(folder, "hylo-fonts"));
    writeFileSync(join(folder, "hylo-fonts", fontFile(url)), css);
    for (const count of [3, 3]) {
      expect(await saveWebFonts(found, folder, { load, originals })).toEqual({
        count: 1,
        warnings: [
          "the app does not have the images that stylesheets from the network name: https://cdn.test/d.png",
        ],
        gaps: [],
      });
      expect(loaded).toHaveLength(count);
      expect(saved(folder, url)).toMatch(
        /^@import "b\.css";[^]*\.c \+ hylo-backdrop\s*\{color:red\}/,
      );
      expect(saved(folder, url)).toContain("url(../d.png)");
      // A later version of the translation starts from this again.
      writeFileSync(join(folder, "hylo-fonts", fontFile(url)), "old{}");
    }
    expect(readFileSync(join(originals, fontFile(url)), "utf8")).toBe(css);
    expect(readdirSync(originals)).toHaveLength(1);
  });
});

it("reports what a stylesheet from another server uses that Blitz cannot do", async () => {
  await inFolder(async (folder) => {
    const url = "https://cdn.test/a.css";
    const files = { [url]: '@font-face{font-family:A;src:url(a.ttf)}\na{content:url("data:,")}' };
    const { gaps } = await saveWebFonts(webFonts(`@import "${url}";`), folder, server(files));
    expect(gaps).toMatchObject([{ file: url, line: 2, feature: "an image in content" }]);
    expect(describeGaps(gaps)[0]).toContain(`(${url}:2:3)`);
  });
});

it("keeps a stylesheet that is not CSS", async () => {
  await inFolder(async (folder) => {
    const url = "https://cdn.test/a.css";
    const { warnings, gaps } = await saveWebFonts(
      webFonts(`@import "${url}";`),
      folder,
      server({ [url]: "<html>{ not found" }),
    );
    expect([gaps, warnings.length]).toEqual([[], 1]);
    expect(warnings[0]).toContain(url);
  });
});
