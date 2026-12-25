// Random values and random orders, against what the standard says. It runs on each engine:
// `bun bench.ts property` in an app, and hermes/test/bench.ts with BENCH=property.
// The worker is transfer-worker.ts, or any that sends { echo } back.
import fc from "fast-check";

const print = (text: string) => console.log("property: " + text);
const nextOf = (target: Worker | MessagePort) =>
  new Promise<MessageEvent>((done) =>
    target.addEventListener("message", done as never, { once: true }),
  );
type View = new (buffer: ArrayBuffer, offset: number, length: number) => ArrayBufferView;
const views: View[] = [Uint8Array, Int16Array, Float32Array, Float64Array, DataView];

/** Values of every kind that the clone knows, some of them twice in one message. */
const values = (): fc.Arbitrary<unknown> => {
  const buffer = fc.uint8Array({ maxLength: 40 }).map((bytes) => bytes.slice().buffer);
  const leaf = fc.oneof(
    fc.double(),
    fc.integer(),
    fc.string(),
    fc.string({ unit: "binary" }),
    fc.bigInt(),
    fc.constantFrom(undefined, null, true, false, -0, NaN, "\ud800"),
    fc.date({ noInvalidDate: false }),
    fc.constantFrom(/a+/gi, /[^/]/u, Object(1), Object("text"), Object(false)),
    fc.string().map((message) => new RangeError(message)),
    buffer,
    fc
      .tuple(buffer, fc.constantFrom(...views), fc.nat(4))
      .filter(([bytes, , offset]) => bytes.byteLength >= 8 * offset)
      .map(([bytes, View, offset]) => new View(bytes, 8 * offset, (bytes.byteLength - 8 * offset) >> 3)),
  );
  return fc.letrec<{ value: unknown }>((tie) => ({
    value: fc.oneof(
      { maxDepth: 4 },
      leaf,
      fc.array(tie("value"), { maxLength: 6 }),
      fc.dictionary(fc.string(), tie("value"), { maxKeys: 6 }),
      fc.array(fc.tuple(tie("value"), tie("value")), { maxLength: 4 }).map((all) => new Map(all)),
      fc.array(tie("value"), { maxLength: 4 }).map((all) => new Set(all)),
      // The same object twice, a hole, and an object that has itself.
      tie("value").map((value) => [value, , value]),
      tie("value").map((value) => {
        const ring: Record<string, unknown> = { value };
        ring.self = ring;
        return ring;
      }),
    ),
  })).value;
};

/** Where two graphs differ, or "". `pairs` checks that shared objects stay shared. */
function difference(a: unknown, b: unknown, pairs = new Map<unknown, unknown>(), at = "value"): string {
  if (typeof a !== "object" || a === null) return Object.is(a, b) ? "" : `${at}: ${String(a)}, ${String(b)}`;
  if (pairs.has(a)) return pairs.get(a) === b ? "" : at + ": another object";
  pairs.set(a, b);
  if (a === b) return at + ": not a copy";
  const tag = Object.prototype.toString.call(a);
  if (typeof b !== "object" || Object.prototype.toString.call(b) !== tag) return `${at}: not ${tag}`;
  const list = (left: unknown[], right: unknown[]): string => {
    if (left.length !== right.length) return `${at}: ${left.length} items, ${right.length}`;
    for (const [index, item] of left.entries()) {
      const found = difference(item, right[index], pairs, `${at}.${index}`);
      if (found) return found;
    }
    return "";
  };
  if (a instanceof ArrayBuffer) return list([...new Uint8Array(a)], [...new Uint8Array(b as ArrayBuffer)]);
  if (ArrayBuffer.isView(a)) {
    const other = b as ArrayBufferView;
    if (a.byteOffset !== other.byteOffset || a.byteLength !== other.byteLength) return at + ": another view";
    return difference(a.buffer, other.buffer, pairs, at + ".buffer");
  }
  if (a instanceof Date || a instanceof Number || a instanceof String || a instanceof Boolean)
    return Object.is(a.valueOf(), b!.valueOf()) ? "" : at + ": another value";
  if (a instanceof RegExp) return String(a) === String(b) ? "" : at + ": another pattern";
  if (a instanceof Error)
    return a.message === (b as Error).message && a.name === (b as Error).name ? "" : at + ": another error";
  if (a instanceof Map) return list([...a].flat(), [...(b as typeof a)].flat());
  if (a instanceof Set) return list([...a], [...(b as typeof a)]);
  const keys = Object.keys(a);
  if (JSON.stringify(keys) !== JSON.stringify(Object.keys(b!))) return at + ": other keys";
  return list(keys.map((key) => (a as never)[key]), keys.map((key) => (b as never)[key]));
}
function buffersOf(value: unknown, found = new Set<ArrayBuffer>(), seen = new Set<unknown>()) {
  if (typeof value !== "object" || value === null || seen.has(value)) return found;
  seen.add(value);
  if (value instanceof ArrayBuffer) found.add(value);
  else if (ArrayBuffer.isView(value)) found.add(value.buffer as ArrayBuffer);
  else if (value instanceof Map || value instanceof Set)
    for (const item of [...value].flat()) buffersOf(item, found, seen);
  else for (const item of Object.values(value)) buffersOf(item, found, seen);
  return found;
}

