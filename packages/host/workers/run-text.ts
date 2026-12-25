// Runs a worker's script that exists only as text at run time: a Blob, a data
// URL or a file of the app that no build saw as a worker. Bun interprets it. A
// build adds this module, and the interpreter, only to an app that needs it.
import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hold, start } from "./scope.ts";
import { webScript } from "./web-script.ts";
import { resolve } from "./worker.ts";

/** The text at an address, now, as importScripts needs it. */
function read(href: string): string {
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
  return readFileSync(fileURLToPath(href), "utf8");
}
/** The name puts the address in the stack of an error. */
const run = (code: string, href: string) => (0, eval)(`${webScript(code)}\n//# sourceURL=${href}`);

await hold(async () => {
  const code = read(start.href);
  // Text cannot import: the app has no module loader for code that no build saw.
  if (start.type === "module") await run(`(async () => { "use strict";${code}\n})()`, start.href);
  else {
    Object.assign(globalThis, {
      importScripts(...scripts: string[]) {
        for (const script of scripts) {
          let text: string;
          let href = script;
          try {
            ({ href } = resolve(String(script), start.href, start.base));
            text = read(href);
          } catch {
            throw new DOMException(`${script} did not load`, "NetworkError");
          }
          run(text, href);
        }
      },
    });
    run(code, start.href);
  }
});
