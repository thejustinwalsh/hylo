// What Hermes' NumberFormat leaves to the system, and the systems do in other ways than the
// standard: signs, halves, BigInt, short forms on Apple's systems, and the parts of a number.
import { native } from "../native.ts";
import { console } from "./console.ts";

export type Options = Record<string, unknown>;
interface Part {
  type: string;
  value: string;
}
/** Hermes' class, with the functions that it has. */
export interface System {
  make(locales: unknown, options: Options): Intl.NumberFormat;
  format(of: Intl.NumberFormat): (value: number) => string;
  options(of: Intl.NumberFormat): Options;
}
interface State {
  /** As Hermes resolved them. */
  readonly options: Options;
  readonly asked: Options;
  readonly locale: string;
  readonly print: (value: number) => string;
  readonly system: System;
  bound?: (value: number | bigint) => string;
  decimal?: string;
}
const states = new WeakMap<object, State>();
const digit = /\p{Nd}/u;
const digits = /\p{Nd}+/u;
const minus = /[-\u2212]/;
let warned = false;

/** `inner` is the system's formatter of a new object of the page. */
export function register(
  made: Intl.NumberFormat,
  inner: Intl.NumberFormat,
  asked: Options | undefined,
  system: System,
) {
  const options = system.options(inner);
  const locale = String(options.locale);
  const { signDisplay = "auto" } = options;
  // The sign is put in here, so the system must not do it too.
  const print = system.format(
    signDisplay === "auto" ? inner : system.make([locale], { ...asked, signDisplay: "auto" }),
  );
  states.set(made, { options, asked: { ...asked }, locale, print, system });
}
function stateOf(value: unknown): State {
  const state = states.get(value as object);
  if (!state) throw new TypeError("Not an Intl.NumberFormat");
  return state;
}

/**
 * A half goes away from zero, and Foundation takes the even neighbor. So a number that ends with
 * a half after its last visible digit goes there first. Its shortest text decides, as in browsers.
 */
function roundHalf({ options }: State, value: number): number {
  const text = String(value);
  const point = text.indexOf(".");
  if (point < 0 || !text.endsWith("5") || text.includes("e")) return value;
  const fraction = text.slice(point + 1);
  const significant = options.maximumSignificantDigits as number | undefined;
  const places =
    significant === undefined
      ? Number(options.maximumFractionDigits ?? 3) + (options.style === "percent" ? 2 : 0)
      : significant - (value >= 1 ? point : -fraction.search(/[1-9]/));
  if (places < 0 || fraction.length !== places + 1) return value;
  const up = String(BigInt(text.slice(0, point) + fraction.slice(0, places)) + 1n);
  const whole = up.padStart(places + 1, "0");
  const end = whole.length - places;
  return Number(`${whole.slice(0, end)}.${whole.slice(end)}`);
}

/** A short form, such as 1.2M, or "" where Hermes has it itself. */
function short(state: State, value: number): string {
  const { asked, options, locale, system } = state;
  const { minimumFractionDigits: least, maximumFractionDigits: most } = asked;
  const text = native.compactNumber(
    Math.abs(value),
    locale,
    Number(least ?? 0),
    Number(most ?? least ?? -1),
    Number(asked.maximumSignificantDigits ?? 0),
  );
  if (!text) return "";
  if (options.compactDisplay === "long" && !warned) {
    warned = true;
    console.warn("Intl.NumberFormat: iOS has no long form of compact numbers, so this is the short one");
  }
  if (options.style === "decimal") return value < 0 || Object.is(value, -0) ? "-" + text : text;
  const one = system.format(
    system.make([locale], {
      ...asked,
      notation: "standard",
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
      maximumSignificantDigits: undefined,
      minimumSignificantDigits: undefined,
    }),
  );
  return one(value < 0 ? -1 : 1).replace(digits, () => text);
}

/** The number with its sign, as "auto" shows it. */
function signed(state: State, value: number): string {
  const { options, print, system, locale } = state;
  if (Number.isNaN(value)) return print(value).replace(minus, "");
  const size = Math.abs(value);
  if (size === Infinity) return print(value).replace("+", "");
  if (options.notation === "compact") {
    const text = short(state, value);
    if (text) return text;
  }
  if (options.notation === "engineering" && size) {
    let power = Math.floor(Math.log10(size) / 3) * 3;
    let base = size / 10 ** power;
    if (base >= 1000) [base, power] = [base / 1000, power + 3];
    const most = state.asked.maximumFractionDigits ?? 3;
    const text = system.format(system.make([locale], { maximumFractionDigits: most }));
    return `${text(value < 0 ? -base : base)}E${power}`;
  }
  const rounded = options.notation === "standard" ? roundHalf(state, size) : size;
  return print(value < 0 || Object.is(value, -0) ? -rounded : rounded);
}

function numberText(state: State, value: number): string {
  const sign = state.options.signDisplay;
  if (sign === "auto" || sign === undefined || Number.isNaN(value)) return signed(state, value);
  const size = Math.abs(value);
  const plain = signed(state, size);
  const negative = value < 0 || Object.is(value, -0);
  const zero = () => plain === signed(state, 0);
  if (sign === "never" || (sign !== "always" && zero())) return plain;
  if (negative) return signed(state, value);
  if (sign === "negative") return plain;
  const text = signed(state, -size);
  return minus.test(text) ? text.replace(minus, "+") : "+" + plain;
}