export async function properties(worker: Worker): Promise<void> {
  const numRuns = 400;
  const run = async (name: string, property: fc.IAsyncProperty<never>) => {
    const { failed, counterexample, errorInstance, seed } = await fc.check(property, { numRuns });
    print(
      failed
        ? `BAD  ${name}, seed ${seed}: ${String(errorInstance)} ${fc.stringify(counterexample).slice(0, 300)}`
        : `ok   ${name}, ${numRuns} runs`,
    );
  };
  const same = (a: unknown, b: unknown) => {
    const found = difference(a, b);
    if (found) throw new Error(found);
  };
  const echo = async (value: unknown, transfer: Transferable[] = []) => {
    const answer = nextOf(worker);
    worker.postMessage({ echo: value }, transfer);
    return (await answer).data.echo as unknown;
  };

  await run(
    "structuredClone gives an equal graph",
    fc.asyncProperty(values(), async (value) => same(value, structuredClone(value))) as never,
  );
  await run(
    "a worker gives back an equal graph",
    fc.asyncProperty(values(), async (value) => same(value, await echo(value))) as never,
  );
  await run(
    "some buffers move, and the others stay",
    fc.asyncProperty(values(), fc.infiniteStream(fc.boolean()), async (value, choice) => {
      const before = structuredClone(value);
      const all = [...buffersOf(value)];
      const sizes = all.map((buffer) => buffer.byteLength);
      const moving = all.filter(() => choice.next().value);
      const after = await echo(value, moving);
      same(before, after);
      for (const [index, buffer] of all.entries())
        if (buffer.byteLength !== (moving.includes(buffer) ? 0 : sizes[index]))
          throw new Error("a buffer has the wrong length after");
    }) as never,
  );
  await run(
    "a port keeps every message in order while it moves",
    fc.asyncProperty(
      fc.array(fc.constantFrom("send", "move", "pause"), { minLength: 1, maxLength: 30 }),
      async (steps) => {
        const { port1, port2 } = new MessageChannel();
        let port = port2;
        let sent = 0;
        for (const step of steps) {
          if (step === "send") port1.postMessage(sent++);
          else if (step === "move") port = structuredClone(port, { transfer: [port] });
          else await new Promise((done) => setTimeout(done, 0));
        }
        port1.postMessage("last");
        const got: unknown[] = [];
        await new Promise<void>((done) => {
          port.onmessage = ({ data }) => (data === "last" ? done() : got.push(data));
        });
        port.close();
        if (got.length !== sent || got.some((item, index) => item !== index))
          throw new Error(`sent ${sent}, got ${got.join()}`);
      },
    ) as never,
  );
  worker.terminate();
}
