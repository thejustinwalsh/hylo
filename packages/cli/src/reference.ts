// Run the trusted input in a bounded Node process. Keep its stdout separate from the result.
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [, , source, name] = process.argv;
if (!source || !name) throw new Error("Missing reference entry.");
const mod = await import(pathToFileURL(source).href);
if (typeof mod[name] !== "function")
  throw new Error(`Node could not find exported function ${name}.`);
const value = mod[name]();
if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
  throw new Error("The Node reference must return a safe integer other than negative zero.");
}
writeSync(3, String(value));