function text(state: State, value: number | bigint): string {
  if (typeof value !== "bigint") return numberText(state, value);
  const near = Number(value);
  const result = numberText(state, near);
  const { style, notation } = state.options;
  if (Number.isSafeInteger(near) || style === "percent" || notation !== "standard") return result;
  // A double does not have all digits. Its text has as many, and they are put in one by one.
  const zero = signed(state, 0).match(digit)![0].codePointAt(0)!;
  const exact = String(value < 0n ? -value : value);
  let at = 0;
  return result.replace(/\p{Nd}/gu, (old) =>
    at < exact.length ? String.fromCodePoint(zero + Number(exact[at++])) : old,
  );
}

const signs: Record<string, string> = {
  "-": "minusSign",
  "\u2212": "minusSign",
  "+": "plusSign",
  "%": "percentSign",
  "\u066a": "percentSign",
};
/** What is before or after the digits. */
function outside(text: string, name: string): Part[] {
  const found = text.match(/[-\u2212+%\u066a]|\s+|[^-\u2212+%\u066a\s](?:.*[^-\u2212+%\u066a\s])?/gu) ?? [];
  return found.map((value) => ({
    type: signs[value] ?? (value.trim() ? name : "literal"),
    value,
  }));
}
function parts(state: State, value: number | bigint): Part[] {
  const all = text(state, value);
  const { options, system, locale } = state;
  const name =
    options.style === "currency"
      ? "currency"
      : options.style === "unit"
        ? "unit"
        : options.notation === "compact"
          ? "compact"
          : "literal";
  const special = /NaN|\u221e/.exec(all);
  if (special) {
    const type = special[0] === "NaN" ? "nan" : "infinity";
    const end = special.index + special[0].length;
    return [
      ...outside(all.slice(0, special.index), name),
      { type, value: special[0] },
      ...outside(all.slice(end), name),
    ];
  }
  const match = /^(\P{Nd}*)(.*\p{Nd})(\P{Nd}*)$/su.exec(all);
  if (!match) return [{ type: "literal", value: all }];
  const [, before, number, after] = match as unknown as [string, string, string, string];
  state.decimal ??= system
    .format(system.make([locale], { minimumFractionDigits: 1 }))(1.5)
    .replace(/\p{Nd}/gu, "");
  const [mantissa, exponent] = number.split("E") as [string, string?];
  const [whole, fraction] = mantissa.split(state.decimal) as [string, string?];
  const result = outside(before, name);
  for (const value of whole.match(/\p{Nd}+|\P{Nd}+/gu) ?? [])
    result.push({ type: digit.test(value) ? "integer" : "group", value });
  if (fraction !== undefined)
    result.push({ type: "decimal", value: state.decimal }, { type: "fraction", value: fraction });
  if (exponent !== undefined) {
    result.push({ type: "exponentSeparator", value: "E" });
    if (minus.test(exponent)) result.push({ type: "exponentMinusSign", value: exponent[0]! });
    result.push({ type: "exponentInteger", value: exponent.replace(minus, "") });
  }
  return [...result, ...outside(after, name)];
}

const systems: Record<string, string> = {
  "0": "latn",
  "\u0660": "arab",
  "\u06f0": "arabext",
  "\u0966": "deva",
  "\u09e6": "beng",
};
const order = [
  "locale",
  "numberingSystem",
  "style",
  "currency",
  "currencyDisplay",
  "currencySign",
  "unit",
  "unitDisplay",
  "minimumIntegerDigits",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
  "useGrouping",
  "notation",
  "compactDisplay",
  "signDisplay",
  "roundingIncrement",
  "roundingMode",
  "roundingPriority",
  "trailingZeroDisplay",
];
/** The options in the order of the standard. */
export function inOrder(options: Options, names: readonly string[]): Options {
  const result: Options = {};
  for (const name of names) if (options[name] !== undefined) result[name] = options[name];
  return result;
}

const toNumeric = (value: unknown): number | bigint =>
  typeof value === "bigint" ? value : Number(value);

export const numberMethods = {
  format: {
    configurable: true,
    get(this: Intl.NumberFormat) {
      const state = stateOf(this);
      let last: unknown;
      let result = "";
      // A score is often the same as in the frame before.
      return (state.bound ??= (value) => {
        const number = toNumeric(value);
        if (Object.is(number, last)) return result;
        result = text(state, number);
        last = number;
        return result;
      });
    },
  },
  formatToParts: {
    configurable: true,
    writable: true,
    value(this: Intl.NumberFormat, value: unknown) {
      return parts(stateOf(this), toNumeric(value));
    },
  },
  resolvedOptions: {
    configurable: true,
    writable: true,
    value(this: Intl.NumberFormat) {
      const { options, print } = stateOf(this);
      const { useGrouping } = options;
      return inOrder(
        {
          numberingSystem: systems[print(0).match(digit)?.[0] ?? "0"] ?? "latn",
          ...options,
          useGrouping: useGrouping === true ? "auto" : useGrouping,
          roundingIncrement: 1,
          roundingMode: "halfExpand",
          roundingPriority: "auto",
          trailingZeroDisplay: "auto",
        },
        order,
      );
    },
  },
} satisfies PropertyDescriptorMap;
