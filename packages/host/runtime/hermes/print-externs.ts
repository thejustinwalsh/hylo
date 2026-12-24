// print-externs.ts <folder of wgpu-bun> <output folder> [more tables.ts]: writes externs.js and
// externs.h, the calls of every C function that a Hermes app links. The tables
// are the ones that Bun gives to bun:ffi.
import { join, resolve } from "node:path";
import { pipelineSymbols, windowSymbols } from "../../webgpu/window-symbols.ts";
import { domSymbols } from "../../blitz-dom/dom-symbols.ts";
import { externs } from "./externs.ts";
import { shimSymbols } from "./wgpu-shim-symbols.ts";

const [wgpuFolder, output, more] = process.argv.slice(2) as [string, string, string?];
const wgpu = await import(join(wgpuFolder, "src/ffi/symbols.ts"));
const { script, header } = externs([
  windowSymbols,
  pipelineSymbols,
  domSymbols,
  wgpu.SYMBOLS,
  wgpu.WGPU_NATIVE_ONLY_SYMBOLS,
  shimSymbols,
  ...(more ? (await import(resolve(more))).tables : []),
]);
await Bun.write(join(output, "externs.js"), script);
await Bun.write(join(output, "externs.h"), header);
