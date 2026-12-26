// Changes a page in random order, with focus, clicks and keys before the next layout.
// A stale node makes the native library abort, so each batch runs in its own process.
// Usage: run.sh --check-mutations [cases] [first seed]
import { eventClasses } from "./browser-state.ts";
import { DomDocument, type DomElement } from "./dom.ts";
import { checkClosed, checkLargePage, checkLifetimes } from "./lifetime-support.ts";
import { transformNativeCss } from "../dom-composition/native-css.mjs";

type Step = [name: string, a: number, b: number];
const css = `body{margin:0} .fixed{position:fixed;left:5px;top:5px;width:90px;height:40px}
.abs{position:absolute;right:0;top:20px;width:50px} .rel{position:relative} .flex{display:flex}
.none{display:none} .scroll{overflow:auto;height:30px;width:80px} .z{position:relative;z-index:2}
.move{transform:translate(3px,4px)} .before::before{content:"x"} .contents{display:contents}
.inline{display:inline-block} .fade{transition:opacity .02s;opacity:.5} .grid{display:grid}`;
const classes = [...css.matchAll(/\.([a-z]+)\{/g)].map((match) => match[1]!);
const tags = "div span button input p dialog select textarea details label ul li b table td".split(" ");
const markup = [
  "<b>x</b> text <div>block</div>",
  "<button>one</button><div class=fixed><input></div>",
  "<table><tr><td>cell</table>",
  "<p>a<span class=abs>b</span>c</p>",
  "",
];
const keys = ["Tab", "Enter", "Escape", "ArrowDown", "a", " ", "Backspace"];
const none = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };

const actions: Record<string, (page: Page, a: number, b: number) => void> = {
  add: (page, a, b) => {
    const element = page.document.createElement(tags[b % tags.length]!);
    if (a % 3) element.className = classes[a % classes.length]!;
    if (a % 2) element.append("text");
    page.known.push(element);
    page.pick(a).append(element);
  },
  text: (page, a, b) => page.pick(a).append(b % 2 ? "word " : page.document.createElement("br")),
  insert: (page, a, b) => {
    const [parent, child] = [page.pick(a), page.pick(b)];
    if (child !== page.body && !child.contains(parent)) parent.prepend(child);
  },
  remove: (page, a) => page.pick(a) !== page.body && page.pick(a).remove(),
  empty: (page, a) => void (page.pick(a).textContent = ""),
  html: (page, a, b) => {
    const element = page.pick(a);
    element.innerHTML = markup[b % markup.length]!;
    page.known.push(...element.querySelectorAll("*"));
  },
  class: (page, a, b) => void page.pick(a).classList.toggle(classes[b % classes.length]!),
  focus: (page, a) => page.pick(a).focus(),
  blur: (page, a) => page.pick(a).blur(),
  down: (page, a, b) => page.pointer("down", a, b),
  up: (page, a, b) => page.pointer("up", a, b),
  move: (page, a, b) => page.pointer("move", a, b),
  wheel: (page, a, b) =>
    page.document.wheelInput({ clientX: a % 200, clientY: b % 150, deltaX: 0, deltaY: 20, ...none }),
  key: (page, a) => {
    const key = keys[a % keys.length]!;
    const code = key === "a" ? "KeyA" : key === " " ? "Space" : key;
    for (const down of [true, false])
      page.document.keyInput(down, { key, code, repeat: false, ...none }, down && key.length === 1 ? key : "");
  },
  dialog: (page, a, b) => {
    const dialog = page.known.filter((element) => element.localName === "dialog")[a % 3];
    if (!dialog?.isConnected) return;
    const modal = dialog as unknown as { open: boolean; showModal(): void; close(): void };
    if (modal.open) modal.close();
    else if (b % 4) modal.showModal();
  },
  rect: (page, a) => void page.pick(a).getBoundingClientRect(),
  offset: (page, a) => void [page.pick(a).offsetTop, (page.pick(a) as unknown as HTMLElement).offsetParent],
  scroll: (page, a) => page.pick(a).scrollIntoView(),
  hit: (page, a, b) => void page.document.elementFromPoint(a % 200, b % 150),
  frame: (page) => page.frame(),
};

