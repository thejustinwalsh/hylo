import { expect, it } from "vitest";
import { createScriptApi, scancode, type ScriptHost } from "../src/script.ts";

function setup() {
  const log: unknown[][] = [];
  let pipelines = 0;
  const button = { getBoundingClientRect: () => ({ x: 10, y: 20, width: 100, height: 40 }) };
  const host = {
    document: { querySelector: (selector: string) => (selector === "#go" ? button : null) },
    key: (...values: unknown[]) => void log.push(["key", ...values]),
    type: () => {},
    point: (...values: unknown[]) => void log.push(["point", ...values]),
    pipelines: () => pipelines,
  } as unknown as ScriptHost;
  return { ...createScriptApi(host), log, create: (count = 1) => void (pipelines += count) };
}

it("maps key names to scancodes", () => {
  expect(["KeyA", "KeyZ", "Digit1", "Digit9", "Digit0", "Space", "ArrowUp"].map(scancode)).toEqual([
    4, 29, 30, 38, 39, 44, 82,
  ]);
  expect(() => scancode("toString")).toThrow("cannot press");
});

it("reports what each step added, also for nested steps", async () => {
  const { api, steps, create } = setup();
  const value = await api.step("level 1", async () => {
    create(2);
    await api.step("boss", () => create(3));
    return "done";
  });
  expect(value).toBe("done");
  expect(steps.map(({ name, pipelines }) => [name, pipelines])).toEqual([
    ["level 1 > boss", 3],
    ["level 1", 5],
  ]);
});

it("names the step that failed", async () => {
  const { api, steps } = setup();
  const run = api.step("level 1", () => api.step("load", () => api.until(() => false, 20)));
  await expect(run).rejects.toThrow('Step "level 1 > load" failed: Nothing happened within 20 ms');
  expect(steps).toHaveLength(2);
  // A later step starts with a clean name.
  await api.step("level 2", () => {});
  expect(steps.at(-1)!.name).toBe("level 2");
});

it("settles after the last pipeline", async () => {
  const { api, create } = setup();
  const started = performance.now();
  setTimeout(create, 60);
  await api.settle(100);
  expect(performance.now() - started).toBeGreaterThanOrEqual(140);
});

it("clicks the middle of an element and presses keys", async () => {
  const { api, log } = setup();
  await api.click("#go");
  await api.press("Space");
  expect(log).toEqual([
    ["point", 60, 40, 0],
    ["point", 60, 40, 1],
    ["point", 60, 40, 0],
    ["key", 44, true],
    ["key", 44, false],
  ]);
  await expect(api.click("#none")).rejects.toThrow("There is no element #none");
});
