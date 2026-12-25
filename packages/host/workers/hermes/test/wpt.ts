// The page of ../../test/wpt.ts on Hermes. The engine compiles the tests' text itself.
import { native } from "../../../runtime/hermes/native.ts";
import { bytesOf } from "../../../runtime/hermes/apis/blob.ts";
import { installWorkers } from "../../worker.ts";
import { endThread } from "../threads.ts";
import { read } from "./read-text.ts";

const [script, address, root] = JSON.parse(native.env("WPT")!) as [string, string, string];
const href = "file://" + address;
installWorkers({ href, base: `file://${root}/index.html`, module: () => "wpt-worker" });
// Blob addresses belong to one thread here, so the text itself is in the address.
URL.createObjectURL = (blob) =>
  "data:text/javascript," + encodeURIComponent(new TextDecoder().decode(bytesOf(blob)));
Object.assign(globalThis, { location: new URL(href), process: { exit: endThread } });
setTimeout(endThread, 12_000);
(0, eval)(read("file://" + script));
