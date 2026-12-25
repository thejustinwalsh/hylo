// The cost of a worker, and whether many of them leak. Bun and Hermes run the same file.
const print = (text: string) => console.log("stress: " + text);
const MB = 1 << 20;
const nextOf = (worker: Worker) =>
  new Promise<any>((done) => {
    worker.onmessage = ({ data }) => done(data);
  });
const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1]!;
const wait = (time: number) => new Promise((done) => setTimeout(done, time));

export async function stress(make: () => Worker, memory: () => number): Promise<void> {
  const start: number[] = [];
  for (let index = 0; index < 30; index++) {
    const from = performance.now();
    const worker = make();
    await nextOf(worker);
    start.push(performance.now() - from);
    worker.terminate();
  }
  print(`first worker ready after ${start[0]!.toFixed(2)} ms, later ones ${median(start).toFixed(2)} ms`);

  const worker = make();
  await nextOf(worker);
  for (const [name, value] of [
    ["a number", 1],
    ["an object of 20 fields", Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["f" + i, i]))],
    ["10,000 objects", Array.from({ length: 10_000 }, (_, id) => ({ id, name: "n" + id }))],
  ] as const) {
    const times: number[] = [];
    for (let index = 0; index < (name === "10,000 objects" ? 40 : 4000); index++) {
      const from = performance.now();
      const answer = nextOf(worker);
      worker.postMessage(value);
      await answer;
      times.push(performance.now() - from);
    }
    print(`${name} there and back: ${(median(times) * 1000).toFixed(1)} us`);
  }

  // A timer stands for the frame loop, as the page's frames are timers too.
  const gaps = async () => {
    const list: number[] = [];
    let last = performance.now();
    for (let index = 0; index < 120; index++) {
      await wait(8);
      const now = performance.now();
      list.push(now - last);
      last = now;
    }
    list.sort((a, b) => a - b);
    return `median ${list[60]!.toFixed(1)}, worst ${list.at(-1)!.toFixed(1)} ms`;
  };
  worker.onmessage = null;
  print(`an 8 ms timer, idle worker: ${await gaps()}`);
  let count = 0;
  worker.onmessage = () => void count++;
  worker.postMessage({ flood: 100 });
  print(`an 8 ms timer, worker that floods: ${await gaps()} (${count} messages)`);
  worker.postMessage({ flood: 0 });
  await wait(100);

  await wait(200);
  const before = memory();
  const many = Array.from({ length: 16 }, make);
  await Promise.all(many.map(nextOf));
  await wait(200);
  print(`memory of one idle worker: ${((memory() - before) / 16 / MB).toFixed(1)} MB`);
  for (const one of many) one.terminate();

  // Ends workers at every point of their life: at once, ready, in a loop and with messages on the way.
  const levels: number[] = [];
  const from = performance.now();
  for (let round = 0; round < 10; round++) {
    for (let index = 0; index < 50; index++) {
      const some = [make(), make(), make(), make()];
      const ready = some.map(nextOf);
      some[0]!.terminate();
      await ready[1];
      for (let k = 0; k < 20; k++) some[1]!.postMessage(new ArrayBuffer(1024));
      some[1]!.terminate();
      await ready[2];
      const spinning = nextOf(some[2]!);
      some[2]!.postMessage("spin");
      await spinning;
      some[2]!.terminate();
      const buffer = new ArrayBuffer(MB);
      some[3]!.postMessage(buffer, [buffer]);
      some[3]!.terminate();
    }
    await wait(100);
    levels.push(Math.round(memory() / MB));
  }
  print(`2,000 workers started and ended in ${((performance.now() - from) / 1000).toFixed(1)} s`);
  print(`memory after each 200: ${levels.join(", ")} MB`);
  worker.terminate();
}
