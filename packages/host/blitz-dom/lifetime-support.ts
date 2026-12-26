// Checks what the garbage collector takes: no node that a script can still reach, with its
// handlers and fields, and every other one.
import { DomDocument, type DomElement, getComputedStyle } from "./dom.ts";

type Fields = DomElement & { note?: number; onclick?: () => void };

export async function checkLifetimes(): Promise<void> {
  const document = new DomDocument(
    '<!doctype html><p id="styled" style="opacity:.5">x</p><p id="noted">x</p><p id="heard">x</p><p id="handled">x</p><div id="box"><b><i>1</i></b></div>',
    { pixelWidth: 400, pixelHeight: 300, scale: 1 },
  );
  const find = (id: string) => document.getElementById(id) as Fields;
  let clicks = 0;
  let freed = 0;
  const registry = new FinalizationRegistry(() => freed++);
  // In a function of its own, so that its variables are gone after it.
  const [style, held] = (() => {
    find("noted").note = 1;
    find("heard").addEventListener("click", () => clicks++);
    find("handled").onclick = () => clicks++;
    // Made outside the page, and then added.
    const panel = document.createElement("div");
    const button = document.createElement("button") as Fields;
    button.id = "added";
    button.onclick = () => clicks++;
    panel.append(button);
    document.body.append(panel);
    // Any part of a removed tree keeps the others.
    const box = find("box");
    box.note = 2;
    box.remove();
    for (let i = 0; i < 100; i++) {
      const outer = document.createElement("div") as Fields;
      const inner = document.createElement("span") as Fields;
      inner.onclick = () => outer.remove();
      const canvas = document.createElement("canvas");
      document.cutout(canvas);
      outer.append(inner, canvas);
      panel.append(outer);
      registry.register(outer, 0);
      registry.register(inner, 0);
      registry.register(canvas, 0);
      if (i % 2) outer.remove();
      else outer.innerHTML = "";
      if (!(i % 2)) outer.replaceWith("");
    }
    return [getComputedStyle(find("styled")), box.firstChild!.firstChild!];
  })();
  for (let i = 0; i < 100 && freed < 300; i++) {
    Bun.gc(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  for (const id of ["heard", "handled", "added"]) find(id).click();
  const got = JSON.stringify({
    opacity: style.opacity,
    note: find("noted").note,
    clicks,
    removed: (held.parentNode!.parentNode as Fields).note,
    freed,
  });
  registry.unregister(held);
  document.close();
  const want = '{"opacity":"0.5","note":1,"clicks":3,"removed":2,"freed":300}';
  if (got !== want) throw new Error(`After garbage collection\n  expected: ${want}\n  got:      ${got}`);
}

/** Work with nodes must not take longer on a page with many of them. */
export function checkLargePage(): void {
  const document = new DomDocument("<!doctype html><p id=first></p>", {
    pixelWidth: 400,
    pixelHeight: 300,
    scale: 1,
  });
  const start = performance.now();
  for (let i = 0; i < 20_000; i++) document.body.append(document.createElement("i"));
  const { body } = document;
  for (let node = body.firstChild; node; node = node.nextSibling) document.getElementById("first");
  for (let i = 0; i < 2_000; i++) {
    body.prepend(document.createElement("i"));
    if (!body.lastChild!.isConnected || !document.querySelector("i")) throw new Error("A node is lost");
    body.lastChild!.remove();
  }
  const time = performance.now() - start;
  document.close();
  // It takes 0.1 s. When each step looked at every node it took minutes.
  if (time > 3000) throw new Error(`Work on a page with 20,000 elements took ${Math.round(time)} ms`);
}

/** A timer of the page can run after the page has ended. It must not read freed memory. */
export function checkClosed(): void {
  const document = new DomDocument("<!doctype html><p id=first>one</p>", {
    pixelWidth: 400,
    pixelHeight: 300,
    scale: 1,
  });
  const first = document.getElementById("first")!;
  document.close();
  document.close();
  const late: Record<string, () => unknown> = {
    "a search": () => document.querySelector("p"),
    "a change": () => (first.textContent = "two"),
    "a new element": () => document.createElement("i"),
    "a style": () => getComputedStyle(first).opacity,
    "a box": () => first.getBoundingClientRect(),
    "a frame": () => document.paint(0),
  };
  for (const [name, ask] of Object.entries(late)) {
    let error: unknown;
    try {
      ask();
    } catch (thrown) {
      error = thrown;
    }
    if (!String(error).includes("The page has ended"))
      throw new Error(`After the end of the page, ${name} gave ${error ?? "no error"}`);
  }
}
