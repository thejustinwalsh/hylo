// Drives the test game: waits for frames, checks a rendered pixel, presses
// Space and checks that the game, the pixel and the page's text all changed.
interface Game {
  score: number;
  frames: number;
  pixel: [number, number, number] | null;
  online(): Promise<unknown>;
}
interface Api {
  document: Document;
  until(condition: () => unknown, timeout?: number): Promise<void>;
  press(key: string, ms?: number): Promise<void>;
  step<T>(name: string, run: () => T | Promise<T>): Promise<T>;
}

// The backdrop is green (0x33aa66) and then pink (0xaa3366). The copy of the
// frame may be in linear or sRGB values, so only compare the channels.
const green = (pixel: number[] | null) =>
  !!pixel && pixel[1]! > pixel[0]! + 20 && pixel[1]! > pixel[2]!;
const pink = (pixel: number[] | null) =>
  !!pixel && pixel[0]! > pixel[1]! + 20 && pixel[0]! > pixel[2]!;

export default async function ({ document, until, press, step }: Api) {
  const game = () => (globalThis as unknown as { __game: Game }).__game;
  await step("first frames", () => until(() => game()?.frames > 20, 30_000));
  await step("green backdrop", () => until(() => green(game().pixel), 15_000));
  const before = game().pixel;
  await step("press Space", async () => {
    await press("Space", 50);
    await until(() => game().score === 1);
    await until(() => pink(game().pixel), 15_000);
  });
  const text = document.querySelector("#score")?.textContent;
  if (text !== "1") throw new Error("The page shows the score " + text);
  // Only run.mjs has the server, and it checks the answers.
  const online = await step("the game's server", () => game().online());
  return { before, after: game().pixel, score: game().score, frames: game().frames, text, online };
}
