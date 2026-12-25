// Shows that a transfer moves memory and does not copy it, and that its errors are
// a browser's. Bun and Hermes run the same file. Each line is a check or a number.
// The Hermes bundle has its own bun:ffi.
import { ptr } from "bun:ffi";

const print = (text: string) => console.log("transfer: " + text);
const check = (ok: boolean, what: string) => print(`${ok ? "ok  " : "FAIL"} ${what}`);
const nextOf = (target: Worker | MessagePort) =>
  new Promise<MessageEvent>((done) => {
    target.onmessage = done;
  });
const nameOf = (run: () => unknown): string => {
  try {
    run();
    return "nothing";
  } catch (error) {
    return error instanceof DOMException ? error.name : String(error);
  }
};
const MB = 1 << 20;

export async function transfers(worker: Worker, memory: () => number): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  worker.postMessage(null, [port2]);

  for (const [name, target] of [
    ["postMessage", worker],
    ["a MessagePort", port1],
  ] as const) {
    for (const size of [1, 8, 64, 4096, MB]) {
      const buffer = new ArrayBuffer(size);
      const view = new Uint8Array(buffer);
      view[0] = 42;
      const address = ptr(buffer);
      const answer = nextOf(target);
      if (size === 64) target.postMessage(buffer, { transfer: [buffer] });
      else target.postMessage(buffer, [buffer]);
      const detached = buffer.byteLength === 0 && view.length === 0 && view.byteLength === 0;
      const { data } = await answer;
      check(
        detached && data.buffer.byteLength === size && data.first === 42,
        `${name}: ${size} bytes moved`,
      );
      check(data.address === address, `${name}: ${size} bytes had the same address in the worker`);
      check(ptr(data.buffer) === address, `${name}: ${size} bytes came back to that address`);
    }
  }
  {
    const buffer = new ArrayBuffer(MB);
    const address = ptr(buffer);
    const copy = structuredClone({ buffer, view: new Uint8Array(buffer, 8, 4) }, { transfer: [buffer] });
    check(
      ptr(copy.buffer) === address && copy.view.buffer === copy.buffer && !buffer.byteLength,
      "structuredClone moves too, and a view follows its buffer",
    );
  }

  const senders: [string, (value: unknown, transfer: Transferable[]) => void][] = [
    ["postMessage", (value, transfer) => worker.postMessage(value, transfer)],
    ["a MessagePort", (value, transfer) => port1.postMessage(value, transfer)],
    ["structuredClone", (value, transfer) => void structuredClone(value, { transfer })],
  ];
  for (const [name, send] of senders) {
    const good = new ArrayBuffer(8);
    const gone = new ArrayBuffer(8);
    structuredClone(gone, { transfer: [gone] });
    const used = new MessageChannel();
    structuredClone(used.port1, { transfer: [used.port1] });
    const cases: [string, unknown, Transferable[]][] = [
      ["a repeated buffer", null, [good, good]],
      ["a detached buffer", null, [good, gone]],
      ["a detached buffer in the message", gone, [good]],
      ["a port that has moved", null, [good, used.port1]],
      ["a value that cannot move", null, [good, {} as Transferable]],
      ["a message that cannot be cloned", () => {}, [good]],
      ["a port that is not in the list", used.port2, [good]],
    ];
    if (typeof WebAssembly === "object" && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])))
      cases.push(["WebAssembly memory", null, [good, new WebAssembly.Memory({ initial: 1 }).buffer]]);
    for (const [what, value, list] of cases) {
      const error = nameOf(() => send(value, list));
      const wanted = what.startsWith("WebAssembly") ? /^(?:DataCloneError|TypeError)/ : /^DataCloneError$/;
      const listed = what.includes("cannot move") ? /^(?:DataCloneError|TypeError)/ : wanted;
      check(listed.test(error), `${name}: ${what} throws ${error}`);
      check(good.byteLength === 8, `${name}: ${what} detaches nothing`);
    }
  }

  // The time of a transfer must not grow with its size. A copy's does.
  const sizes = [1, 16, 64, 256];
  const times: Record<string, number[]> = {};
  const buffers = new Map(sizes.map((size) => [size, new Uint8Array(size * MB).fill(1).buffer]));
  for (let round = 0; round < 12; round++)
    for (const size of sizes) {
      const buffer = buffers.get(size)!;
      const answer = nextOf(worker);
      const start = performance.now();
      worker.postMessage(buffer, [buffer]);
      buffers.set(size, (await answer).data.buffer);
      if (round > 1) (times["moved " + size] ??= []).push(performance.now() - start);
      if (size > 16) continue;
      const source = buffers.get(size)!;
      const copied = performance.now();
      const copyAnswer = nextOf(worker);
      worker.postMessage(source);
      await copyAnswer;
      if (round > 1) (times["copied there, moved back " + size] ??= []).push(performance.now() - copied);
    }
  for (const [name, list] of Object.entries(times)) {
    list.sort((a, b) => a - b);
    print(`${name} MB: median ${list[list.length >> 1]!.toFixed(3)} ms, worst ${list.at(-1)!.toFixed(3)} ms`);
  }
  buffers.clear();

  const before = memory();
  let traveller = new Uint8Array(16 * MB).fill(7).buffer;
  const held = memory();
  const address = ptr(traveller);
  let most = held;
  const start = performance.now();
  for (let trip = 0; trip < 10_000; trip++) {
    const answer = nextOf(worker);
    worker.postMessage(traveller, [traveller]);
    traveller = (await answer).data.buffer;
    if (trip % 500 === 0) most = Math.max(most, memory());
  }
  const spent = performance.now() - start;
  check(ptr(traveller) === address, "16 MB kept its address over 10,000 trips there and back");
  print(`one trip there and back: ${((spent / 10_000) * 1000).toFixed(1)} us`);
  print(
    `memory: ${(before / MB).toFixed(0)} MB, with the 16 MB buffer ${(held / MB).toFixed(0)}, ` +
      `most during the trips ${(most / MB).toFixed(0)}, after ${(memory() / MB).toFixed(0)}`,
  );
  port1.close();
  worker.terminate();
}
