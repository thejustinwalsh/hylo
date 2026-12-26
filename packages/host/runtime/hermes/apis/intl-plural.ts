// Intl.PluralRules, which Hermes does not have. The categories come from the system: Android's
// ICU, and Foundation's rules for translated texts on Apple's systems. Foundation has none for
// ordinal numbers, so they are here, for both.
import { native } from "../native.ts";
import { console } from "./console.ts";

type Options = Record<string, unknown>;
type Numbers = new (locales?: unknown, options?: Options) => Intl.NumberFormat;
interface State {
  readonly locale: string;
  readonly ordinal: boolean;
  /** Writes and rounds a number as a NumberFormat with the same options does. */
  readonly round: Intl.NumberFormat;
}
const digitOptions = [
  "minimumIntegerDigits",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
];
const order = ["zero", "one", "two", "few", "many", "other"];
/** Together they have every category of a language. */
const samples = [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 13, 20, 21, 23, 80, 100, 1e6, 0.5, 1.5];
const states = new WeakMap<object, State>();
let warned = false;

/** The categories of ordinal numbers ("1st"), after CLDR 48, for whole numbers. */
type Rule = (n: number, tens: number, hundreds: number) => string | false;
const oneIf =
  (...list: number[]): Rule =>
  (n) =>
    list.includes(n) && "one";
const manyIf =
  (...list: number[]): Rule =>
  (n) =>
    list.includes(n) && "many";
const only = oneIf(1);
const assamese: Rule = (n) =>
  (n > 0 && n < 11 && ["one", "two", "two", "few", "one", "many"][n - 1]) ||
  (n > 6 && n < 11 && "one");
const hindi: Rule = (n) =>
  n > 0 && ([false, "one", "two", "two", "few", false, "many"][n]! as string);
const italian = manyIf(8, 11, 80, 800);
const ligurian: Rule = (n) =>
  (n === 8 || n === 11 || (n > 79 && n < 90) || (n > 799 && n < 900)) && "many";
const ordinals: Readonly<Record<string, Rule>> = {
  as: assamese,
  az: (n, tens, hundreds) => {
    if ([1, 2, 5, 7, 8].includes(tens) || [20, 50, 70, 80].includes(hundreds)) return "one";
    if (tens === 3 || tens === 4 || (n % 1000 && hundreds === 0)) return "few";
    return (n === 0 || tens === 6 || [40, 60, 90].includes(hundreds)) && "many";
  },
  be: (_, tens, hundreds) =>
    (tens === 2 || tens === 3) && hundreds !== 12 && hundreds !== 13 && "few",
  blo: (n) => n < 7 && ["zero", "one", "few"][Math.min(n, 2)]!,
  bn: assamese,
  ca: (n) => n < 5 && [false as const, "one", "two", "one", "few"][n]!,
  cy: (n) =>
    n < 10 && ["zero", "one", "two", "few", "few", "many", "many", "zero", "zero", "zero"][n]!,
  en: (_, tens, hundreds) =>
    tens < 4 && (hundreds < 11 || hundreds > 13) && [false as const, "one", "two", "few"][tens]!,
  gd: (n) => n < 14 && n !== 10 && [false as const, "one", "two", "few"][n % 10 < 4 ? n % 10 : 0]!,
  gu: hindi,
  hi: hindi,
  hu: oneIf(1, 5),
  it: italian,
  ka: (n, _, hundreds) => {
    if (n === 1) return "one";
    return (
      (n === 0 || (hundreds > 1 && hundreds < 21) || [40, 60, 80].includes(hundreds)) && "many"
    );
  },
  kk: (n, tens) => (tens === 6 || tens === 9 || (tens === 0 && n !== 0)) && "many",
  kw: (n, _, hundreds) => {
    if (n === 5 || hundreds === 5) return "many";
    return hundreds < 85 && hundreds % 20 > 0 && hundreds % 20 < 5 && "one";
  },
  lij: ligurian,
  mk: (_, tens, hundreds) => {
    if (hundreds > 9 && hundreds < 20) return false;
    return tens === 7 || tens === 8 ? "many" : tens === 1 ? "one" : tens === 2 && "two";
  },
  mr: (n) => n < 5 && [false as const, "one", "two", "two", "few"][n]!,
  ne: oneIf(1, 2, 3, 4),
  or: (n) => n < 10 && assamese(n, 0, 0),
  sc: italian,
  scn: ligurian,
  sq: (n, tens, hundreds) => (n === 1 ? "one" : tens === 4 && hundreds !== 14 && "many"),
  sv: (_, tens, hundreds) =>
    (tens === 1 || tens === 2) && hundreds !== 11 && hundreds !== 12 && "one",
  tk: (n, tens) => (tens === 6 || tens === 9 || n === 10) && "few",
  vec: italian,
  uk: (_, tens, hundreds) => tens === 3 && hundreds !== 13 && "few",
  ...Object.fromEntries(
    ["fil", "fr", "ga", "hy", "lo", "mo", "ms", "ro", "tl", "vi"].map((name) => [name, only]),
  ),
};
/** A whole number that shows zeros after its point, as 1.0, has a category of its own in these. */
const shownZeros: Readonly<Record<string, string>> = {
  other:
    " ast bs ca de dsb en et fi fy gl he hr hsb ia io it lij mk nl pl pt-PT ru sc scn sh sr sv sw uk ur vec yi ",
  one: " ceb fil tl ",
  many: " cs gv sk ",
  few: " mo ro sl ",
};
/** In these, 1.10 can have another category than 1.1, and the systems know only the number. */
const FRACTIONS = " bs ceb dsb fil hr hsb lv mk sh si sr tl ";

