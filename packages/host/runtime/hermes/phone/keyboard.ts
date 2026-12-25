// The phone's keyboard: when it opens, which one, and the order of what it types.
import type { DomDocument } from "../../../blitz-dom/dom.ts";
import type { NativeWindow } from "../../../webgpu/native-window.ts";
import { on, phone } from "./app.ts";
import { type Input, orderTyped } from "./order-typed.ts";

const kinds: Record<string, number> = { email: 1, password: 2, number: 3, tel: 3 };

const encoder = new TextEncoder();

/** The line before the caret. The keyboard's corrections and suggestions need it. */
function before(document: DomDocument): string {
  const field = document.activeElement;
  if (field.type === "password" || typeof field.value !== "string") return "";
  const text = field.value.slice(0, field.selectionStart ?? undefined);
  return text.slice(text.lastIndexOf("\n") + 1).slice(-200);
}

export function openKeyboard(window: NativeWindow, document: DomDocument): void {
  const { keys, setTextInput } = window;
  let held: Input[] = [];
  let frames = 0;
  window.keys = function* () {
    const events = [...held, ...keys.call(window)];
    held = [];
    // Without a field the system gives no text.
    if (!document.typing) return yield* events;
    const { ready, rest } = orderTyped(events);
    // The keys of a real keyboard can come without a text.
    if (rest.length && frames++ < 2) held = rest;
    else {
      ready.push(...rest);
      frames = 0;
    }
    yield* ready;
  };
  window.setTextInput = (area) => {
    if (area) {
      const field = document.activeElement;
      const kind = kinds[field.getAttribute("inputmode") ?? ""] ?? kinds[field.type] ?? 0;
      phone.hylo_phone_text_type(kind, field.localName === "textarea");
    }
    setTextInput.call(window, area);
    // `held` has text that the page does not have yet.
    if (area && !held.length) phone.hylo_phone_text_before(encoder.encode(before(document) + "\0"));
  };
  // The player closed the keyboard, and taps the field again.
  on("tap", () => {
    if (document.typing && !phone.hylo_phone_types()) window.setTextInput();
  });
}
