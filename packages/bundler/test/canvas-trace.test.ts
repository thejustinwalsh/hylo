import { expect, test } from "vitest";
import { createCanvasTracer } from "../../host/blitz-dom/canvas-trace.mjs";

/** Text that is wider in a larger font, as a browser's context measures it. */
function context() {
  let font = "10px a";
  const stack: string[] = [];
  return {
    get font() {
      return font;
    },
    set font(value) {
      font = value;
    },
    save: () => void stack.push(font),
    restore: () => void (font = stack.pop() ?? font),
    measureText: (text: string) => ({ width: text.length * parseFloat(font), other: {} }),
    fillText() {},
  };
}
type Context = ReturnType<typeof context>;
const canvas = () => ({ width: 64, height: 32 });

/** Places text by its own width, in two fonts. */
function draw(c: Context) {
  c.font = "20px a";
  c.save();
  c.font = "30px a";
  const large = c.measureText("ab").width;
  c.restore();
  const small = c.measureText("ab").width;
  (c.fillText as (...args: unknown[]) => void)("ab", large, small);
  return [large, small, c.font];
}

test("a host without a 2D renderer repeats the build's measurements and finds its drawing", () => {
  const build = createCanvasTracer();
  const drawn = canvas();
  expect(draw(build.trace(drawn, context()) as Context)).toEqual([60, 40, "20px a"]);

  const saved = JSON.parse(JSON.stringify(build.measurements));
  const host = createCanvasTracer((id) => saved[id]);
  const recorded = canvas();
  expect(draw(host.trace(recorded) as Context)).toEqual([60, 40, "20px a"]);
  expect(host.key(recorded)).toBe(build.key(drawn));
});

test("text that the build did not see is named in the error", () => {
  const host = createCanvasTracer(() => undefined);
  const c = host.trace(canvas()) as Context;
  c.font = "12px a";
  expect(() => c.measureText("Lap 3")).toThrow(/did not measure.*"Lap 3" in 12px a/);
});
