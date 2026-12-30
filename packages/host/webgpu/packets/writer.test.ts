import { expect, test } from "bun:test";
import { RenderPassWriter, type SlowPass } from "./writer.ts";

function capture() {
  const events: unknown[][] = [];
  const packets: { words: number[]; objects: object[] }[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      events.push([name, ...args]);
    };
  const slow: SlowPass = {
    setPipeline: record("pipeline"),
    setBindGroup: record("bind"),
    setVertexBuffer: record("vertex"),
    setIndexBuffer: record("index"),
    draw: record("draw"),
    drawIndexed: record("indexed"),
    end: record("end"),
  };
  const writer = new RenderPassWriter((words, objects) => {
    events.push(["packet", words.length / 6]);
    packets.push({ words: Array.from(words), objects: Array.from(objects) });
  }, slow);
  return { writer, packets, events, slow };
}

test("all opcodes match the native fixture and preserve object identity", async () => {
  const { writer, packets, events } = capture();
  const resources = [{}, {}, {}, {}] as const;
  writer.setPipeline(resources[0]);
  writer.setBindGroup(1, resources[1]);
  writer.setVertexBuffer(2, resources[2], 16, 64);
  writer.setIndexBuffer(resources[3], "uint32", 8);
  writer.draw(3, 2, 1);
  writer.drawIndexed(6, 1, 2, -2, 3);
  writer.end();
  expect(events).toEqual([["packet", 6], ["end"]]);
  const packet = packets[0]!;
  expect(packet.objects.length).toBe(4);
  resources.forEach((object, i) => expect(packet.objects[i]).toBe(object));
  expect(packet.words).toEqual([
    1, 1, 0, 0, 0, 0, 2, 2, 1, 0, 0, 0, 3, 3, 2, 16, 64, 0, 4, 4, 2, 8, 0, 1, 5, 3, 2, 1, 0, 0, 6,
    6, 1, 2, 0xfffffffe, 3,
  ]);
  const bytes = new Uint8Array(Uint32Array.from(packet.words).buffer);
  expect(bytes[0]).toBe(1); // Native little endian.
  const binary = Bun.env.PACKET_FIXTURE;
  if (binary) await Bun.write(binary, bytes);
});

test("no interning, null bindings have no IDs, exact zero differs from omitted size", () => {
  const { writer, packets } = capture();
  const buffer = {};
  writer.setBindGroup(3, null);
  writer.setVertexBuffer(4, null);
  writer.setVertexBuffer(1, buffer, 0, 0);
  writer.setIndexBuffer(buffer, "uint16");
  writer.draw(5);
  writer.drawIndexed(7);
  writer.flush();
  const { words, objects } = packets[0]!;
  expect(objects.length).toBe(2);
  for (const value of objects) expect(value).toBe(buffer);
  expect(words).toEqual([
    2, 0, 3, 0, 0, 0, 3, 0, 4, 0, 0, 1, 3, 1, 1, 0, 0, 0, 4, 2, 1, 0, 0, 1, 5, 5, 1, 0, 0, 0, 6, 7,
    1, 0, 0, 0,
  ]);
});

test("full packet emitted immediately, reused storage has clean padding and fresh resource IDs", () => {
  const { writer, packets, events } = capture();
  const object = {};
  writer.flush();
  for (let i = 0; i < 256; i++) writer.setVertexBuffer(i, object, 100);
  expect(events).toEqual([["packet", 256]]);
  expect(packets[0]!.objects.length).toBe(256);
  expect(packets[0]!.words.slice(-6)).toEqual([3, 256, 255, 100, 0, 1]);
  writer.setPipeline(object);
  writer.flush();
  writer.flush();
  expect(packets[1]!.words).toEqual([1, 1, 0, 0, 0, 0]);
  expect(packets[1]!.objects.length).toBe(1);
  expect(events).toEqual([
    ["packet", 256],
    ["packet", 1],
  ]);
});

