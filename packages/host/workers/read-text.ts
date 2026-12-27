import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import { appFile } from "./app-files.ts";

/** The text at an address, now, as importScripts needs it. */
export function read(href: string): string {
  if (href.startsWith("data:")) {
    const [, head, body] = /^data:([^,]*),(.*)$/s.exec(href)!;
    const bytes = decodeURIComponent(body!);
    return /;base64$/i.test(head!) ? Buffer.from(bytes, "base64").toString() : bytes;
  }
  if (href.startsWith("blob:")) {
    // The bytes are in memory, so the promise has its value already.
    const text = Bun.peek(resolveObjectURL(href)?.text());
    if (typeof text !== "string") throw new Error("The blob is gone");
    return text;
  }
  return readFileSync(appFile(new URL(href)), "utf8");
}
