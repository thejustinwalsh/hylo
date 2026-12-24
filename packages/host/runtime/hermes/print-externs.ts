// print-externs.ts <folder of wgpu-bun>: the calls of every C function that a
// Hermes app links. The tables are the ones that Bun gives to bun:ffi.
import { join } from "node:path";
import { pipelineSymbols, windowSymbols } from "../../webgpu/window-symbols.ts";
import { externs } from "./externs.ts";
import { shimSymbols } from "./wgpu-shim-symbols.ts";

const wgpu = await import(join(process.argv[2]!, "src/ffi/symbols.ts"));
process.stdout.write(
  externs([
    windowSymbols,
    pipelineSymbols,
    wgpu.SYMBOLS,
    wgpu.WGPU_NATIVE_ONLY_SYMBOLS,
    shimSymbols,
  ]),
);
