import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fontFile, fontStylesheets, saveFonts } from "../src/fonts.ts";

it("names files like the host does", () => {
  // The reference values of FNV-1a.
  expect(fontFile("")).toBe("cbf29ce484222325");
  expect(fontFile("a")).toBe("af63dc4c8601ec8c");
});

it("finds the stylesheets in a page and its scripts", () => {
  const url = "https://fonts.googleapis.com/css2?family=A:wght@400;700&display=swap";
  expect(fontStylesheets(`link.href="${url}"; x('${url}')`)).toEqual([url]);
  expect(fontStylesheets(`<link href="${url.replace("&", "&amp;")}">`)).toEqual([url]);
  expect(fontStylesheets("`https://fonts.googleapis.com/css2?family=${name}`")).toEqual([]);
});

it("saves each stylesheet and font once", async () => {
  const dist = mkdtempSync(join(tmpdir(), "hylo-fonts-"));
  try {
    expect(await saveFonts(dist, () => Promise.reject(new Error("nothing to load")))).toBe(0);
    const sheet = "https://fonts.googleapis.com/css2?family=A";
    const font = "https://fonts.gstatic.com/a.ttf";
    writeFileSync(join(dist, "a.js"), `"${sheet}"`);
    writeFileSync(join(dist, "b.js"), `"${sheet}"`);
    const loaded: string[] = [];
    const count = await saveFonts(dist, (url) => {
      loaded.push(url);
      const text = url === sheet ? `a{src:url(${font})}b{src:url("${font}")}` : "font";
      return Promise.resolve(new TextEncoder().encode(text));
    });
    expect([count, loaded]).toEqual([1, [sheet, font]]);
    expect(readdirSync(join(dist, "hylo-fonts")).sort()).toEqual(
      [fontFile(sheet), fontFile(font)].sort(),
    );
    expect(readFileSync(join(dist, "hylo-fonts", fontFile(font)), "utf8")).toBe("font");
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
