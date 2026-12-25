import { expect, test } from "vitest";
import { contains, replaceEach, restoreEach } from "../../host/workers/stand-ins.ts";

class Picture {
  constructor(readonly name: string) {}
}
const isPicture = (value: object) => value instanceof Picture;

/** Sends a value through the engine's clone with stand-ins, as postMessage does. */
function send(value: unknown, transfer: ArrayBuffer[] = []) {
  const stands: object[] = [];
  const names: string[] = [];
  const replaced = replaceEach(value, isPicture, (picture) => {
    const stand = {};
    stands.push(stand);
    names.push((picture as Picture).name);
    return stand;
  });
  const message = structuredClone({ stands, value: replaced }, { transfer });
  const real = new Map(message.stands.map((stand, index) => [stand, new Picture(names[index]!)]));
  return { got: restoreEach(message.value, real) as any, count: stands.length };
}
const picture = new Picture("a");

test("an object without a prototype, and one whose valueOf is no function", () => {
  const bare = Object.assign(Object.create(null), { x: 1, picture });
  const { got, count } = send({ picture, bare, own: { valueOf: 3, y: 2 } });
  expect(got.picture).toEqual(picture);
  expect(got.bare.x).toBe(1);
  expect(got.bare.picture).toBe(got.picture);
  expect(got.own).toEqual({ valueOf: 3, y: 2 });
  expect(count).toBe(1);
});

test("boxed values, errors and the language's classes arrive as the clone makes them", () => {
  const values = {
    number: Object(5),
    text: Object("five"),
    yes: Object(true),
    big: Object(5n),
    date: new Date(5),
    pattern: /a/gi,
    error: new RangeError("far"),
  };
  const { got } = send({ picture, ...values });
  expect(got).toEqual({ picture, ...values });
  expect(got.number).toBeInstanceOf(Number);
  expect(got.text).toBeInstanceOf(String);
  expect(got.big).toBeInstanceOf(BigInt);
  expect(got.error).toBeInstanceOf(RangeError);
  expect(() => send({ picture, symbol: Object(Symbol("s")) })).toThrow();
  expect(() => send({ picture, run() {} })).toThrow();
});

test("a class instance arrives as a plain object, also with its own valueOf", () => {
  class Amount {
    inside = picture;
    valueOf() {
      return 7;
    }
  }
  const { got } = send(new Amount());
  expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
  expect(got.inside).toBeInstanceOf(Picture);
});

test("a cycle, and one object in two places", () => {
  const value: Record<string, any> = { picture, list: [picture], part: { deep: picture } };
  value.self = value;
  value.again = value.part;
  const { got, count } = send(value);
  expect(got.self).toBe(got);
  expect(got.again).toBe(got.part);
  expect(got.list[0]).toBe(got.picture);
  expect(got.part.deep).toBe(got.picture);
  expect(count).toBe(1);
});

test("a key and a value of a Map, and an entry of a Set, in their order", () => {
  const map = new Map<unknown, unknown>([
    ["first", 1],
    [picture, "key"],
    ["last", new Set([1, picture, 2])],
  ]);
  const { got } = send(map);
  expect([...got.values()].slice(0, 2)).toEqual([1, "key"]);
  const [first, key, last] = got.keys();
  expect([first, last]).toEqual(["first", "last"]);
  expect(key).toEqual(picture);
  expect([...got.get("last")]).toEqual([1, key, 2]);
});

test("a buffer in the message and the transfer list moves once", () => {
  const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
  const { got } = send({ picture, buffer, view: new Uint8Array(buffer, 1, 2) }, [buffer]);
  expect(buffer.byteLength).toBe(0);
  expect(got.buffer.byteLength).toBe(4);
  expect(got.view.buffer).toBe(got.buffer);
  expect([...got.view]).toEqual([2, 3]);
});

test("the look for a picture changes nothing and calls no getter", () => {
  const trap = {
    get late() {
      throw new Error("read");
    },
  };
  const cycle: Record<string, unknown> = { trap };
  cycle.self = cycle;
  expect(contains(cycle, isPicture)).toBe(false);
  expect(contains({ cycle, deep: [new Map([[picture, 1]])] }, isPicture)).toBe(true);
  expect(contains(Object.assign(Object.create(null), { picture }), isPicture)).toBe(true);
  const value = { picture, list: [1, picture] };
  send(value);
  expect(value.list[1]).toBe(picture);
});
