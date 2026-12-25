import { expect, it } from "vitest";
import { phoneScriptGaps } from "../src/phone-gaps.ts";

const places = (code: string) =>
  phoneScriptGaps("a.ts", code).map(({ feature, line }) => `${line} ${feature.split(" ")[0]}`);

it("names the classes of Intl that a phone lacks", () => {
  expect(places(`new Intl.PluralRules("en");\nnew window.Intl.ListFormat();`)).toEqual([
    "1 Intl.PluralRules",
    "2 Intl.ListFormat",
  ]);
  expect(places(`if (Intl.PluralRules) new Intl.PluralRules("en");`)).toEqual([]);
  expect(places(`Intl.Segmenter ? new Intl.Segmenter() : plain();`)).toEqual([]);
  expect(places(`try { new Intl.PluralRules() } catch { plain() }`)).toEqual([]);
  expect(places(`let format: Intl.PluralRules; const names = { PluralRules: 1 };`)).toEqual([]);
});

it("leaves formats and locales, which work", () => {
  expect(
    places(`new Intl.NumberFormat("de"); n.toLocaleString("de-DE", { style: "percent" });
d.toLocaleDateString([], { month: "long" }); a.localeCompare(b, "sv"); a.toLocaleUpperCase("tr");`),
  ).toEqual([]);
});

it("names Atomics and SharedArrayBuffer without a test", () => {
  expect(places(`new SharedArrayBuffer(4);\nAtomics.load(a, 0);`)).toEqual([
    "1 SharedArrayBuffer",
    "2 Atomics",
  ]);
  expect(places(`new globalThis.SharedArrayBuffer(4);`)).toEqual(["1 SharedArrayBuffer"]);
  expect(places(`x instanceof SharedArrayBuffer;`)).toEqual(["1 SharedArrayBuffer"]);
  expect(places(`if (typeof Atomics !== "undefined") Atomics.load(a, 0);`)).toEqual([]);
  expect(places(`if (window.Atomics) Atomics.load(a, 0);`)).toEqual([]);
  expect(places(`if ("Atomics" in window) Atomics.load(a, 0);`)).toEqual([]);
  expect(places(`const Atomics = mine; Atomics.load(a, 0);`)).toEqual([]);
});

it("names a reload of the page", () => {
  expect(places(`again.onclick = () => location.reload();`)).toEqual(["1 location.reload"]);
  expect(places(`again.onclick = window.location.reload;`)).toEqual(["1 location.reload"]);
  expect(places(`const location = useLocation(); location.reload();`)).toEqual([]);
  expect(places(`texture.reload(); x.location.reload();`)).toEqual([]);
});
