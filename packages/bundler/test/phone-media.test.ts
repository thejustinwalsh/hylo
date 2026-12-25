import { expect, test, vi } from "vitest";
import { createMatchMedia, matches } from "../../host/runtime/hermes/phone/media.ts";

// media.ts takes its event targets from the page's APIs, which only the app has.
vi.mock("ubrowser/core", () => ({
  makeEventTarget() {
    const target = new EventTarget();
    return {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
  },
}));
const page = { innerWidth: 400, innerHeight: 800, devicePixelRatio: 3 };

test("the engine answers what is not about the finger or the window", () => {
  const asked: string[] = [];
  const engine = (feature: string) => asked.push(feature) > 0;
  expect(matches("(prefers-color-scheme: dark)", page, "standalone", engine)).toBe(true);
  expect(matches("(pointer: fine), (any-hover: hover)", page, "standalone", engine)).toBe(false);
  expect(matches("(display-mode: browser)", page, "standalone", engine)).toBe(false);
  expect(matches("(min-width: 300px) and (pointer: coarse)", page, "standalone", engine)).toBe(
    true,
  );
  expect(asked).toEqual(["(prefers-color-scheme: dark)"]);
});
test("a list hears when the system's colors change", () => {
  let dark = false;
  const { matchMedia, resized } = createMatchMedia(page, "standalone", () => dark);
  const list = matchMedia("(prefers-color-scheme: dark)");
  const heard: boolean[] = [];
  list.addEventListener("change", () => heard.push(list.matches));
  resized();
  dark = true;
  resized();
  resized();
  expect(heard).toEqual([true]);
});
