// Intl, and the methods that take a locale. Hermes has three classes of Intl, which ask the
// system: Foundation on Apple's, and Android's ICU. Here they follow the user's own language, also
// when the app is translated to none, and they are kept, because the system is slow to make one.
import { native } from "../native.ts";
import { inOrder, numberMethods, register, type Options, type System } from "./intl-numbers.ts";

type Name = "Collator" | "DateTimeFormat" | "NumberFormat";
type Locales = string | readonly string[] | undefined;
type Made = Intl.Collator & Intl.DateTimeFormat & Intl.NumberFormat;

const own = globalThis.Intl as unknown as Record<string, new (...args: unknown[]) => Made>;
const user = native.locale();

/** The locales that a call names, and then the user's. */
function withUser(locales: Locales): readonly string[] {
  if (locales === undefined) return [user];
  if (typeof locales === "string") return [locales, user];
  // Hermes refuses what is no list.
  return Array.isArray(locales) ? [...(locales as string[]), user] : locales;
}

const numbers = own.NumberFormat!;
const formatOf = Object.getOwnPropertyDescriptor(numbers.prototype, "format")!.get!;
const optionsOf = numbers.prototype.resolvedOptions as () => unknown;
/** Hermes' own NumberFormat, before the methods below replace its own. */
const system: System = {
  make: (locales, options) => new numbers(locales, options),
  format: (of) => formatOf.call(of) as (value: number) => string,
  options: (of) => optionsOf.call(of) as Options,
};
const dateOrder = [
  "locale",
  "calendar",
  "numberingSystem",
  "timeZone",
  "hourCycle",
  "hour12",
  "weekday",
  "era",
  "year",
  "month",
  "day",
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits",
  "timeZoneName",
  "dateStyle",
  "timeStyle",
];
const collatorOrder = [
  "locale",
  "usage",
  "sensitivity",
  "ignorePunctuation",
  "collation",
  "numeric",
  "caseFirst",
];
function sortOptions(name: Name, names: readonly string[], more: Options): void {
  const { prototype } = own[name]!;
  const inner = prototype.resolvedOptions as () => unknown;
  Object.defineProperty(prototype, "resolvedOptions", {
    configurable: true,
    writable: true,
    value(this: unknown) {
      return inOrder({ ...more, ...(inner.call(this) as Options) }, names);
    },
  });
}
sortOptions("DateTimeFormat", dateOrder, { numberingSystem: "latn" });
sortOptions("Collator", collatorOrder, {});
Object.defineProperties(numbers.prototype, numberMethods);

/** Apple's system can give two texts side by side. */
const dateParts = own.DateTimeFormat!.prototype.formatToParts as (
  value?: unknown,
) => Intl.DateTimeFormatPart[];
Object.defineProperty(own.DateTimeFormat!.prototype, "formatToParts", {
  configurable: true,
  writable: true,
  value(this: unknown, value?: unknown) {
    const result: Intl.DateTimeFormatPart[] = [];
    for (const part of dateParts.call(this, value)) {
      const last = result.at(-1);
      if (last?.type === "literal" && part.type === "literal") last.value += part.value;
      else result.push(part);
    }
    return result;
  },
});

function wrap(name: Name): unknown {
  const type = own[name]!;
  function made(this: unknown, locales?: Locales, options?: Options) {
    const result = Reflect.construct(type, [withUser(locales), options], new.target ?? wrapped);
    if (name === "NumberFormat") register(result as Intl.NumberFormat, options, system);
    return result;
  }
  const wrapped = made as unknown as { prototype: object };
  Object.defineProperty(wrapped, "name", { value: name, configurable: true });
  Object.defineProperty(wrapped, "length", { value: 0, configurable: true });
  Object.defineProperty(wrapped, "prototype", { value: type.prototype, writable: false });
  Object.defineProperty(type.prototype, "constructor", {
    value: wrapped,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(wrapped, "supportedLocalesOf", {
    value: (type as unknown as Options).supportedLocalesOf,
    configurable: true,
    writable: true,
  });
  return wrapped;
}

// The other classes, such as PluralRules, are not here. Libraries test for them and do without,
// and the build names the scripts that use them.
const names: readonly Name[] = ["Collator", "DateTimeFormat", "NumberFormat"];
export const intl = {} as Record<string, new (locales?: Locales, options?: Options) => Made>;
const define = (name: string, value: unknown) =>
  Object.defineProperty(intl, name, { value, configurable: true, writable: true });
for (const name of names) define(name, wrap(name));
define("getCanonicalLocales", (own as unknown as Options).getCanonicalLocales);
Object.defineProperty(intl, Symbol.toStringTag, { value: "Intl", configurable: true });

const kept = new Map<string, Made>();
/** A score is formatted in each frame, always in the same way. */
function keep(name: Name, locales: Locales, options: Options | undefined): Made {
  const key =
    locales === undefined && options === undefined
      ? name
      : name + JSON.stringify([locales, options]);
  let made = kept.get(key);
  if (!made) {
    made = new intl[name]!(locales, options);
    if (kept.size >= 64) kept.clear();
    kept.set(key, made);
  }
  return made;
}

const dateFields = ["weekday", "year", "month", "day"];
const timeFields = ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"];
/** What a date shows without options that say it. */
function dateMethod(fields: readonly string[], shown: Options) {
  const says = [...fields, "dateStyle", "timeStyle"];
  return function (this: Date, locales?: Locales, options?: Options): string {
    const time = Date.prototype.getTime.call(this);
    if (Number.isNaN(time)) return "Invalid Date";
    const said = options && says.some((name) => options[name] !== undefined);
    return keep("DateTimeFormat", locales, said ? options : { ...options, ...shown }).format(time);
  };
}
const date = { year: "numeric", month: "numeric", day: "numeric" };
const time = { hour: "numeric", minute: "numeric", second: "numeric" };
const both = [...dateFields, ...timeFields];
const text = (value: unknown, method: string): string => {
  if (value === null || value === undefined)
    throw new TypeError(`String.prototype.${method} called on ${String(value)}`);
  return String(value);
};
const upper = String.prototype.toLocaleUpperCase;
const lower = String.prototype.toLocaleLowerCase;

const methods: readonly (readonly [object, Record<string, (...args: never[]) => unknown>])[] = [
  [
    Number.prototype,
    {
      toLocaleString(this: number, locales?: Locales, options?: Options) {
        return keep("NumberFormat", locales, options).format(Number.prototype.valueOf.call(this));
      },
    },
  ],
  [
    BigInt.prototype,
    {
      toLocaleString(this: bigint, locales?: Locales, options?: Options) {
        return keep("NumberFormat", locales, options).format(BigInt.prototype.valueOf.call(this));
      },
    },
  ],
  [
    Date.prototype,
    {
      toLocaleString: dateMethod(both, { ...date, ...time }),
      toLocaleDateString: dateMethod(dateFields, date),
      toLocaleTimeString: dateMethod(timeFields, time),
    },
  ],
  [
    String.prototype,
    {
      localeCompare(this: string, other: unknown, locales?: Locales, options?: Options) {
        return keep("Collator", locales, options).compare(text(this, "localeCompare"), String(other));
      },
      toLocaleUpperCase(this: string, locales?: Locales) {
        return upper.call(this, withUser(locales) as string[]);
      },
      toLocaleLowerCase(this: string, locales?: Locales) {
        return lower.call(this, withUser(locales) as string[]);
      },
    },
  ],
];
for (const [prototype, each] of methods)
  for (const [name, value] of Object.entries(each))
    Object.defineProperty(prototype, name, { value, configurable: true, writable: true });
