import { expect, test } from "vitest";
import { orderTyped } from "../../host/runtime/hermes/phone/order-typed.ts";

const press = (key: string, down: boolean, code = "Key" + key.toUpperCase()) =>
  ({
    key,
    code,
    down,
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
  }) as never;
const tap = (key: string, code?: string) => [press(key, true, code), press(key, false, code)];
const show = (events: object[]) =>
  events.map((event) =>
    "text" in event ? `'${event.text}'` : (event as any).key + ((event as any).down ? "+" : "-"),
  );
const order = (events: object[]) => {
  const { ready, rest } = orderTyped(events as never);
  return [show(ready).join(" "), show(rest).join(" ")];
};

test("a key of the keyboard on the screen gets its text", () => {
  expect(order([...tap("a"), { text: "a" }])).toEqual(["a+ 'a' a-", ""]);
});
test("so do two keys with one text", () => {
  expect(order([...tap("a"), ...tap("b"), { text: "ab" }])).toEqual(["a+ 'a' a- b+ 'b' b-", ""]);
});
test("a capital letter keeps its shift key", () => {
  const events = [
    press("Shift", true, "ShiftLeft"),
    ...tap("A"),
    press("Shift", false, "ShiftLeft"),
  ];
  expect(order([...events, { text: "A" }])).toEqual(["Shift+ A+ 'A' A- Shift-", ""]);
});
test("a real keyboard's order stays", () => {
  expect(order([press("a", true), { text: "a" }, press("a", false)])).toEqual(["a+ 'a' a-", ""]);
});
test("a word with a letter that no key has is typed once", () => {
  expect(order([...tap("h"), ...tap("i"), { text: "h\u00e9i" }])).toEqual(["'h\u00e9i'", ""]);
});
test("a key whose text is not here yet waits", () => {
  expect(order([...tap("Backspace", "Backspace"), ...tap("a")])).toEqual([
    "Backspace+ Backspace-",
    "a+ a-",
  ]);
});
test("text that an input method composes types no key", () => {
  const composing = { text: "に", caret: [1, 1] };
  expect(order([...tap("n"), ...tap("i"), composing])).toEqual(["n+ n- i+ i- 'に'", ""]);
  expect(order([composing, { text: "に" }])).toEqual(["'に' 'に'", ""]);
});
