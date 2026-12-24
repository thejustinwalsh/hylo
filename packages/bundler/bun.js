// The Bun plugin. An installed package has it compiled in dist/, and a
// checkout runs the TypeScript source.
import { existsSync } from "node:fs";

const built = new URL("./dist/packages/bundler/src/bun.js", import.meta.url);
const module = await import(
  existsSync(built) ? built.href : new URL("./src/bun.ts", import.meta.url).href
);
export const native = module.native;
