// Runs audio-cases.mjs in Chrome and in the native document, and compares the results.
import { audio } from "../webgpu/audio/provider.ts";
import { AudioElement, newAudio, setAudioContext, supportMediaElements } from "./audio-element.ts";
// @ts-expect-error the cases are plain JavaScript, which Node also runs
import { cases, setup } from "./audio-cases.mjs";
import { DomDocument, DomElement, getComputedStyle } from "./dom.ts";

const only = Bun.argv[2];
const chrome = Bun.spawn(["node", new URL("audio-browser.mjs", import.meta.url).pathname], {
  stderr: "inherit",
});
const NativeContext = audio.AudioContext as new (settings?: object) => object;
// In real time, but without a sound device.
class SilentContext extends NativeContext {
  constructor() {
    super({ sinkId: { type: "none" } });
  }
}
setAudioContext(SilentContext);
supportMediaElements(NativeContext);

const results: string[] = [];
for (const [, code] of cases as [string, string][]) {
  const document = new DomDocument(
    "<!doctype html><button>x</button>",
    { pixelWidth: 400, pixelHeight: 300, scale: 1 },
    (owner, handle, tag) =>
      tag === "audio" ? new AudioElement(owner, handle) : new DomElement(owner, handle),
  );
  Object.assign(globalThis, {
    AudioContext: SilentContext,
    getComputedStyle,
    Audio: function (url?: string) {
      return newAudio(document, url);
    },
  });
  results.push(
    await new Function("document", `return (async () => { ${setup + code} })()`)(document).then(
      (value: unknown) => JSON.stringify(value) ?? "undefined",
      String,
    ),
  );
}
const expected = JSON.parse(await new Response(chrome.stdout).text()) as string[];
let failed = 0;
for (const [index, [name]] of (cases as [string, string][]).entries()) {
  if (results[index] === expected[index] || (only && only !== name)) continue;
  failed++;
  console.error(`${name}\n  Chrome: ${expected[index]}\n  native: ${results[index]}`);
}
console.log(`${cases.length - failed} of ${cases.length} audio cases are the same as in Chrome`);
process.exit(failed ? 1 : 0);
