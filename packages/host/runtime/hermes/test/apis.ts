// What the Web Platform Tests do not cover. The same file runs in Bun and in
// Hermes, and apis.sh compares what it prints. It names no runtime.
const lines: string[] = [];
const show = (value: unknown): string =>
  value instanceof Error
    ? `${value.name}`
    : ArrayBuffer.isView(value)
      ? `${value.constructor.name}(${Array.from(value as Uint8Array).join(" ")})`
      : typeof value === "string"
        ? JSON.stringify(value)
        : value !== null && typeof value === "object" && !Array.isArray(value)
          ? `{${Object.entries(value)
              .map(([key, item]) => key + ": " + show(item))
              .join(", ")}}`
          : Array.isArray(value)
            ? `[${value.map(show).join(", ")}]`
            : String(value);
async function test(name: string, run: () => unknown): Promise<void> {
  let result: string;
  try {
    result = show(await run());
  } catch (error) {
    result = "throws " + (error as Error).name;
  }
  lines.push(`${name}: ${result}`);
}
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
// Not import.meta.url: on Hermes this file is one script. The runner names the folder.
const files = (globalThis as unknown as { testFiles: string }).testFiles;

await test("the order of turns", async () => {
  const order: string[] = [];
  setTimeout(() => {
    order.push("timer 1");
    void Promise.resolve().then(() => order.push("promise in timer 1"));
    queueMicrotask(() => order.push("microtask in timer 1"));
  }, 5);
  setTimeout(() => order.push("timer 2"), 5);
  setTimeout(() => order.push("timer of 20"), 20);
  setTimeout(() => order.push("timer of 10"), 10);
  setTimeout(() => order.push("0 and 1"), 0);
  setTimeout(() => order.push("are the same"), 1);
  void Promise.resolve().then(() => order.push("promise"));
  queueMicrotask(() => order.push("microtask"));
  order.push("now");
  await wait(40);
  return order;
});
await test("a timer gets its arguments", () =>
  new Promise((resolve) => setTimeout((...args) => resolve(args), 1, 1, "b", null)));
await test("an interval stops itself", async () => {
  let count = 0;
  const id = setInterval(() => {
    if (++count === 3) clearInterval(id);
  }, 2);
  await wait(200);
  return count;
});
await test("a cleared timer does not run", async () => {
  let ran = false;
  const second = setTimeout(() => (ran = true), 6);
  setTimeout(() => clearTimeout(second), 3);
  await wait(20);
  return ran;
});
await test("performance.now goes forward by the time that passed", async () => {
  const from = performance.now();
  await wait(30);
  const passed = performance.now() - from;
  return passed >= 29 && passed < 200;
});
await test("performance.timeOrigin", () =>
  Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 50);

await test("a mark uses the performance clock", () => {
  const before = performance.now();
  const mark = performance.mark("clock");
  const after = performance.now();
  performance.clearMarks("clock");
  return [
    mark.name,
    mark.entryType,
    mark.duration,
    mark.detail,
    before <= mark.startTime && mark.startTime <= after,
  ];
});
await test("measure options resolve marks and clone detail", () => {
  const detail = { frame: 1 };
  const mark = performance.mark("frame", { startTime: 30, detail });
  performance.mark("frame", { startTime: 10 });
  performance.mark("painted", { startTime: 50 });
  const measure = performance.measure("frame", { start: "frame", end: "painted", detail });
  detail.frame = 2;
  return [
    mark.detail.frame,
    measure.detail.frame,
    measure.startTime,
    measure.duration,
    Object.hasOwn(measure.toJSON(), "detail"),
    performance.getEntriesByName("frame").map(({ startTime }) => startTime),
    performance.getEntriesByName("frame", "mark").map(({ startTime }) => startTime),
  ];
});
await test("measure accepts a start and detail without an end", () => {
  const before = performance.now();
  const measure = performance.measure("cpu", { start: 0, detail: { frame: 2 } });
  const after = performance.now();
  return [
    measure.startTime,
    measure.detail.frame,
    before <= measure.duration && measure.duration <= after,
  ];
});
await test("measure takes two timestamps or one timestamp and a duration", () => [
  performance.measure("reverse", { start: 20, end: 10 }).duration,
  performance.measure("from", { start: 10, duration: 4 }).duration,
  performance.measure("to", { end: 20, duration: 4 }).startTime,
]);
await test("a measure cannot use a missing mark", () =>
  performance.measure("missing", { start: "not marked", end: 20 }));
await test("a measure cannot take three timing options", () =>
  performance.measure("invalid", { start: 10, end: 20, duration: 10 }));
await test("a mark cannot have a negative time", () =>
  performance.mark("negative", { startTime: -1 }));
await test("clearing entries affects only their requested type and name", () => {
  performance.clearMeasures("frame");
  const matching = performance.getEntriesByName("frame").map(({ entryType }) => entryType);
  performance.clearMarks("frame");
  const remaining = performance.getEntriesByType("mark").map(({ name }) => name);
  performance.clearMeasures();
  performance.clearMarks();
  return [matching, remaining, performance.getEntries().length];
});

await test("a listener in a loop keeps its own variable", () => {
  const calls = [];
  for (const value of [1, 2, 3]) calls.push(() => value);
  for (let index = 0; index < 2; index++) calls.push(() => index);
  return calls.map((call) => call());
});

await test("abort reaches a listener", () => {
  const controller = new AbortController();
  const heard: unknown[] = [];
  controller.signal.addEventListener("abort", (event) => heard.push(event.type));
  controller.abort();
  return [...heard, controller.signal.aborted, controller.signal.reason];
});
await test("the global object is an event target", () => {
  const heard: unknown[] = [];
  addEventListener("hylo", (event) => heard.push((event as CustomEvent).detail), { once: true });
  dispatchEvent(new CustomEvent("hylo", { detail: 5 }));
  dispatchEvent(new CustomEvent("hylo", { detail: 6 }));
  return heard;
});

