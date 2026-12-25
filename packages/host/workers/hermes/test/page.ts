// The entry of a built page on Hermes, without a window. stage.ts wrote the table.
import { native } from "../../../runtime/hermes/native.ts";
import { installWorkers, resolve } from "../../worker.ts";
import { endThread } from "../threads.ts";
import { moduleOf } from "./worker-table.ts";

const href = `file://${native.files()}index.html`;
// Vite's first lines ask this of the document.
const document = { createElement: () => ({ relList: { supports: () => true } }) };
Object.assign(globalThis, { window: globalThis, location: new URL(href), document });
installWorkers({ href, base: href, module: (path) => moduleOf(path, href) });
// The host's page does this in an app: /file is in the app's folder.
const { fetch, Request } = globalThis;
const address = (input: unknown) =>
  typeof input === "string" || input instanceof URL
    ? resolve(String(input), href, href).href
    : input;
Object.assign(globalThis, {
  fetch: (input: string, init?: RequestInit) => fetch(address(input) as string, init),
  Request: class extends Request {
    constructor(input: string, init?: RequestInit) {
      super(address(input) as string, init);
    }
  },
});
// The tests end with this line.
const { log } = console;
console.log = (...values) => {
  log(...values);
  if (values[0] === "worker: end") endThread();
};
