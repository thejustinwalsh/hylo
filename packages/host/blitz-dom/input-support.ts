// Runs input-cases.mjs in Chrome and in the native document, and compares the results.
import { eventClasses } from "./browser-state.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DomDocument } from "./dom.ts";
import { PageFormData } from "./forms.ts";
import { filesAt } from "./page-files.ts";
import { newOption } from "./select.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
// @ts-expect-error the cases are plain JavaScript, which Node also runs
import { cases, code, files, page, setup } from "./input-cases.mjs";

type Step = { choose?: string[]; compose?: string; commit?: string; carry?: string[]; dropFiles?: string; files?: string[]; key?: string; hold?: boolean; click?: string; button?: number; drag?: string; at?: number[]; run?: string; frame?: boolean; waitForBlur?: string };
const chrome = Bun.spawnSync(["node", import.meta.dir + "/input-browser.mjs"], {
  stderr: "inherit",
});
const expected = JSON.parse(chrome.stdout.toString()) as string[][];
Object.assign(globalThis, eventClasses, { FormData: PageFormData });
const folder = mkdtempSync(join(tmpdir(), "hylo-input-"));
for (const [name, content] of Object.entries(files as Record<string, string>))
  writeFileSync(join(folder, name), content);
const mac = process.platform === "darwin";
const only = Bun.argv[2];

let clipboard = "";
async function press(document: DomDocument, name: string, frame?: () => Promise<void>) {
  const parts = name === "+" ? ["+"] : name.split("+");
  const last = parts.at(-1)!;
  const held = parts
    .slice(0, -1)
    .map((key) => (key === "ControlOrMeta" ? (mac ? "Meta" : "Control") : key));
  const flags = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  const flag = { Shift: "shiftKey", Control: "ctrlKey", Alt: "altKey", Meta: "metaKey" } as const;
  const send = (down: boolean, key: string, code: string) => {
    document.keyInput(down, { key, code, repeat: false, ...flags });
    clipboard = document.takeCopied() ?? clipboard;
    if (document.wantsPaste) document.textInput(clipboard, true);
  };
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
  await frame?.();
  send(false, key, code);
  for (const key of held.reverse()) {
    flags[flag[key as keyof typeof flag]] = false;
    send(false, key, key + "Left");
  }
}

async function play(document: DomDocument, steps: Step[]): Promise<string[]> {
  const evaluate = (source: string) => new Function("document", source)(document) as unknown;
  evaluate(setup);
  Object.assign(globalThis, {
    getSelection: document.getSelection,
    Option: function (...values: [string?, string?, boolean?, boolean?]) {
      return newOption(document, ...values);
    },
  });
  const results: unknown[] = [];
  let answer: string[] = [];
  document.shell = {
    setFullscreen() {},
    lockPointer() {},
    chooseFiles: async () => filesAt(answer.map((name) => join(folder, name))),
  };
  const middle = (id: string) => {
    const { left, top, width, height } = document.getElementById(id)!.getBoundingClientRect();
    return { clientX: left + width / 2, clientY: top + height / 2, ...buttons };
  };
  const buttons = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  const frame = async () => {
    document.flush();
    // A file dialog answers later.
    await Bun.sleep(0);
  };
  for (const step of steps) {
    if (step.key) await press(document, step.key, step.hold ? frame : undefined);
    else if (step.frame) await frame();
    else if (step.waitForBlur) {
      document.flush();
      if (document.activeElement.id === step.waitForBlur)
        throw new Error(`${step.waitForBlur} still has focus after the document flush`);
    } else if (step.click) {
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
    } else if (step.choose) answer = step.choose;
    else if (step.compose !== undefined)
      document.composeInput(step.compose, [step.compose.length, step.compose.length]);
    else if (step.commit) document.textInput(step.commit);
    else if (step.carry) {
      const [from, ...over] = step.carry.map(middle);
      document.pointerInput("move", { ...from!, button: -1, buttons: 0 });
      document.pointerInput("down", { ...from!, button: 0, buttons: 1 });
      for (const at of over) document.pointerInput("move", { ...at, button: -1, buttons: 1 });
      document.pointerInput("up", { ...over.at(-1)!, button: 0, buttons: 0 });
    } else if (step.dropFiles) {
      const at = middle(step.dropFiles);
      const given = filesAt(step.files!.map((name) => join(folder, name)));
      document.dragInput("over", at, []);
      document.dragInput("drop", at, given);
    } else results.push(evaluate(code(step.run!)) ?? null);
  }
  const { eventLog } = globalThis as unknown as { eventLog: string[] };
  return [...eventLog, ...results.map((value) => JSON.stringify(value))];
}