class Page {
  readonly document = new DomDocument(
    `<!doctype html><style>${transformNativeCss(css).css}</style><body><div>start</div>`,
    { pixelWidth: 200, pixelHeight: 150, scale: 1 },
  );
  readonly body = this.document.body;
  readonly known: DomElement[] = [this.body];
  #time = 0;
  pick = (n: number) => this.known[n % this.known.length]!;
  pointer(type: "down" | "up" | "move", a: number, b: number) {
    const [button, buttons] = type === "move" ? [-1, 0] : [0, type === "down" ? 1 : 0];
    this.document.pointerInput(type, { clientX: a % 200, clientY: b % 150, button, buttons, ...none });
  }
  frame() {
    this.document.flush();
    this.document.paint((this.#time += 16));
  }
}

const names = Object.keys(actions);
function steps(seed: number): Step[] {
  let state = seed * 2654435761;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return Array.from({ length: 60 }, () => [names[next() % names.length]!, next() % 1000, next() % 1000]);
}
function play(list: Step[]) {
  const page = new Page();
  page.frame();
  for (const [name, a, b] of list)
    try {
      actions[name]!(page, a, b);
    } catch (error) {
      // The page may ask for what a browser refuses. Only a broken document counts.
      if (!(error instanceof DOMException) && !(error instanceof TypeError)) throw error;
    }
  page.frame();
  page.document.close();
}

const [mode, ...rest] = Bun.argv.slice(2);
if (mode === "seeds" || mode === "steps") {
  Object.assign(globalThis, eventClasses);
  if (mode === "steps") play(JSON.parse(rest[0]!) as Step[]);
  else
    for (let seed = Number(rest[0]); seed < Number(rest[1]); seed++) {
      await Bun.write(Bun.stdout, seed + "\n");
      play(steps(seed));
    }
  process.exit(0);
}
const run = (...args: string[]) =>
  Bun.spawnSync([process.execPath, import.meta.path, ...args], { stdout: "pipe", stderr: "pipe", timeout: args[0] === "steps" ? 3000 : 60_000 });
const count = Number(mode ?? 400);
let seed = Number(rest[0] ?? 1);
const end = seed + count;
await checkLifetimes();
checkLargePage();
checkClosed();
let failures = 0;
// Each of these once broke the document.
const known: Record<string, Step[]> = {
  "a hidden element gets new content, and then a sibling": [
    ["html", 0, 1], ["rect", 1, 0], ["class", 2, classes.indexOf("none")], ["rect", 1, 0],
    ["html", 2, 2], ["rect", 1, 0], ["add", 0, 10], ["frame", 0, 0],
  ],
};
for (const [name, list] of Object.entries(known))
  if (run("steps", JSON.stringify(list)).exitCode !== 0) {
    console.error(`${name}: ${JSON.stringify(list)}`);
    failures++;
  }
while (seed < end && failures < 5) {
  const batch = run("seeds", String(seed), String(end));
  if (batch.exitCode === 0) break;
  const bad = Number(batch.stdout.toString().trim().split("\n").at(-1));
  let list = steps(bad);
  const fails = (some: Step[]) => run("steps", JSON.stringify(some)).exitCode !== 0;
  // Leave out what the failure does not need.
  for (let size = 30; size >= 1; size = Math.floor(size / 2))
    for (let at = 0; at < list.length; ) {
      const fewer = list.toSpliced(at, size);
      if (fails(fewer)) list = fewer;
      else at += size;
    }
  const why = run("steps", JSON.stringify(list)).stderr.toString();
  const line = why.split("\n").find((text) => /panicked|Error/.test(text)) ?? "";
  console.error(`seed ${bad}: ${JSON.stringify(list)}\n  ${line}\n  ${why.split("\n")[why.split("\n").indexOf(line) + 1] ?? ""}`);
  failures++;
  seed = bad + 1;
}
console.log(failures ? "The document broke" : `${count} random changes of a page kept the document whole`);
process.exit(failures ? 1 : 0);
