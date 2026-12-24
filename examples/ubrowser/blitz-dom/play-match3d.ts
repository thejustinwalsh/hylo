// Plays Match-3D through the window's input path: click Start, then steer each
// column with arrow keys and drop it.
const [RIGHT, LEFT, UP, SPACE] = [79, 80, 82, 44];
export default async function ({ document, sleep, press, point }: any) {
  await sleep(2500);
  const button = document.querySelector(".m3d-btn").getBoundingClientRect();
  const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
  point(x, y);
  await sleep(400);
  point(x, y, 1);
  await sleep(120);
  point(x, y);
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
      press(at > column ? LEFT : RIGHT);
      await sleep(90);
    }
    press(UP);
    await sleep(150);
    press(SPACE);
    await sleep(650);
    record();
  }
  await sleep(800);
  record();
  if (!matched()) throw new Error("No match was made");
  return { games, hud: document.querySelector(".m3d-score-value").textContent };
}
