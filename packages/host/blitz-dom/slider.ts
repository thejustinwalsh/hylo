// The numbers of `<input type="range">`, `<progress>` and `<meter>`. Blitz knows neither;
// native-css.mjs draws both from their attributes.
interface Attributes {
  getAttribute(name: string): string | null;
}

function read(element: Attributes, name: string): number | undefined {
  const text = element.getAttribute(name)?.trim();
  const value = text ? Number(text) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

/** `start` is the value that the page's HTML gave the slider. */
export function sliderOf(element: Attributes, start: string | null) {
  const min = read(element, "min") ?? 0;
  const max = Math.max(min, read(element, "max") ?? 100);
  const any = /^any$/i.test(element.getAttribute("step") ?? "");
  const given = read(element, "step") ?? 1;
  const step = any ? 0 : given > 0 ? given : 1;
  const base = read(element, "min") ?? (Number(start) || 0);
  /** The nearest value that the slider can have. */
  const fit = (value: number): number => {
    const inside = Math.min(max, Math.max(min, value));
    if (!step) return inside;
    let steps = Math.round((inside - base) / step);
    if (base + steps * step > max) steps--;
    if (base + steps * step < min) steps++;
    return Number((base + steps * step).toFixed(10));
  };
  const middle = min + (max - min) / 2;
  const small = step || (max - min) / 100;
  const page = Math.max(small, (max - min) / 10);
  return {
    min,
    max,
    parse: (text: unknown) => {
      const value = String(text ?? "").trim();
      return fit(value && Number.isFinite(Number(value)) ? Number(value) : middle);
    },
    fit,
    /** The value after a key, or undefined for a key that does not move the slider. */
    after: (key: string, value: number): number | undefined => {
      const change = {
        ArrowRight: small,
        ArrowUp: small,
        ArrowLeft: -small,
        ArrowDown: -small,
        PageUp: page,
        PageDown: -page,
        Home: -Infinity,
        End: Infinity,
      }[key];
      return change === undefined ? undefined : fit(value + change);
    },
  };
}

/** Its numbers, and whether the value is good (1), fair (2) or poor (3). */
export function meterOf(element: Attributes) {
  const within = (value: number, low: number, high: number) =>
    Math.min(high, Math.max(low, value));
  const min = read(element, "min") ?? 0;
  const max = Math.max(min, read(element, "max") ?? 1);
  const value = within(read(element, "value") ?? 0, min, max);
  const low = within(read(element, "low") ?? min, min, max);
  const high = within(read(element, "high") ?? max, low, max);
  const optimum = within(read(element, "optimum") ?? (min + max) / 2, min, max);
  let level = value < low || value > high ? 2 : 1;
  if (optimum < low) level = value <= low ? 1 : value <= high ? 2 : 3;
  if (optimum > high) level = value >= high ? 1 : value >= low ? 2 : 3;
  return { min, max, value, low, high, optimum, level };
}

export function progressOf(element: Attributes) {
  const limit = read(element, "max") ?? 1;
  const max = limit > 0 ? limit : 1;
  const given = element.getAttribute("value") !== null;
  const value = Math.min(max, Math.max(0, read(element, "value") ?? 0));
  return { max, value, position: given ? value / max : -1 };
}