function stateOf(value: unknown): State {
  const state = states.get(value as object);
  if (!state) throw new TypeError("Not an Intl.PluralRules");
  return state;
}

function category({ locale, ordinal }: State, text: string): string {
  const value = Math.abs(Number(text));
  if (!Number.isFinite(value)) return "other";
  const language = locale === "pt-PT" ? locale : locale.split("-")[0]!;
  if (ordinal) {
    const whole = " az blo ka mk ".includes(` ${language} `) ? Math.floor(value) : value;
    if (!Number.isInteger(whole)) return "other";
    return ordinals[language]?.(whole, whole % 10, whole % 100) || "other";
  }
  const fraction = text.split(".")[1];
  if (fraction?.endsWith("0")) {
    if (Number(fraction) === 0) {
      if (language === "he" && value === 0) return "one";
      if (value >= 1e6 && " es fr pt ".includes(` ${language} `)) return "other";
      for (const [name, languages] of Object.entries(shownZeros))
        if (languages.includes(` ${language} `)) return name;
    } else if (FRACTIONS.includes(` ${language} `) && !warned) {
      warned = true;
      console.warn(
        `Intl.PluralRules: a phone takes ${text} for ${value}, which can be wrong in ${language}.`,
      );
    }
  }
  return native.plural!(value, locale) || "other";
}

/** `withUser` adds the user's language to those that a page names. */
export function pluralRules(NumberFormat: Numbers, withUser: (locales: any) => unknown): unknown {
  class PluralRules {
    constructor(locales?: unknown, options?: Options) {
      const { type = "cardinal" } = options ?? {};
      if (type !== "cardinal" && type !== "ordinal")
        throw new RangeError(`Intl.PluralRules has no type ${String(type)}`);
      const digits: Options = { useGrouping: false };
      for (const name of digitOptions)
        if (options?.[name] !== undefined) digits[name] = options[name];
      const { locale } = new NumberFormat(withUser(locales)).resolvedOptions();
      states.set(this, {
        locale,
        ordinal: type === "ordinal",
        round: new NumberFormat("en-US", digits),
      });
    }
    select(value: number): string {
      const state = stateOf(this);
      return category(state, state.round.format(Number(value)));
    }
    resolvedOptions(): Options {
      const state = stateOf(this);
      const rounding = state.round.resolvedOptions() as unknown as Options;
      const result: Options = {
        locale: state.locale,
        type: state.ordinal ? "ordinal" : "cardinal",
      };
      for (const name of digitOptions) if (name in rounding) result[name] = rounding[name];
      const found = new Set(samples.map((value) => category(state, String(value))));
      result.pluralCategories = order.filter((name) => found.has(name));
      return result;
    }
    static supportedLocalesOf(locales?: string[]): string[] {
      return (NumberFormat as unknown as typeof Intl.NumberFormat).supportedLocalesOf(locales);
    }
  }
  Object.defineProperty(PluralRules.prototype, Symbol.toStringTag, {
    value: "Intl.PluralRules",
    configurable: true,
  });
  return PluralRules;
}
