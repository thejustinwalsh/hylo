import { expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ now: 0, turn: (): number => -1 }));
vi.mock("../../host/runtime/hermes/native.ts", () => ({
  native: { now: () => clock.now },
  setTurn: (turn: () => number) => (clock.turn = turn),
}));
vi.mock("../../host/runtime/hermes/apis/report.ts", () => ({ reportUncaught: vi.fn() }));

it("starts everything that waits for the display in the same frame", async () => {
  const { paceFrames, setImmediate } = await import("../../host/runtime/hermes/apis/timers.ts");
  // A display that shows a frame every 16 ms. A frame's first caller takes the tick.
  let shown = 0;
  paceFrames(() => {
    const wait = shown + 16 - clock.now;
    if (wait > 0) return wait;
    shown = clock.now;
    return 0;
  });
  const ran: string[] = [];
  const loading = () => {
    ran.push(`loading ${clock.now}`);
    setImmediate(loading);
  };
  setImmediate(loading);
  setImmediate(() => ran.push(`work ${clock.now}`));
  for (let turns = 0; turns < 20 && clock.now < 40; turns++) clock.now += clock.turn();
  expect(ran).toEqual(["loading 16", "work 16", "loading 32"]);
});
