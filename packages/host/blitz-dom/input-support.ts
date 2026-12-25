// Runs input-cases.mjs in Chrome and in the native document, and compares the results.
import { eventClasses } from "./browser-state.ts";
import { DomDocument } from "./dom.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
// @ts-expect-error the cases are plain JavaScript, which Node also runs
import { cases, code, page, setup } from "./input-cases.mjs";

type Step = { key?: string; click?: string; button?: number; drag?: string; at?: number[]; run?: string; frame?: boolean };
const chrome = Bun.spawnSync(["node", new URL("input-browser.mjs", import.meta.url).pathname], {
  stderr: "inherit",
});
const expected = JSON.parse(chrome.stdout.toString()) as string[][];
Object.assign(globalThis, eventClasses);
const mac = process.platform === "darwin";
const only = Bun.argv[2];

function press(document: DomDocument, name: string) {
  const parts = name === "+" ? ["+"] : name.split("+");
  const last = parts.at(-1)!;
  const held = parts
    .slice(0, -1)
    .map((key) => (key === "ControlOrMeta" ? (mac ? "Meta" : "Control") : key));
  const flags = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  const flag = { Shift: "shiftKey", Control: "ctrlKey", Alt: "altKey", Meta: "metaKey" } as const;
  const send = (down: boolean, key: string, code: string) =>
    document.keyInput(down, { key, code, repeat: false, ...flags });
  for (const key of held) {
    flags[flag[key as keyof typeof flag]] = true;
    send(true, key, key + "Left");
  }
  const code = /^[a-z]$/i.test(last)
    ? "Key" + last.toUpperCase()
    : /^\d$/.test(last)
      ? "Digit" + last
      : ({ "!": "Digit1", "-": "Minus" }[last] ?? last);
  const key = last === "Space" ? " " : last;
  send(true, key, code);
  send(false, key, code);
  for (const key of held.reverse()) {
    flags[flag[key as keyof typeof flag]] = false;
    send(false, key, key + "Left");
  }
}

function play(document: DomDocument, steps: Step[]): string[] {
  const evaluate = (source: string) => new Function("document", source)(document) as unknown;
  evaluate(setup);
  const results: unknown[] = [];
  const buttons = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  for (const step of steps) {
    if (step.key) press(document, step.key);
    else if (step.frame) document.flush();
    else if (step.click) {
      const { left, top } = document.getElementById(step.click)!.getBoundingClientRect();
      const at = { clientX: left + 6, clientY: top + 8, ...buttons };
      document.pointerInput("move", { ...at, button: -1, buttons: 0 });
      const button = step.button ?? 0;
      document.pointerInput("down", { ...at, button, buttons: button === 2 ? 2 : 1 });
      document.pointerInput("up", { ...at, button, buttons: 0 });
    } else if (step.drag) {
      const { left, top } = document.getElementById(step.drag)!.getBoundingClientRect();
      const [from, ...to] = step.at!.map((x) => ({ clientX: left + x, clientY: top + 8, ...buttons }));
      document.pointerInput("move", { ...from!, button: -1, buttons: 0 });
      document.pointerInput("down", { ...from!, button: 0, buttons: 1 });
      for (const at of to) document.pointerInput("move", { ...at, button: -1, buttons: 1 });
      document.pointerInput("up", { ...(to.at(-1) ?? from!), button: 0, buttons: 0 });
    } else results.push(evaluate(code(step.run!)) ?? null);
  }
  const { eventLog } = globalThis as unknown as { eventLog: string[] };
  return [...eventLog, ...results.map((value) => JSON.stringify(value))];
}

const native = (page as string).replace(
  /(<style>)([^]*?)<\/style>/,
  (_, open, css) => `${open}${transformNativeCss(css).css}</style>`,
);
let failed = 0;
for (const [index, [name, steps]] of (cases as [string, Step[]][]).entries()) {
  if (only && name !== only) continue;
  const document = new DomDocument(native, { pixelWidth: 400, pixelHeight: 500, scale: 1 });
  // As `getContext("webgpu")` does.
  for (const canvas of document.querySelectorAll("canvas")) document.cutout(canvas);
  let result: string[];
  try {
    result = play(document, steps);
  } catch (error) {
    result = [Bun.inspect(error)];
  }
  document.close();
  if (JSON.stringify(result) === JSON.stringify(expected[index])) continue;
  failed++;
  console.error(`${name}\n  Chrome: ${expected[index]!.join(", ")}\n  native: ${result.join(", ")}`);
}
const count = only ? 1 : cases.length;
console.log(`${count - failed} of ${count} input cases are the same as in Chrome`);
process.exit(failed ? 1 : 0);
