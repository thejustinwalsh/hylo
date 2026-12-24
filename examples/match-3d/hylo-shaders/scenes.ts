// Shows every scene and effect of the game once, so that a build can compile
// their shaders. `bun run hylo record examples/match-3d --scripts` runs it.
import type { ScriptApi } from "../../../packages/bundler/src/script.ts";

interface Game {
  readonly state: string;
  snapshot(): { lines: number; level: number; combo: number };
  readonly board: {
    grid: (number | null)[][];
    falling: { x: number; gems: number[] } | null;
    score: number;
    readonly landing: boolean;
  };
}

const WILD = 6;

export default async function ({ document, step, until, settle, press, click }: ScriptApi) {
  const game = () => (globalThis as unknown as { __game(): Game | null }).__game()!;
  const ready = () => until(() => game().board.falling && !game().board.landing);

  /** Set the bottom rows of the board, then drop a column of gems on it. */
  async function drop(gems: number[], x: number, ...bottom: (number | null)[][]) {
    await ready();
    const { board } = game();
    const empty = board.grid.length - bottom.length;
    board.grid = board.grid.map((row, y) => (y < empty ? row.map(() => null) : bottom[y - empty]!));
    board.falling!.gems = gems;
    board.falling!.x = x;
    await settle(200);
    await press("Space");
  }
  const matched = async (run: () => Promise<void>) => {
    const { lines } = game().snapshot();
    await run();
    await until(() => game().snapshot().lines > lines);
    await settle();
  };
  const _ = null;

  await step("menu", () => settle(1000));
  await step("start", async () => {
    await click(".m3d-btn");
    await until(() => game()?.state === "playing");
    await settle();
  });
  await step("every gem", async () => {
    await drop([0, 1, 2], 0);
    await drop([3, 4, 5], 5, [0, 1, 2, 3, 4, _]);
    await settle();
  });
  await step("match", () => matched(() => drop([1, 2, 0], 2, [0, 0, _, 3, 4, 5])));
  await step("wild match", () => matched(() => drop([1, 2, WILD], 2, [WILD, WILD, _, 3, 4, 5])));
  await step("cascade", () =>
    // The three 0s clear, and the 1 above them falls between two others.
    matched(() => drop([2, 1, 0], 2, [0, 0, _, 3, 4, 5])),
  );
  await step("level up", async () => {
    await ready();
    game().board.score = 790;
    await matched(() => drop([1, 2, 0], 2, [0, 0, _, 3, 4, 5]));
    await until(() => game().snapshot().level === 2);
  });
  await step("pause", async () => {
    await press("KeyP");
    await until(() => game().state === "paused");
    await settle();
    await press("KeyP");
    await until(() => game().state === "playing");
  });
  await step("game over", async () => {
    await ready();
    await press("Space");
    // Keep the board full, so that the next column has no room.
    await until(() => {
      const { board } = game();
      board.grid = board.grid.map((row, y) => row.map((_, x) => (x + y * 2) % 6));
      return game().state === "gameover";
    });
    await settle(1000);
    if (!document.querySelector(".m3d-btn")) throw new Error("There is no button to play again");
  });
}