await test("fetch of a file", async () => {
  const response = await fetch(files + "/text.txt");
  return [
    response.ok,
    response.status,
    response.url === files + "/text.txt",
    response.bodyUsed,
    await response.text(),
    response.bodyUsed,
  ];
});
await test("a body can be read once", async () => {
  const response = await fetch(files + "/text.txt");
  await response.text();
  return response.text();
});
await test("fetch of a Request for JSON", async () =>
  (await fetch(new Request(files + "/data.json"))).json());
await test("fetch of bytes", async () =>
  new Uint8Array(await (await fetch(files + "/data.bin")).arrayBuffer()));
await test("fetch of a name with a space and an accent", async () =>
  (await fetch(files + "/a%20n%C3%A9.txt")).text());
await test("fetch of a missing file", () => fetch(files + "/missing.txt"));
await test("fetch of a data: address", async () => {
  const response = await fetch("data:text/plain;base64,SHlsbw==");
  return [response.headers.get("content-type"), await response.text()];
});
await test("fetch of a data: address with escapes", async () =>
  (await fetch("data:,a%20b%2Bc")).text());
await test("fetch of a blob: address", async () => {
  const address = URL.createObjectURL(new Blob(["in a ", "blob"], { type: "text/x" }));
  const response = await fetch(address);
  const result = [response.headers.get("content-type"), await response.text()];
  URL.revokeObjectURL(address);
  await fetch(address).catch(() => result.push("revoked"));
  return result;
});

await test("structuredClone of a cycle", () => {
  const value: Record<string, unknown> = {
    date: new Date(5),
    list: [1, , 3],
    map: new Map([[1, new Set([2])]]),
  };
  value.self = value;
  const copy = structuredClone(value) as typeof value;
  return [
    copy !== value,
    copy.self === copy,
    +(copy.date as Date),
    1 in (copy.list as []),
    [...(copy.map as Map<number, Set<number>>).get(1)!],
  ];
});
await test("structuredClone keeps two views of one buffer", () => {
  const buffer = new ArrayBuffer(8);
  const [a, b] = structuredClone([new Uint8Array(buffer, 2, 4), new Float32Array(buffer)]);
  a![0] = 7;
  return [a!.length, b!.length, a!.buffer === b!.buffer, new Uint8Array(buffer)];
});
await test("structuredClone moves a buffer", () => {
  const buffer = new Uint8Array([1, 2, 3]).buffer;
  const copy = structuredClone(buffer, { transfer: [buffer] });
  return [buffer.byteLength, new Uint8Array(copy)];
});
await test("structuredClone of a function", () => structuredClone({ call() {} }));

await test("an address of a game", () => {
  const url = new URL("./assets/../models/a b.glb?v=1#top", files + "/index.html");
  url.searchParams.set("v", "2 & 3");
  return [url.href.slice(files.length), url.search, url.hash];
});
await test("console.log", () => {
  console.log("CONSOLE %s has %d and %i%% of %f", "text", 4, 5.5, "1.5", "rest", 7);
  console.log("CONSOLE 100%% alone");
  console.log("CONSOLE 100%% beside", 1);
  console.info("CONSOLE", 1, true, null, undefined, "text");
});

await test("numbers in the default format", () =>
  [
    0,
    -0,
    7,
    999,
    1000,
    1234.5,
    -1234567.891,
    0.0005,
    0.0015,
    2.0005,
    1e21,
    123456789012,
    NaN,
    Infinity,
    -Infinity,
  ].map((value) => value.toLocaleString()));
await test("text of other languages", () => [
  "ÉÑΩЖ".toLowerCase(),
  "straße é".toUpperCase(),
  "e\u0301".normalize("NFC").length,
  "é".normalize("NFD").length,
  ["z", "é", "b", "a"].sort((a, b) => a.localeCompare(b)),
]);
await test("numbers with digits", () => [
  (1234.5).toLocaleString(undefined, { minimumFractionDigits: 2 }),
  (0.125).toLocaleString(undefined, { maximumFractionDigits: 2 }),
  (1234.5).toLocaleString(undefined, { maximumFractionDigits: 0 }),
  (9876.5).toLocaleString(undefined, { useGrouping: false }),
  (5).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
]);
await test("numbers with wrong digits", () =>
  (1).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 1 }));
await test("SHA-256 of a slice", async () => {
  const bytes = new TextEncoder().encode("-abc-");
  const result = crypto.subtle.digest({ name: "sha-256" }, new DataView(bytes.buffer, 1, 3));
  bytes.fill(0);
  return new Uint8Array(await result);
});
await test("SHA-256 of empty data", async () =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new ArrayBuffer(0))));
await test("unknown digest", () => crypto.subtle.digest("other", new Uint8Array(1)));
await test("random bytes", () => {
  const all = new Uint8Array(4096);
  const part = new Uint32Array(all.buffer, 16, 4);
  const same = crypto.getRandomValues(part) === part;
  const outside = all.subarray(0, 16).every((byte) => !byte) && all.subarray(32).every((b) => !b);
  crypto.getRandomValues(all);
  return [same, outside, new Set(all).size > 200];
});
await test("random fractions", () => crypto.getRandomValues(new Float32Array(1) as never));
await test("a random UUID", () => {
  const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
  const form = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
  return [ids.every((id) => form.test(id)), new Set(ids).size];
});
console.log("TESTS\n" + lines.join("\n"));
export {};
