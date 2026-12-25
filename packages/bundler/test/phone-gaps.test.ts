import { expect, it } from "vitest";
import { phoneScriptGaps } from "../src/phone-gaps.ts";

const places = (code: string) =>
  phoneScriptGaps("a.ts", code).map(({ feature, line }) => `${line} ${feature.split(" ")[0]}`);

it("names locale calls that a phone gets wrong", () => {
  expect(
    places(`n.toLocaleString("de-DE");
n.toLocaleString(undefined, { style: "currency", currency: "USD" });
d.toLocaleDateString([], { month: "long" });
d.toLocaleTimeString("sv");
a.localeCompare(b, "sv");
a.localeCompare(b, undefined, { numeric: true });
a.toLocaleUpperCase("tr");
a.toLocaleLowerCase(language);`),
  ).toEqual([
    "1 toLocaleString()",
    "2 toLocaleString()",
    "3 toLocaleDateString()",
    "4 toLocaleTimeString()",
    "5 localeCompare()",
    "6 localeCompare()",
    "7 toLocaleUpperCase()",
    "8 toLocaleLowerCase()",
  ]);
});

it("leaves locale calls that work", () => {
  expect(
    places(`n.toLocaleString(); n.toLocaleString([]); n.toLocaleString(undefined);
n.toLocaleString(undefined, { maximumFractionDigits: 0, useGrouping: true });
d.toLocaleDateString(); a.localeCompare(b); a.toLocaleUpperCase();`),
  ).toEqual([]);
});

it("names Intl also after a test, since it exists there", () => {
  expect(places(`if (window.Intl) new Intl.NumberFormat("de");`)).toEqual(["1 Intl"]);
  expect(places(`new window.Intl.PluralRules();`)).toEqual(["1 Intl"]);
  expect(places(`try { new Intl.NumberFormat() } catch { plain() }`)).toEqual([]);
  expect(places(`let format: Intl.NumberFormat; const names = { Intl: 1 }; x.Intl;`)).toEqual([]);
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
