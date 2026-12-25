// wasm-find.ts <output folder> <files and folders of the page...>: finds the WebAssembly
// modules of a page, writes each one as <hash>.wasm, and prints the files. It knows .wasm
// files, and base64 in scripts and pages, alone or in a data URL. A module in another form,
// such as a compressed one, or one that comes from the network, is not found. The app then
// throws a CompileError that says so.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wasmHash } from "./wasm-build.ts";

/** The first bytes of every module, which base64 always writes in the same way. */
const start = "AGFzbQEAAAA";

export function findWasm(paths: string[]): Map<string, { bytes: Uint8Array; from: string }> {
  const found = new Map<string, { bytes: Uint8Array; from: string }>();
  const add = (bytes: Uint8Array, from: string) => {
    if (bytes.length < 9 || bytes[0] !== 0 || bytes[1] !== 97 || bytes[2] !== 115) return;
    const hash = wasmHash(bytes);
    if (!found.has(hash)) found.set(hash, { bytes, from });
  };
  const visit = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path).sort())
        if (name !== "node_modules") visit(join(path, name));
    } else if (/\.wasm$/i.test(path)) {
      add(new Uint8Array(readFileSync(path)), path);
    } else if (/\.([cm]?js|html?|json|css|svg)$/i.test(path)) {
      const text = readFileSync(path, "latin1");
      for (let at = text.indexOf(start); at >= 0; at = text.indexOf(start, at + 1)) {
        const base64 = /[A-Za-z0-9+/]+/y;
        base64.lastIndex = at;
        add(new Uint8Array(Buffer.from(base64.exec(text)![0], "base64")), path);
      }
    }
  };
  paths.forEach(visit);
  return found;
}

if (import.meta.main) {
  const [out, ...paths] = process.argv.slice(2);
  if (!out || !paths.length) throw new Error("wasm-find.ts <output folder> <files and folders...>");
  mkdirSync(out, { recursive: true });
  for (const [hash, { bytes, from }] of findWasm(paths)) {
    const file = join(out, `${hash}.wasm`);
    writeFileSync(file, bytes);
    console.error(`${file}: ${bytes.length} bytes, in ${from}`);
    console.log(file);
  }
}
