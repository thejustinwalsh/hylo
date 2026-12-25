// The life of the document's nodes on Hermes, which collects garbage at other times than Bun:
// blitz-dom/lifetime-support.ts, the random changes of blitz-dom/mutation-support.ts with a
// collection at each layout, and the memory of a page that makes and removes many elements.
// lifetimes.sh runs it. LIFETIMES has the first seed, the one after the last, and how often to
// remove the elements: the peak of the memory, which USAGE has, must not grow with it.
import { DomDocument } from "../../../blitz-dom/dom.ts";
import { checkLargePage, checkLifetimes } from "../../../blitz-dom/lifetime-support.ts";
import { native } from "../native.ts";

const page = globalThis as unknown as {
  hyloCollect(): number;
  Bun: object;
  process: { exit(code: number): void };
};
const [first, last, rounds] = native.env("LIFETIMES")!.split(" ");
let seed = "";
page.Bun = {
  ...page.Bun,
  gc: page.hyloCollect,
  argv: ["", "", "seeds", first, last],
  stdout: 1,
  async write(_: number, text: string) {
    seed = text.trim();
  },
};

await checkLifetimes();
console.log("no node that a script can reach was collected, and every other one was");
const begin = performance.now();
checkLargePage();
console.log(`work on a page with 20,000 elements: ${(performance.now() - begin).toFixed(0)} ms`);

const document = new DomDocument("<!doctype html><body>", {
  pixelWidth: 400,
  pixelHeight: 300,
  scale: 1,
});
const { body } = document;
for (const count of [100, 1000, 4000]) {
  while (body.children.length < count) body.append(document.createElement("i"));
  const start = performance.now();
  for (let i = 0; i < 5; i++) void document.body;
  console.log(
    `document.body beside ${count} siblings: ${((performance.now() - start) / 5).toFixed(2)} ms`,
  );
}
body.innerHTML = "";
const kinds = {
  "removed one by one": () => {
    for (const element of [...body.children]) element.remove();
  },
  "removed by innerHTML": () => void (body.innerHTML = ""),
};
for (const [name, removeAll] of Object.entries(kinds)) {
  const sizes: string[] = [];
  let ms = 0;
  for (let round = 0; round < Number(rounds); round++) {
    const start = performance.now();
    for (let i = 0; i < 10_000; i++) {
      const row = document.createElement("div") as unknown as HTMLElement;
      row.onclick = () => row.remove();
      row.append(document.createElement("span") as never);
      body.append(row as never);
    }
    removeAll();
    ms = performance.now() - start;
    // The finalizers run in a later turn, and give back the native nodes.
    for (let i = 0; i < 3; i++) {
      page.hyloCollect();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    document.flush();
    sizes.push((page.hyloCollect() / 2 ** 20).toFixed(1));
  }
  console.log(
    `20,000 elements ${name}: ${ms.toFixed(0)} ms, then ${sizes.slice(-6).join(", ")} MB`,
  );
}
document.close();

const { flush } = DomDocument.prototype;
DomDocument.prototype.flush = function (this: DomDocument) {
  page.hyloCollect();
  return flush.call(this);
};
const ended = new Error("ended");
page.process.exit = (code) => {
  console.log(`random changes: ended at seed ${seed} with ${code}`);
  throw ended;
};
await import("../../../blitz-dom/mutation-support.ts").catch((error) => {
  if (error !== ended) throw error;
});
