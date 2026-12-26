// Intl, and the methods that take a locale. Hermes has three classes of Intl, which ask the
// system: Foundation on Apple's, and Android's ICU. Here they follow the user's own language, also
// when the app is translated to none, and they are kept, because the system is slow to make one.
import { native } from "../native.ts";
import { pluralRules } from "./intl-plural.ts";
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

const kept = new Map<string, unknown>();
/**
 * What `make` gave for the same arguments before. A new formatter takes Android's system 0.6 ms,
 * and games make one for each text of a frame.
 */
function keep<T>(name: string, locales: unknown, options: unknown, make: () => T): T {
  // JSON shows only an object's own properties.
  if (options && Object.getPrototypeOf(options) !== Object.prototype) return make();
  let key = name;
  try {
    if (locales !== undefined || options !== undefined) key += JSON.stringify([locales, options]);
  } catch {
    return make();
  }
  let made = kept.get(key) as T | undefined;
  if (made === undefined) {
    made = make();
    if (kept.size >= 128) kept.clear();
    kept.set(key, made);
  }
  return made;
}
const systems = (name: Name, locales: unknown, options: unknown): Made =>
  keep("system " + name, locales, options, () => new own[name]!(locales, options));

const numbers = own.NumberFormat!;
const formatOf = Object.getOwnPropertyDescriptor(numbers.prototype, "format")!.get!;
const optionsOf = numbers.prototype.resolvedOptions as () => unknown;
/** Hermes' own NumberFormat, before the methods below replace its own. */
const system: System = {
  make: (locales, options) => systems("NumberFormat", locales, options),
  format: (of) => formatOf.call(of) as (value: number) => string,
  options: (of) => optionsOf.call(of) as Options,
};
/** The system's formatter of each object that the page has. Equal ones share it. */
const shared = new WeakMap<object, Made>();
for (const name of ["Collator", "DateTimeFormat"] as const) {
  const { prototype } = own[name]!;
  const of = (value: unknown): Made => {
    const made = shared.get(value as object);
    if (!made) throw new TypeError(`Not an Intl.${name}`);
    return made;
  };
  for (const key of Object.getOwnPropertyNames(prototype)) {
    const old = Object.getOwnPropertyDescriptor(prototype, key)!;
    if (key === "constructor") continue;
    if (old.get) {
      const get = old.get;
      Object.defineProperty(prototype, key, {
        ...old,
        get() {
          return get.call(of(this));
        },
      });
    } else if (typeof old.value === "function") {
      const method = old.value as (...args: unknown[]) => unknown;
      const value = {
        [key](this: unknown, ...args: unknown[]) {
          return method.apply(of(this), args);
        },
      }[key];
      Object.defineProperty(prototype, key, { ...old, value });
    }
  }
}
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
    const result = Object.create((new.target ?? wrapped).prototype) as Made;
    const inner = systems(name, withUser(locales), options);
    if (name === "NumberFormat") register(result, inner, options, system);
    else shared.set(result, inner);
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

// The other classes, such as ListFormat, are not here. Libraries test for them and do without,
// and the build names the scripts that use them.
const names: readonly Name[] = ["Collator", "DateTimeFormat", "NumberFormat"];
export const intl = {} as Record<string, new (locales?: Locales, options?: Options) => Made>;
const define = (name: string, value: unknown) =>
  Object.defineProperty(intl, name, { value, configurable: true, writable: true });
for (const name of names) define(name, wrap(name));
if (native.plural) define("PluralRules", pluralRules(intl.NumberFormat as never, withUser));
define("getCanonicalLocales", (own as unknown as Options).getCanonicalLocales);
Object.defineProperty(intl, Symbol.toStringTag, { value: "Intl", configurable: true });

/** A score is formatted in each frame, always in the same way. */
const formatter = (name: Name, locales: Locales, options: Options | undefined): Made =>
  keep(name, locales, options, () => new intl[name]!(locales, options));

const dateFields = ["weekday", "year", "month", "day"];
const timeFields = ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"];
/** What a date shows without options that say it. */
function dateMethod(fields: readonly string[], shown: Options) {
  const says = [...fields, "dateStyle", "timeStyle"];
  return function (this: Date, locales?: Locales, options?: Options): string {
    const time = Date.prototype.getTime.call(this);
    if (Number.isNaN(time)) return "Invalid Date";
    const said = options && says.some((name) => options[name] !== undefined);
    return formatter("DateTimeFormat", locales, said ? options : { ...options, ...shown }).format(time);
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
        return formatter("NumberFormat", locales, options).format(Number.prototype.valueOf.call(this));
      },
    },
  ],
  [
    BigInt.prototype,
    {
      toLocaleString(this: bigint, locales?: Locales, options?: Options) {
        return formatter("NumberFormat", locales, options).format(BigInt.prototype.valueOf.call(this));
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
        return formatter("Collator", locales, options).compare(text(this, "localeCompare"), String(other));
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
