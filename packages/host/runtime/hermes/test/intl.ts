// What Intl and the methods that take a locale give. intl.sh compares it with Chrome, and a phone
// app can have it as its page.
export {};
const n = 1234567.8;
const d = new Date(Date.UTC(2026, 11, 25, 15, 4, 5, 678));
type Options = Record<string, unknown>;
const number = (locale: string | undefined, options?: Options, value: number | bigint = n) =>
  new Intl.NumberFormat(locale, options).format(value);
const date = (locale: string | undefined, options?: Options) =>
  new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options }).format(d);
const parts = (list: { type: string; value: string }[]) =>
  list.map(({ type, value }) => `${type}=${value}`).join("|");
const names = ["Äpfel", "zebra", "apfel", "Zebra", "item 10", "item 9", "öl", "résumé", "resume"];
const sorted = (locale?: string, options?: Options) =>
  names.slice().sort(new Intl.Collator(locale, options).compare);
const usd: Options = { style: "currency", currency: "USD" };

const calls: Record<string, () => unknown> = {
  // The user's own language.
  "number, plain": () => n.toLocaleString(),
  "number, no fraction": () => n.toLocaleString(undefined, { maximumFractionDigits: 0 }),
  "number, two digits": () => (5).toLocaleString(undefined, { minimumFractionDigits: 2 }),
  "BigInt, plain": () => (10n ** 20n).toLocaleString(),
  "date, plain": () => d.toLocaleDateString(),
  "time, plain": () => d.toLocaleTimeString(),
  "both, plain": () => d.toLocaleString(),
  "time, short": () => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  "array, plain": () => [1234.5, d, null].toLocaleString(),
  "typed array, plain": () => new Float64Array([1234.5, 2]).toLocaleString(),
  "NumberFormat, plain": () => number(undefined),
  "DateTimeFormat, plain": () => date(undefined),
  "Collator, plain": () => sorted(),
  "the user's language": () => new Intl.NumberFormat().resolvedOptions().locale,
  "the user's time zone": () => new Intl.DateTimeFormat().resolvedOptions().timeZone,

  // Numbers.
  "de-DE": () => n.toLocaleString("de-DE"),
  "en-IN": () => n.toLocaleString("en-IN"),
  "fr-FR": () => n.toLocaleString("fr-FR"),
  "ar-EG": () => n.toLocaleString("ar-EG"),
  "a list of languages": () => n.toLocaleString(["xx-XX", "de-DE", "en-US"]),
  "dollars": () => n.toLocaleString("en-US", usd),
  "euros": () => number("de-DE", { style: "currency", currency: "EUR" }),
  "yen": () => number("ja-JP", { style: "currency", currency: "JPY" }),
  "negative dollars": () => number("en-US", usd, -5),
  "dollars in accounts": () => number("en-US", { ...usd, currencySign: "accounting" }, -5),
  "dollars by code": () => number("en-US", { ...usd, currencyDisplay: "code" }),
  "dollars by name": () => number("en-US", { ...usd, currencyDisplay: "name" }),
  "dollars without cents": () => number("en-US", { ...usd, maximumFractionDigits: 0 }),
  "percent": () => number("en-US", { style: "percent" }, 0.256),
  "percent with digits": () => number("en-US", { style: "percent", maximumFractionDigits: 1 }, 0.2567),
  "compact": () => number("en-US", { notation: "compact" }),
  "compact, small": () => number("en-US", { notation: "compact" }, 950),
  "compact with digits": () => number("en-US", { notation: "compact", maximumFractionDigits: 1 }, 12345),
  "compact, long": () => number("en-US", { notation: "compact", compactDisplay: "long" }),
  "compact in German": () => number("de-DE", { notation: "compact" }),
  "scientific": () => number("en-US", { notation: "scientific" }),
  "engineering": () => number("en-US", { notation: "engineering" }),
  "a unit": () => number("en-US", { style: "unit", unit: "kilometer-per-hour" }, 50),
  "a long unit": () => number("en-US", { style: "unit", unit: "liter", unitDisplay: "long" }, 16),
  "sign always": () => number("en-US", { signDisplay: "always" }, 5),
  "sign except zero": () => number("en-US", { signDisplay: "exceptZero" }, 0),
  "sign never": () => number("en-US", { signDisplay: "never" }, -5),
  "no groups": () => number("en-US", { useGrouping: false }),
  "three whole digits": () => number("en-US", { minimumIntegerDigits: 3 }, 7),
  "significant digits": () => number("en-US", { maximumSignificantDigits: 3 }),
  "least significant digits": () => number("en-US", { minimumSignificantDigits: 5 }, 1.5),
  "halves": () => [0.5, 1.5, 2.5, -2.5].map((value) => number("en-US", { maximumFractionDigits: 0 }, value)),
  "special numbers": () => [NaN, Infinity, -Infinity, -0, 1e21, 5e-7].map((value) => number("en-US", {}, value)),
  "a BigInt": () => number("en-US", {}, 12345678901234567890n),
  "parts of a number": () => parts(new Intl.NumberFormat("en-US").formatToParts(-n)),
  "parts of a price": () => parts(new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).formatToParts(n)),
  "options of a number": () => new Intl.NumberFormat("en-US").resolvedOptions(),
  "options of a price": () => new Intl.NumberFormat("en-US", usd).resolvedOptions(),
  "format has its object": () => [1, 2000].map(new Intl.NumberFormat("en-US").format),

  // Dates.
  "date de-DE": () => d.toLocaleDateString("de-DE", { timeZone: "UTC" }),
  "date en-GB": () => d.toLocaleDateString("en-GB", { timeZone: "UTC" }),
  "date ja-JP": () => d.toLocaleDateString("ja-JP", { timeZone: "UTC" }),
  "time de-DE": () => d.toLocaleTimeString("de-DE", { timeZone: "UTC" }),
  "both en-US": () => d.toLocaleString("en-US", { timeZone: "UTC" }),
  "full date": () => date("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }),
  "full date in German": () => date("de-DE", { weekday: "long", year: "numeric", month: "long", day: "numeric" }),
  "short date": () => date("en-US", { month: "short", day: "numeric" }),
  "two digits": () => date("en-US", { year: "numeric", month: "2-digit", day: "2-digit" }),
  "the month": () => date("en-US", { month: "long" }),
  "the weekday": () => date("fr-FR", { weekday: "short" }),
  "hour and minute": () => date("en-US", { hour: "numeric", minute: "2-digit" }),
  "24 hours": () => date("en-US", { hour: "2-digit", minute: "2-digit", hour12: false }),
  "hourCycle h23": () => date("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
  "another time zone": () => date("en-US", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" }),
  "the zone's name": () => date("en-US", { hour: "numeric", timeZone: "America/New_York", timeZoneName: "short" }),
  "dateStyle full": () => date("en-US", { dateStyle: "full" }),
  "dateStyle medium": () => date("de-DE", { dateStyle: "medium", timeStyle: "medium" }),
  "milliseconds": () => date("en-US", { second: "numeric", fractionalSecondDigits: 3 }),
  "era": () => date("en-US", { era: "short" }),
  "parts of a date": () => parts(new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" }).formatToParts(d)),
  "options of a date": () => new Intl.DateTimeFormat("en-US", { timeZone: "UTC" }).resolvedOptions(),
  "a number as a date": () => new Intl.DateTimeFormat("en-US", { timeZone: "UTC" }).format(0),

  // Texts.
  "ä and z in Swedish": () => "ä".localeCompare("z", "sv"),
  "ä and z in German": () => "ä".localeCompare("z", "de"),
  "with numbers": () => "item 10".localeCompare("item 9", undefined, { numeric: true }),
  "without case": () => "a".localeCompare("A", "en", { sensitivity: "base" }),
  "without accents": () => "a".localeCompare("á", "en", { sensitivity: "base" }),
  "accents": () => "a".localeCompare("á", "en", { sensitivity: "accent" }),
  "case": () => "a".localeCompare("A", "en", { sensitivity: "case" }),
  "plain compare": () => ["a".localeCompare("b"), "b".localeCompare("a"), "a".localeCompare("a")],
  "sorted in German": () => sorted("de"),
  "sorted in Swedish": () => sorted("sv"),
  "sorted with numbers": () => sorted("en", { numeric: true }),
  "capitals first": () => sorted("en", { caseFirst: "upper" }),
  "options of a collator": () => new Intl.Collator("en").resolvedOptions(),
  "i in Turkish": () => ["i".toLocaleUpperCase("tr"), "I".toLocaleLowerCase("tr"), "i".toLocaleUpperCase()],

  // The rest of Intl, and errors.
  "canonical": () => Intl.getCanonicalLocales(["EN-us", "de-de"]),
  "supported": () => Intl.NumberFormat.supportedLocalesOf(["en-US", "de-DE", "xx-XX"]),
  "classes": () => Object.getOwnPropertyNames(Intl).sort().join(" "),
  "Intl.NumberFormat() without new": () => (Intl.NumberFormat as unknown as (locale: string) => Intl.NumberFormat)("de-DE").format(n),
  "an instance": () => [new Intl.NumberFormat() instanceof Intl.NumberFormat, new Intl.Collator().constructor === Intl.Collator, String(new Intl.DateTimeFormat())],
  // One line for each language, so that a line names the one that differs.
  ...Object.fromEntries(
    ["en", "de", "fr", "es", "it", "pt", "pt-PT", "ru", "uk", "pl", "cs", "sl", "lt", "lv", "ro",
      "ar", "he", "ja", "zh", "ko", "tr", "sv", "da", "ga", "cy", "hi"].map((locale) => [
      `plural ${locale}`,
      () => [0, 1, 2, 3, 5, 6, 11, 12, 21, 22, 100, 101, 1e6, -1, 0.5, 1.5].map((count) => new Intl.PluralRules(locale).select(count)).join(" "),
    ]),
  ),
  "plural, plain": () => [0, 1, 2].map((count) => new Intl.PluralRules().select(count)),
  "plural, rounded": () => [1.0004, 0.9996, 1.2].map((count) => new Intl.PluralRules("en").select(count)),
  "plural, no fraction": () => [0.6, 1.4, 1.6].map((count) => new Intl.PluralRules("en", { maximumFractionDigits: 0 }).select(count)),
  "plural, special numbers": () => [NaN, Infinity].map((count) => new Intl.PluralRules("en").select(count)),
  "plural, places": () => [1, 2, 3, 4, 11, 12, 13, 21, 22, 103, 111].map((count) => new Intl.PluralRules("en", { type: "ordinal" }).select(count)),
  "plural, places in Italian": () => [1, 8, 11, 12].map((count) => new Intl.PluralRules("it", { type: "ordinal" }).select(count)),
  "plural, 1.0": () => new Intl.PluralRules("en", { minimumFractionDigits: 1 }).select(1),
  "plural, a language not there": () => new Intl.PluralRules(["xx-XX", "ru"]).select(3),
  "plural, categories": () => ["en", "ru", "ar", "ja"].map((locale) => new Intl.PluralRules(locale).resolvedOptions().pluralCategories.join()),
  "plural, a bad type": () => new Intl.PluralRules("en", { type: "other" as "ordinal" }),
  "relative time": () => new Intl.RelativeTimeFormat("en-US").format(-1, "day"),
  "a list": () => new Intl.ListFormat("en-US").format(["a", "b", "c"]),
  "a language's name": () => new Intl.DisplayNames("en-US", { type: "language" }).of("de"),
  "a bad locale": () => number("not a locale"),
  "a bad currency": () => number("en-US", { style: "currency", currency: "dollars" }),
  "no currency": () => number("en-US", { style: "currency" }),
  "too many digits": () => number("en-US", { maximumFractionDigits: 200 }),
  "a bad style": () => number("en-US", { style: "price" }),
  "a bad time zone": () => date("en-US", { timeZone: "Mars/Base" }),
  "a bad date": () => new Intl.DateTimeFormat("en-US").format(NaN),
  "a bad date, plain": () => new Date(NaN).toLocaleDateString(),
  "not a number": () => Number.prototype.toLocaleString.call("a"),
};
for (const [name, call] of Object.entries(calls)) {
  let result: unknown;
  try {
    result = JSON.stringify(call());
  } catch (error) {
    // The engines have texts of their own.
    result = "throws " + (error as Error).name;
  }
  console.log(`INTL ${name} => ${result as string}`);
}
// The first format of each kind, and then the ones of a score that changes in each frame.
const time = (name: string, run: (index: number) => unknown, count: number) => {
  const start = performance.now();
  for (let index = 0; index < count; index++) run(index);
  const each = ((performance.now() - start) * 1000) / count;
  console.log(`TIME ${name} ${each.toFixed(1)} microseconds`);
};
time("new NumberFormat", () => new Intl.NumberFormat("sv-SE"), 20);
time("new DateTimeFormat", () => new Intl.DateTimeFormat("sv-SE"), 20);
time(
  "new NumberFormat, each with other options",
  (index) => new Intl.NumberFormat("sv-SE", { minimumIntegerDigits: index + 1 }),
  20,
);
time("a frame's new NumberFormat and format", (index) =>
  new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 1 }).format(index), 200);
time("a frame's new DateTimeFormat and format", (index) =>
  new Intl.DateTimeFormat("sv-SE", { minute: "2-digit", second: "2-digit" }).format(index * 1000), 200);
const format = new Intl.NumberFormat("en-US");
time("format", (index) => format.format(index * 1000), 1000);
time("toLocaleString", (index) => (index * 1000).toLocaleString(), 1000);
time("toLocaleDateString", (index) => new Date(index * 1e9).toLocaleDateString(), 200);
time("new PluralRules", () => new Intl.PluralRules("sv-SE"), 20);
time("a frame's new PluralRules and select", (index) => new Intl.PluralRules("ru").select(index), 200);
const plural = new Intl.PluralRules("ru");
time("select", (index) => plural.select(index), 1000);
const words = Array.from({ length: 1000 }, (_, index) => `item ${(index * 7919) % 1000}`);
time("sort 1000 names", () => words.slice().sort((a, b) => a.localeCompare(b)), 5);
console.log("INTL end");
