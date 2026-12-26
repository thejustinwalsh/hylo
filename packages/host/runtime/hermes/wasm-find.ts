// wasm-find.ts <output folder> <files and folders of the page...>: finds the WebAssembly
// modules of a page, writes each one as <hash>.wasm, and prints the files. It knows .wasm
// files, and base64 in scripts and pages, alone or in a data URL. A module in another form,
// such as a compressed one, or one that comes from the network, is not found. The app then
// throws a CompileError that says so.
//
// The app has the machine code, so it does not need the bytes. useStubs puts a stub in the place
// of each module: a valid module of 36 bytes that only names the linked one. A loader reads or
// decodes that instead of megabytes, and does not change.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wasmHash } from "./wasm-build.ts";
import { stubOf } from "./wasm-stub.ts";

/** The first bytes of every module, which base64 always writes in the same way. */
const start = "AGFzbQEAAAA";
const scripts = /\.([cm]?js|html?|json|css|svg)$/i;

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
    } else if (scripts.test(path)) {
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

/**
 * Put a stub in the place of each module of `found` in these files. A script keeps its length, as
 * its source map needs: spaces follow the shorter text. A module whose text goes on after the
 * base64, or that is only a part of a longer text, stays. So does a small one, where a stub gains
 * nothing. Code that reads the bytes itself sees the stub: its length, or its hash.
 */
export function useStubs(paths: string[], found: ReadonlyMap<string, { bytes: Uint8Array }>): void {
  const stubFor = (bytes: Uint8Array) => {
    if (bytes.length < 4096) return undefined;
    const hash = wasmHash(bytes);
    return found.has(hash) ? stubOf(hash, bytes.length) : undefined;
  };
  const visit = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) if (name !== "node_modules") visit(join(path, name));
    } else if (/\.wasm$/i.test(path)) {
      const stub = stubFor(new Uint8Array(readFileSync(path)));
      if (stub) writeFileSync(path, stub);
    } else if (/\.([cm]?js|json)$/i.test(path)) {
      const text = readFileSync(path, "latin1");
      const changed = text.replace(
        /(["'`])((?:data:[\w/.;=+-]*;base64,)?)(AGFzbQEAAAA[A-Za-z0-9+/]*)(=*)\1/g,
        (all, quote: string, before: string, base64: string) => {
          const stub = stubFor(new Uint8Array(Buffer.from(base64, "base64")));
          if (!stub) return all;
          const short = quote + before + Buffer.from(stub).toString("base64") + quote;
          return short.padEnd(all.length);
        },
      );
      if (changed !== text) writeFileSync(path, changed, "latin1");
    }
  };
  paths.forEach(visit);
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
