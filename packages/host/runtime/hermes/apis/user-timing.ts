import { structuredClone } from "./clone.ts";
import { DOMException } from "./events.ts";

type EntryType = "mark" | "measure";
type Timestamp = number | string;
interface MeasureOptions {
  start?: Timestamp;
  end?: Timestamp;
  duration?: number;
  detail?: unknown;
}

interface EntryData {
  name: string;
  entryType: EntryType;
  startTime: number;
  duration: number;
  detail: unknown;
}

type Entry = Readonly<EntryData> & { toJSON(): Omit<EntryData, "detail"> };

function nonnegativeTime(value: number): number {
  const time = +value;
  if (!Number.isFinite(time) || time < 0)
    throw new TypeError("A User Timing timestamp must be finite and nonnegative");
  return time;
}

/** The mark and measure entries of one performance timeline. */
export function userTiming(now: () => number) {
  let entries: Entry[] = [];
  const record = (data: EntryData) => {
    const { name, entryType, startTime, duration } = data;
    const entry = Object.freeze({
      ...data,
      toJSON: () => ({ name, entryType, startTime, duration }),
    });
    entries.push(entry);
    return entry;
  };
  const timestamp = (value: Timestamp) => {
    if (typeof value === "number") return nonnegativeTime(value);
    const name = String(value);
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.entryType === "mark" && entry.name === name) return entry.startTime;
    }
    throw new DOMException(`No performance mark named "${name}"`, "SyntaxError");
  };
  const query = (name?: string, type?: string) =>
    entries
      .filter(
        (entry) =>
          (type === undefined || entry.entryType === type) &&
          (name === undefined || entry.name === name),
      )
      .sort((left, right) => left.startTime - right.startTime);
  const clear = (type: EntryType, name?: string) => {
    entries = entries.filter(
      (entry) => entry.entryType !== type || (name !== undefined && entry.name !== name),
    );
  };
  return {
    mark(name: string, options?: { startTime?: number; detail?: unknown } | null) {
      if (arguments.length === 0) throw new TypeError("mark needs a name");
      const start = options?.startTime;
      return record({
        name: String(name),
        entryType: "mark",
        startTime: start === undefined ? now() : nonnegativeTime(start),
        duration: 0,
        detail: structuredClone(options?.detail ?? null),
      });
    },
    measure(name: string, startOrOptions?: string | MeasureOptions | null, endMark?: string) {
      if (arguments.length === 0) throw new TypeError("measure needs a name");
      const measureName = String(name);
      const dictionary =
        startOrOptions !== null &&
        (typeof startOrOptions === "object" || typeof startOrOptions === "function");
      const { detail, duration, end, start } = dictionary ? startOrOptions : {};
      const hasOptions =
        start !== undefined || end !== undefined || duration !== undefined || detail !== undefined;
      if (
        hasOptions &&
        (endMark !== undefined ||
          (start === undefined && end === undefined) ||
          (start !== undefined && end !== undefined && duration !== undefined))
      )
        throw new TypeError("Specify a start or an end, and at most two timing options");

      // The end defaults to now. Resolve it before looking up the starting mark.
      let endTime: number;
      if (endMark !== undefined) endTime = timestamp(String(endMark));
      else if (end !== undefined) endTime = timestamp(end);
      else if (start !== undefined && duration !== undefined)
        endTime = timestamp(start) + nonnegativeTime(duration);
      else endTime = now();

      let startTime = 0;
      if (start !== undefined) startTime = timestamp(start);
      else if (end !== undefined && duration !== undefined)
        startTime = endTime - nonnegativeTime(duration);
      else if (!dictionary && startOrOptions != null) startTime = timestamp(String(startOrOptions));

      return record({
        name: measureName,
        entryType: "measure",
        startTime,
        duration: endTime - startTime,
        detail: structuredClone(detail ?? null),
      });
    },
    getEntries: () => query(),
    getEntriesByType(type: string) {
      if (arguments.length === 0) throw new TypeError("getEntriesByType needs a type");
      return query(undefined, String(type));
    },
    getEntriesByName(name: string, type?: string) {
      if (arguments.length === 0) throw new TypeError("getEntriesByName needs a name");
      return query(String(name), type === undefined ? undefined : String(type));
    },
    clearMarks: (name?: string) => clear("mark", name === undefined ? undefined : String(name)),
    clearMeasures: (name?: string) =>
      clear("measure", name === undefined ? undefined : String(name)),
  };
}