const native = (page as string).replace(
  /(<style>)([^]*?)<\/style>/,
  (_, open, css) => `${open}${transformNativeCss(css).css}</style>`,
);
/** Chrome sends the `close` and `toggle` of a dialog from two queues, so either can be first. */
const inOrder = (events: string[]) =>
  events.join("\n").replace(/^(toggle (\S+) open closed .*)\n(close \2 .*)$/gm, "$3\n$1");
let failed = 0;
for (const [index, [name, steps]] of (cases as [string, Step[]][]).entries()) {
  if (only && name !== only) continue;
  const document = new DomDocument(native, { pixelWidth: 400, pixelHeight: 500, scale: 1 });
  // As `getContext("webgpu")` does.
  document.bubble = (event) =>
    (document as unknown as Record<string, ((event: unknown) => void) | undefined>)[
      "on" + event.type
    ]?.(event);
  for (const canvas of document.querySelectorAll("canvas")) document.cutout(canvas);
  let result: string[];
  try {
    result = await play(document, steps);
  } catch (error) {
    result = [Bun.inspect(error)];
  }
  document.close();
  if (inOrder(result) === inOrder(expected[index]!)) continue;
  failed++;
  console.error(`${name}\n  Chrome: ${expected[index]!.join(", ")}\n  native: ${result.join(", ")}`);
}

// The open list of a select is a window of the system in Chrome, so this has no reference.
async function checkList(): Promise<void> {
  const document = new DomDocument(native, { pixelWidth: 400, pixelHeight: 500, scale: 1 });
  const select = document.getElementById("level")!;
  const heard: string[] = [];
  for (const type of ["mousedown", "mouseup", "keydown", "input", "change"])
    document.body.addEventListener(type, () => void heard.push(type));
  const expect = (step: string, value: string, open: boolean, ...events: string[]) => {
    const found = [select.value, Boolean(document.querySelector("hylo-list")), ...heard.splice(0)];
    const wanted = [value, open, ...events];
    if (JSON.stringify(found) === JSON.stringify(wanted)) return;
    failed++;
    console.error(`${step}\n  expected: ${wanted.join(", ")}\n  native: ${found.join(", ")}`);
  };
  const box = select.getBoundingClientRect();
  const none = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  const point = (kind: "move" | "down" | "up", clientX: number, clientY: number) =>
    document.pointerInput(kind, { clientX, clientY, button: 0, buttons: 0, ...none });
  const click = (x: number, y: number) => {
    for (const kind of ["move", "down", "up"] as const) point(kind, x, y);
  };
  const row = (text: string) => {
    const found = document.querySelectorAll("hylo-option").find((item) => item.textContent === text);
    const { left, top } = found!.getBoundingClientRect();
    return [left + 5, top + 5] as const;
  };
  click(box.left + 5, box.top + 5);
  expect("a click opens the list", "1", true, "mousedown", "mouseup");
  click(...row("Zero"));
  expect("a disabled option stays unchosen", "1", true);
  click(...row("Hard"));
  expect("a click chooses", "2", false, "input", "change");
  point("down", box.left + 5, box.top + 5);
  point("move", ...row("Expert"));
  point("up", ...row("Expert"));
  expect("a drag chooses", "Expert", false, "mousedown", "input", "change", "mouseup");
  click(box.left + 5, box.top + 5);
  click(395, 440);
  expect("a click outside closes the list", "Expert", false, "mousedown", "mouseup");
  document.keyInput(true, { key: " ", code: "Space", repeat: false, ...none });
  for (const key of ["Home", "ArrowDown", "Enter"]) await press(document, key);
  expect("keys choose", "2", false, "keydown", "input", "change");
  document.keyInput(true, { key: " ", code: "Space", repeat: false, ...none });
  await press(document, "Escape");
  expect("Escape closes the list", "2", false, "keydown");
  const height = async (pointerType: string) => {
    const at = { clientX: box.left + 5, clientY: box.top + 5, button: 0, buttons: 1, pointerType };
    document.pointerInput("down", { ...at, ...none });
    document.pointerInput("up", { ...at, ...none, buttons: 0 });
    const found = document.querySelector("hylo-option")!.getBoundingClientRect().height;
    await press(document, "Escape");
    return found;
  };
  const [mouse, touch] = [await height("mouse"), await height("touch")];
  if (mouse >= 30 || touch !== 44) {
    failed++;
    console.error(`rows are ${mouse} px high for a mouse and ${touch} px for a finger`);
  }
  document.close();
}
if (!only) await checkList();
const count = only ? 1 : cases.length;
console.log(`${count - failed} of ${count} input cases are the same as in Chrome`);
rmSync(folder, { recursive: true });
process.exit(failed ? 1 : 0);
