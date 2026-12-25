// Whether a large buffer that nobody uses is freed: at the page, and in the worker it moved to.
import { installWorkers } from "../../worker.ts";
const href = "file:///app/index.html";
Object.assign(globalThis, { location: new URL(href) });
installWorkers({ href, base: href, module: (path) => path.split("/").at(-1) });
const { hyloWorkers } = globalThis as unknown as { hyloWorkers: { resident(): number } };
const mb = () => Math.round(hyloWorkers.resident() / 1e6);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const make = () => new Uint8Array(64e6).fill(1).buffer;
const levels: number[] = [mb()];
for (let i = 0; i < 20; i++) {
  make();
  levels.push(mb());
}
console.log("drop: made and dropped here:", levels.join(" "));
const worker = new Worker("drop-worker");
const next = () =>
  new Promise<MessageEvent>((done) =>
    worker.addEventListener("message", done as never, { once: true }),
  );
await next();
levels.length = 0;
for (let i = 0; i < 20; i++) {
  const buffer = make();
  const answer = next();
  worker.postMessage(buffer, [buffer]);
  await answer;
  levels.push(mb());
}
console.log("drop: moved and dropped there:", levels.join(" "));
await wait(500);
console.log("drop: later:", mb());
worker.terminate();
await wait(200);
console.log("drop: worker ended:", mb());
