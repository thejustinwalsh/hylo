// play-touch.ts <seconds>: plays match-3d in the running play app with the
// system's touches (adb shell input). It reads the board and finds the best place
// for each column. It fails when no match happened. In the simulator, with
// HYLO_TOUCHES and HYLO_OUTPUT from ios-touch.sh, the touches are those of a UI test.
import { appendFileSync, readFileSync } from "node:fs";
const seconds = Number(process.argv[2] ?? 25);
const adb =
  (process.env.ANDROID_HOME ?? process.env.HOME + "/Library/Android/sdk") + "/platform-tools/adb";
const shell = (command: string) => Bun.spawnSync([adb, "shell", command]).stdout.toString().trim();
type Grid = (number | null)[][];
interface State {
  page: [number, number, number];
  start: [number, number] | null;
  left: [number, number];
  right: [number, number];
  rotate: [number, number];
  drop: [number, number];
  cols: number;
  rows: number;
  grid?: Grid;
  falling?: { x: number; y: number; gems: number[] };
  score: number;
  lines: number;
  over: boolean;
}
const { HYLO_TOUCHES: touchFile, HYLO_OUTPUT: outputFile } = process.env;
const read = (): State | undefined => {
  const output = outputFile
    ? readFileSync(outputFile, "utf8").slice(-20000)
    : shell("run-as dev.hylo.hermes.test tail -n 12 files/output.txt");
  const line = output
    .split("\n")
    .filter((text) => text.startsWith("STATE ") && text.trimEnd().endsWith("}"))
    .at(-1);
  return line ? JSON.parse(line.slice(6)) : undefined;
};
const [, screenHeight] = touchFile
  ? [0, 0]
  : (/(\d+)x(\d+)\s*$/.exec(shell("wm size"))!.slice(1).map(Number) as [number, number]);
/** Does the lines of a UI test, or shell commands with a pause between them. */
let sent = 0;
const perform = async (steps: string[]) => {
  if (!touchFile) return void shell(steps.join("; sleep 0.08; "));
  appendFileSync(touchFile, steps.map((step) => step + "\n").join(""));
  sent += steps.length;
  const done = () => {
    try {
      return Number(readFileSync(touchFile + ".done", "utf8"));
    } catch {
      return 0;
    }
  };
  for (const start = Date.now(); done() < sent && Date.now() - start < 10000; ) await Bun.sleep(20);
};

/** How many gems go away, with what falls after. */
function clears(grid: Grid, rows: number, cols: number): number {
  let total = 0;
  for (;;) {
    const gone = new Set<number>();
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++)
        for (const [dx, dy] of [
          [1, 0],
          [0, 1],
          [1, 1],
          [1, -1],
        ] as const) {
          const at = [0, 1, 2].map((i) => [x + i * dx, y + i * dy] as const);
          const color = grid[y]![x];
          if (color != null && at.every(([i, j]) => grid[j]?.[i] === color))
            for (const [i, j] of at) gone.add(j * cols + i);
        }
    if (!gone.size) return total;
    total += gone.size;
    for (let x = 0; x < cols; x++) {
      const kept = [];
      for (let y = 0; y < rows; y++)
        if (!gone.has(y * cols + x) && grid[y]![x] != null) kept.push(grid[y]![x]!);
      for (let y = 0; y < rows; y++) grid[y]![x] = kept[y - (rows - kept.length)] ?? null;
    }
  }
}
function best({ grid, falling, rows, cols }: State) {
  let choice = { score: -Infinity, x: falling!.x, turns: 0 };
  for (let turns = 0; turns < 3; turns++)
    for (let x = 0; x < cols; x++) {
      let [a, b, c] = falling!.gems as [number, number, number];
      for (let i = 0; i < turns; i++) [a, b, c] = [c, a, b];
      const next = grid!.map((row) => [...row]);
      let floor = rows;
      while (floor > 0 && next[floor - 1]![x] != null) floor--;
      if (floor < 3) continue;
      [next[floor - 3]![x], next[floor - 2]![x], next[floor - 1]![x]] = [a, b, c];
      const cleared = clears(next, rows, cols);
      // Without a match, the lowest place, and neighbours of the same colour.
      let pairs = 0;
      for (let y = 0; y < rows; y++)
        for (let i = 0; i < cols; i++)
          for (const [dx, dy] of [
            [1, 0],
            [0, 1],
            [1, 1],
            [1, -1],
          ] as const)
            if (next[y]![i] != null && next[y + dy]?.[i + dx] === next[y]![i]) pairs++;
      const high = Math.max(0, 9 - floor);
      const score =
        cleared * 20 +
        pairs * 2 +
        floor * 1.5 -
        Math.abs(x - falling!.x) * 0.1 -
        turns * 0.1 -
        high * high * 3;
      if (score > choice.score) choice = { score, x, turns };
    }
  return choice;
}

const end = Date.now() + seconds * 1000;
let state: State | undefined;
let touches = 0;
// A lost game starts again from 0.
let [matches, score] = [0, 0];
while (Date.now() < end) {
  state = read() ?? state;
  if (!state) continue;
  const { page } = state;
  [matches, score] = [Math.max(matches, state.lines ?? 0), Math.max(score, state.score ?? 0)];
  // The page ends at the bottom of the screen. Above it there is at most a cutout.
  const top = screenHeight - page[1] * page[2];
  const tap = ([x, y]: [number, number]) => {
    touches++;
    if (touchFile) return `tap ${x / page[0]} ${y / page[1]}`;
    return `input tap ${Math.round(x * page[2])} ${Math.round(top + y * page[2])}`;
  };
  if (state.start) {
    await perform([tap(state.start)]);
    await Bun.sleep(700);
  } else if (state.falling && state.grid && state.left) {
    const { x, turns } = best(state);
    const side = x < state.falling.x ? state.left : state.right;
    const steps = [
      ...Array.from({ length: turns }, () => tap(state!.rotate)),
      ...Array.from({ length: Math.abs(x - state.falling.x) }, () => tap(side)),
      tap(state.drop),
    ];
    await perform(steps);
    await Bun.sleep(900);
  }
}
console.log(`${touches} touches, ${matches} matches, score ${score}`);
if (!matches) process.exit(1);
export {};
