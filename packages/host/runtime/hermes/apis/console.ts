// console: warnings and errors go to stderr, the rest to stdout.
import { native } from "../native.ts";

const isPlainKey = (key: string) => /^[A-Za-z_$][\w$]*$/.test(key);
function inspect(value: unknown, depth: number, seen: unknown[]): string {
  if (typeof value === "string") return seen.length || depth < 2 ? JSON.stringify(value) : value;
  if (typeof value === "bigint") return value + "n";
  if (Object.is(value, -0)) return "-0";
  if (typeof value === "function") return `[Function: ${value.name || "(anonymous)"}]`;
  if (typeof value !== "object" || value === null) return String(value);
  if (value instanceof Error) {
    const title = `${value.name}: ${value.message}`;
    const stack = String(value.stack ?? "");
    return stack.startsWith(title) || !stack ? stack || title : title + "\n" + stack;
  }
  if (value instanceof Date) return Number.isNaN(+value) ? "Invalid Date" : value.toISOString();
  if (value instanceof RegExp) return String(value);
  if (seen.includes(value)) return "[Circular]";
  const list = Array.isArray(value) || ArrayBuffer.isView(value);
  const name = value.constructor?.name ?? "";
  if (depth < 0) return list ? "[Array]" : `[${name || "Object"}]`;
  const inside = [...seen, value];
  const show = (item: unknown) => inspect(item, depth - 1, inside);
  let parts: string[];
  if (list) {
    const items = value as unknown as ArrayLike<unknown>;
    const length = items.length ?? 0;
    parts = Array.from({ length: Math.min(length, 100) }, (_, index) => show(items[index]));
    if (length > 100) parts.push(`... ${length - 100} more items`);
  } else if (value instanceof Map) {
    parts = [...value].map(([key, item]) => `${show(key)} => ${show(item)}`);
  } else if (value instanceof Set) {
    parts = [...value].map(show);
  } else {
    parts = Object.keys(value).map(
      (key) =>
        `${isPlainKey(key) ? key : JSON.stringify(key)}: ${show((value as Record<string, unknown>)[key])}`,
    );
  }
  const [open, close] = list ? "[]" : "{}";
  const prefix = name === "Object" || name === "Array" || !name ? "" : name + " ";
  if (!parts.length) return prefix + open + close;
  const line = `${prefix}${open} ${parts.join(", ")} ${close}`;
  return line.length <= 100
    ? line
    : `${prefix}${open}\n  ${parts.join(",\n").replaceAll("\n", "\n  ")}\n${close}`;
}
const show = (value: unknown) => inspect(value, 2, []);

export function format(args: readonly unknown[]): string {
  const rest = [...args];
  // A text alone stays as it is, with its percent signs.
  if (typeof rest[0] !== "string" || rest.length === 1) return rest.map(show).join(" ");
  const text = (rest.shift() as string).replace(/%[sdifjoOc%]/g, (code) => {
    if (code === "%%") return "%";
    if (!rest.length) return code;
    const value = rest.shift();
    if (code === "%s") return typeof value === "object" ? show(value) : String(value);
    if (code === "%d") return String(typeof value === "object" ? NaN : Number(value));
    if (code === "%i") return String(typeof value === "object" ? NaN : parseInt(String(value), 10));
    if (code === "%f") return String(parseFloat(String(value)));
    if (code === "%c") return "";
    return code === "%j" ? String(JSON.stringify(value)) : show(value);
  });
  return [text, ...rest.map(show)].join(" ");
}

let indent = "";
const write = (error: boolean, args: readonly unknown[]) =>
  native.print(error, indent + format(args).replaceAll("\n", "\n" + indent));
const out = (...args: unknown[]) => write(false, args);
const err = (...args: unknown[]) => write(true, args);
const counts = new Map<string, number>();
const clocks = new Map<string, number>();
const elapsed = (label: string) =>
  `[${(native.now() - (clocks.get(label) ?? 0)).toFixed(2)}ms] ${label}`;

export const console = {
  log: out,
  info: out,
  debug: out,
  dir: (value: unknown) => out(value),
  table: (value: unknown) => out(value),
  warn: err,
  error: err,
  trace: (...args: unknown[]) => err(...args, "\n" + String(new Error("Trace").stack)),
  assert(condition?: unknown, ...args: unknown[]) {
    if (!condition) err("Assertion failed", ...args);
  },
  group(...args: unknown[]) {
    if (args.length) out(...args);
    indent += "  ";
  },
  groupCollapsed(...args: unknown[]) {
    console.group(...args);
  },
  groupEnd() {
    indent = indent.slice(2);
  },
  count(label = "default") {
    counts.set(label, (counts.get(label) ?? 0) + 1);
    out(`${label}: ${counts.get(label)}`);
  },
  countReset(label = "default") {
    counts.delete(label);
  },
  time(label = "default") {
    clocks.set(label, native.now());
  },
  timeLog: (label = "default", ...args: unknown[]) => out(elapsed(label), ...args),
  timeEnd(label = "default") {
    out(elapsed(label));
    clocks.delete(label);
  },
  clear() {},
};
