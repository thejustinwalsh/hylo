// The text of a script for workers/run-text.ts in an app of `hylo dev`.
import { native } from "../native.ts";

export function read(href: string): string {
  if (href.startsWith("data:")) {
    const [, head, body] = /^data:([^,]*),([^]*)$/.exec(href)!;
    const text = decodeURIComponent(body!);
    if (!/;base64$/i.test(head!)) return text;
    return new TextDecoder().decode(Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));
  }
  const text = native.dev!.shared(href);
  if (text === undefined)
    throw new Error(`On a phone importScripts takes only a Blob or a data URL, not ${href}`);
  return text;
}
