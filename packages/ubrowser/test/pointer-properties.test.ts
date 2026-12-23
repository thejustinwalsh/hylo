import fc from "fast-check";
import { expect, test } from "vitest";
import { pointerFromState, type PointerSink } from "ubrowser";

test("a state-only host can reuse its snapshot across pointer moves and button chords", () => {
  const sample = fc.record({
    clientX: fc.integer({ min: -8, max: 8 }),
    clientY: fc.integer({ min: -8, max: 8 }),
    buttons: fc.integer({ min: 0, max: 31 }),
  });
  fc.assert(
    fc.property(fc.array(sample, { minLength: 2, maxLength: 20 }), (samples) => {
      const shared = { clientX: 0, clientY: 0, buttons: 0 };
      const feed = pointerFromState(() => shared);
      let last: typeof shared | undefined;
      for (const frame of samples) {
        Object.assign(shared, frame);
        const moves: number[][] = [];
        const presses: number[] = [];
        const releases: number[] = [];
        const sink: PointerSink = {
          move: (e) => moves.push([e.clientX, e.clientY, e.buttons]),
          down: (e) => presses.push(e.button),
          up: (e) => releases.push(e.button),
          cancel: () => {
            throw new Error("Unexpected cancel");
          },
          wheel: () => {
            throw new Error("Unexpected wheel");
          },
        };
        feed.drain(sink);
        const moved = last && (frame.clientX !== last.clientX || frame.clientY !== last.clientY);
        expect(moves).toEqual(moved ? [[frame.clientX, frame.clientY, frame.buttons]] : []);
        const before = last?.buttons ?? frame.buttons;
        // MouseEvent.buttons assigns mask 4 to middle (button 1) and 2 to secondary (button 2).
        const masks = [1, 4, 2, 8, 16];
        const changes = (from: number, to: number) =>
          masks.flatMap((mask, button) => (to & mask && !(from & mask) ? [button] : []));
        expect(presses).toEqual(changes(before, frame.buttons));
        expect(releases).toEqual(changes(frame.buttons, before));
        last = frame;
      }
    }),
    { seed: 20261223, numRuns: 100 },
  );
});
