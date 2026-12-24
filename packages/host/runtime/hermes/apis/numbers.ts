// Number.prototype.toLocaleString in the user's format. Hermes ignores both of
// its arguments and gives no separators.
import { console } from "./console.ts";
import { native } from "../native.ts";

interface Options {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  useGrouping?: boolean;
  style?: string;
}
const known = ["minimumFractionDigits", "maximumFractionDigits", "useGrouping", "style"];
const digits = (value: unknown, name: string): number => {
  const count = Math.floor(Number(value));
  if (!(count >= 0 && count <= 100)) throw new RangeError(`${name} is out of range`);
  return count;
};
const text = new Map<string, string>();
let warned = false;

export function toLocaleString(this: unknown, locales?: unknown, options: Options = {}): string {
  const value = Number.prototype.valueOf.call(this);
  for (const name of Object.keys(options))
    if (
      options[name as keyof Options] !== undefined &&
      (!known.includes(name) || (name === "style" && options.style !== "decimal"))
    )
      throw new TypeError(
        `toLocaleString: Hylo on Hermes has no ${name} option. Format the text in the program.`,
      );
  const wanted = Array.isArray(locales) ? locales[0] : locales;
  if (wanted !== undefined && wanted !== native.locale() && !warned) {
    warned = true;
    console.warn(
      `toLocaleString: Hylo on Hermes formats numbers for ${native.locale()}, not for ${String(wanted)}`,
    );
  }
  if (Number.isNaN(value)) return "NaN";
  const least = options.minimumFractionDigits;
  const most = options.maximumFractionDigits;
  const from = digits(least ?? Math.min(0, Number(most ?? 0)), "minimumFractionDigits");
  const to = digits(most ?? Math.max(3, from), "maximumFractionDigits");
  if (from > to) throw new RangeError("maximumFractionDigits is out of range");
  const grouping = options.useGrouping !== false;
  // A score is formatted in each frame, and a formatter of the system is slow to make.
  const key = `${Object.is(value, -0) ? "-0" : value} ${from} ${to} ${grouping}`;
  let result = text.get(key);
  if (result === undefined) {
    if (text.size >= 256) text.clear();
    text.set(key, (result = native.formatNumber(value, from, to, grouping)));
  }
  return result;
}
