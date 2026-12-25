// Passes the window's input to the document. Blitz finds the targets, sends the
// DOM events and does what a browser does with them.
import type { PointerFeed, KeyboardFeed } from "ubrowser/core";
import type { NativeWindow } from "../webgpu/native-window.ts";
import type { DomDocument } from "./dom.ts";

type Window = Pick<NativeWindow, "keys" | "setTextInput">;

export function documentPointer(document: DomDocument, feed: PointerFeed): PointerFeed {
  return {
    ...feed,
    drain: () =>
      feed.drain({
        move: (event) => document.pointerInput("move", event),
        down: (event) => document.pointerInput("down", event),
        up: (event) => document.pointerInput("up", event),
        cancel: (event) => document.pointerInput("cancel", event),
        wheel: (event) => document.wheelInput(event),
        leave: () => document.pointerLeft(),
      }),
  };
}

export function documentKeyboard(document: DomDocument, window: Window, clipboard: { text: string }): KeyboardFeed {
  function copyAndPaste() {
    const copied = document.takeCopied();
    if (copied !== null) clipboard.text = copied;
    if (document.wantsPaste) document.textInput(clipboard.text, true);
  }
  return {
    drain() {
      const events = [...window.keys()];
      for (let i = 0; i < events.length; i++) {
        const event = events[i]!;
        if ("text" in event) {
          if (event.caret) document.composeInput(event.text, event.caret);
          else document.textInput(event.text);
          continue;
        }
        const { down, ...key } = event;
        // The system reports the text of a key right after the key.
        const next = events[i + 1];
        const typed = down && key.key.length === 1 && next && "text" in next && !next.caret ? next.text : "";
        if (typed) i++;
        document.keyInput(down, key, typed);
        copyAndPaste();
      }
      if (!document.typing) return window.setTextInput();
      const { left, top, width, height } = document.activeElement.getBoundingClientRect();
      window.setTextInput({ x: left, y: top, width, height });
    },
  };
}
