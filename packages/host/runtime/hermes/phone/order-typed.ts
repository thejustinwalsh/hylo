import type { NativeWindow } from "../../../webgpu/native-window.ts";

export type Input = ReturnType<NativeWindow["keys"]> extends Generator<infer Item> ? Item : never;
type Key = Exclude<Input, { text: string }>;

const isKey = (item: Input | undefined): item is Key => !!item && "down" in item;
const prints = (item: Input | undefined): item is Key =>
  isKey(item) && item.down && item.key.length === 1 && !item.ctrlKey && !item.metaKey;

/**
 * SDL makes keys for what the keyboard on the screen types, and gives the text only
 * after them: "a" down, "a" up, the text "a". input.ts expects a key's text right
 * after its press, as real keyboards give it. Returns too what has to wait, because
 * its text is not here yet.
 */
export function orderTyped(events: Input[]): { ready: Input[]; rest: Input[] } {
  const ready: Input[] = [];
  let from = 0;
  for (const [index, item] of events.entries()) {
    if (isKey(item)) continue;
    const keys = events.slice(from, index);
    from = index + 1;
    // An input method composes this text, and no key has typed it.
    if ("caret" in item) {
      ready.push(...keys, item);
      continue;
    }
    const pressed = keys.filter(prints);
    if (pressed.map(({ key }) => key).join("") === item.text)
      for (const key of keys) ready.push(key, ...(prints(key) ? [{ text: key.key }] : []));
    else {
      // A whole word, with a letter that no key has. The text alone types it.
      const typed = new Set(pressed.map(({ code }) => code));
      ready.push(...keys.filter((key) => !isKey(key) || !typed.has(key.code)), item);
    }
  }
  const after = events.slice(from);
  const waits = after.findIndex(prints);
  if (waits < 0) return { ready: [...ready, ...after], rest: [] };
  return { ready: [...ready, ...after.slice(0, waits)], rest: after.slice(waits) };
}
