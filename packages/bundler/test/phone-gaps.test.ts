import { expect, it } from "vitest";
import { phoneScriptGaps } from "../src/phone-gaps.ts";

const places = (code: string) =>
  phoneScriptGaps("a.ts", code).map(({ feature, line }) => `${line} ${feature.split(" ")[0]}`);

it("names the classes of Intl that a phone lacks", () => {
  expect(places(`new Intl.DisplayNames("en");\nnew window.Intl.ListFormat();`)).toEqual([
    "1 Intl.DisplayNames",
    "2 Intl.ListFormat",
  ]);
  expect(places(`if (Intl.DisplayNames) new Intl.DisplayNames("en");`)).toEqual([]);
  expect(places(`Intl.Segmenter ? new Intl.Segmenter() : plain();`)).toEqual([]);
  expect(places(`try { new Intl.DisplayNames() } catch { plain() }`)).toEqual([]);
  expect(places(`let format: Intl.DisplayNames; const names = { DisplayNames: 1 };`)).toEqual([]);
});

it("leaves formats and locales, which work", () => {
  expect(
    places(`new Intl.NumberFormat("de"); n.toLocaleString("de-DE", { style: "percent" });
d.toLocaleDateString([], { month: "long" }); a.localeCompare(b, "sv"); a.toLocaleUpperCase("tr");
new Intl.PluralRules("ru").select(3);`),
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