test("slow calls drain earlier commands and preserve input without truncating or iterating", () => {
  const { writer, events } = capture();
  const group = {};
  const offsets = new Uint32Array([7, 8]);
  const iterable = {
    *[Symbol.iterator](): Generator<number> {
      throw new Error("consumed");
    },
  };
  writer.draw(3);
  writer.setBindGroup(2, group, offsets, 1, 1);
  writer.drawIndexed(1);
  writer.setBindGroup(0, group, iterable);
  writer.draw(2);
  writer.setVertexBuffer(1, group, 2 ** 32);
  writer.draw(1);
  writer.setIndexBuffer(group, "uint16", 0, 2 ** 32);
  writer.end();
  expect(events).toEqual([
    ["packet", 1],
    ["bind", 2, group, offsets, 1, 1],
    ["packet", 1],
    ["bind", 0, group, iterable],
    ["packet", 1],
    ["vertex", 1, group, 2 ** 32, undefined],
    ["packet", 1],
    ["index", group, "uint16", 0, 2 ** 32],
    ["end"],
  ]);
});

test("u32/i32 endpoints pack, invalid scalars and raw pointer values delegate", () => {
  const { writer, events, packets } = capture();
  const max = 0xffffffff;
  writer.drawIndexed(max, max, max, -2147483648, max);
  writer.drawIndexed(0, 0, 0, 2147483647, 0);
  writer.setVertexBuffer(0, {}, max, max);
  writer.draw(-1);
  writer.draw(3, 1, 1.5);
  writer.draw(3, 1, 0, Infinity);
  writer.drawIndexed(6, 1, 0, 2147483648);
  writer.drawIndexed(6, 1, 0, -2147483649);
  writer.setPipeline(42 as unknown as object);
  writer.setIndexBuffer({}, "bad" as "uint16");
  writer.flush();
  expect(packets[0]!.words).toEqual([
    6,
    max,
    max,
    max,
    0x80000000,
    max,
    6,
    0,
    0,
    0,
    0x7fffffff,
    0,
    3,
    1,
    0,
    max,
    max,
    0,
  ]);
  expect(events).toEqual([
    ["packet", 3],
    ["draw", -1, 1, 0, 0],
    ["draw", 3, 1, 1.5, 0],
    ["draw", 3, 1, 0, Infinity],
    ["indexed", 6, 1, 0, 2147483648, 0],
    ["indexed", 6, 1, 0, -2147483649, 0],
    ["pipeline", 42],
    ["index", {}, "bad", 0, undefined],
  ]);
});

test("an exception during replay releases borrowed resources without replaying twice", () => {
  const { slow } = capture();
  let count = 0;
  const writer = new RenderPassWriter((words, resources) => {
    if (++count === 1) throw new Error("native failure");
    expect(resources.length).toBe(0);
    expect(Array.from(words)).toEqual([5, 3, 1, 0, 0, 0]);
  }, slow);
  writer.setPipeline({});
  expect(() => writer.flush()).toThrow("native failure");
  writer.flush();
  writer.draw(3);
  writer.end();
  expect(count).toBe(2);
});

test("invalid slots cannot bypass released resource checks on the slow path", () => {
  const { events, slow } = capture();
  const released = {};
  const writer = new RenderPassWriter(
    () => events.push(["packet"]),
    slow,
    (value) => {
      if (value === released) throw new TypeError("released");
      return true;
    }
  );
  writer.draw(3);
  expect(() => writer.setBindGroup(-1, released, [])).toThrow("released");
  expect(() => writer.setVertexBuffer(2 ** 32, released)).toThrow("released");
  expect(events).toEqual([]);
  writer.setBindGroup(-1, null);
  writer.setVertexBuffer(2 ** 32, null);
  expect(events).toEqual([
    ["packet"],
    ["bind", -1, null, undefined],
    ["vertex", 2 ** 32, null, 0, undefined],
  ]);
});
