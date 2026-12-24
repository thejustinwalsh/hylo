// Plays Match-3D through the window's input path: click Start, then steer each
// column with arrow keys and drop it.
import type { ScriptApi } from "../../../packages/bundler/src/script.ts";

export default async function ({ document, sleep, press, click }: ScriptApi) {
  await sleep(2500);
  await click(".m3d-btn");
  await sleep(1200);
  const state = () => (globalThis as any).__game()?.snapshot();
  if (!state()) throw new Error("The Start button did not start the game");
  // Space also restarts a finished game, so add up the games.
  const games = [{ score: 0, lines: 0 }];
  const record = () => {
    const { score, lines } = state();
    if (score < games.at(-1)!.score) games.push({ score, lines });
    else games[games.length - 1] = { score, lines };
  };
  const matched = () => games.some(({ lines }) => lines);
  const columns = [0, 1, 2, 3, 4, 5, 0, 2, 4, 1, 3, 5, 2, 0, 4, 3];
  // The pieces are random. If one pass makes no match, keep playing for two more.
  for (let drop = 0; drop < columns.length * (matched() ? 1 : 3); drop++) {
    const column = columns[drop % columns.length]!;
    for (let i = 0; i < 6; i++) {
      const at = state()?.falling?.x;
      if (at == null || at === column) break;
      void press(at > column ? "ArrowLeft" : "ArrowRight");
      await sleep(90);
    }
    void press("ArrowUp");
    await sleep(150);
    void press("Space");
    await sleep(650);
    record();
  }
  await sleep(800);
  record();
  if (!matched()) throw new Error("No match was made");
  return { games, hud: document.querySelector(".m3d-score-value")?.textContent };
}
