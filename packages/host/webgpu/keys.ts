import type { KeyEventInit } from "ubrowser/core";

export type NativeKey = KeyEventInit & { down: boolean };

// SDL scancodes are USB HID usage IDs, which identify physical keys as
// KeyboardEvent.code does.
const codes: Record<number, string> = {
  40: "Enter",
  41: "Escape",
  42: "Backspace",
  43: "Tab",
  44: "Space",
  45: "Minus",
  46: "Equal",
  47: "BracketLeft",
  48: "BracketRight",
  49: "Backslash",
  51: "Semicolon",
  52: "Quote",
  53: "Backquote",
  54: "Comma",
  55: "Period",
  56: "Slash",
  57: "CapsLock",
  73: "Insert",
  74: "Home",
  75: "PageUp",
  76: "Delete",
  77: "End",
  78: "PageDown",
  79: "ArrowRight",
  80: "ArrowLeft",
  81: "ArrowDown",
  82: "ArrowUp",
  84: "NumpadDivide",
  85: "NumpadMultiply",
  86: "NumpadSubtract",
  87: "NumpadAdd",
  88: "NumpadEnter",
  98: "Numpad0",
  99: "NumpadDecimal",
  224: "ControlLeft",
  225: "ShiftLeft",
  226: "AltLeft",
  227: "MetaLeft",
  228: "ControlRight",
  229: "ShiftRight",
  230: "AltRight",
  231: "MetaRight",
};
for (let i = 0; i < 26; i++) codes[4 + i] = "Key" + String.fromCharCode(65 + i);
for (let i = 0; i < 9; i++) {
  codes[30 + i] = "Digit" + (i + 1);
  codes[89 + i] = "Numpad" + (i + 1);
}
codes[39] = "Digit0";
for (let i = 0; i < 12; i++) codes[58 + i] = "F" + (i + 1);

const numpadKeys: Record<string, string> = {
  Divide: "/",
  Multiply: "*",
  Subtract: "-",
  Add: "+",
  Decimal: ".",
};

function keyName(code: string, keycode: number): string {
  if (code.startsWith("Numpad") && code !== "NumpadEnter") {
    const name = code.slice(6);
    return numpadKeys[name] ?? name;
  }
  // SDL uses the Unicode value for keys that print a character.
  if (keycode >= 0x20 && keycode < 0x40000000 && keycode !== 0x7f)
    return String.fromCodePoint(keycode);
  return code.replace(/^(Control|Shift|Alt|Meta)(Left|Right)$/, "$1").replace("NumpadEnter", "Enter");
}

export const modifiersFromSdl = (modifiers: number) => ({
  shiftKey: (modifiers & 0x0003) !== 0,
  ctrlKey: (modifiers & 0x00c0) !== 0,
  altKey: (modifiers & 0x0300) !== 0,
  metaKey: (modifiers & 0x0c00) !== 0,
});

export function keyFromSdl(
  scancode: number,
  keycode: number,
  modifiers: number,
  down: boolean,
  repeat: boolean,
): NativeKey {
  const code = codes[scancode] ?? "";
  return {
    key: keyName(code, keycode) || "Unidentified",
    code,
    ...modifiersFromSdl(modifiers),
    down,
    repeat,
  };
}
