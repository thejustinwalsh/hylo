import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  audioSymbols,
  pipelineSymbols,
  shaderSymbols,
  windowSymbols,
} from "../../host/webgpu/window-symbols.ts";
import { domSymbols, sharedSymbols } from "../../host/blitz-dom/dom-symbols.ts";
import type { NativeType } from "../../host/runtime/symbols.ts";

// A wrong row corrupts memory without an error, so compare each with the C code.
const types: Record<string, NativeType> = {
  void: "void",
  bool: "bool",
  float: "f32",
  int: "i32",
  int32_t: "i32",
  uint32_t: "u32",
  uint64_t: "u64",
  WGPUTextureUsage: "u64",
};

function declared(source: string) {
  const found = new Map<string, { args: NativeType[]; returns: NativeType }>();
  const native = (text: string, returns = false): NativeType => {
    const words = text.replace(/\bconst\b/g, "").trim();
    if (words.includes("*")) return returns && /^char/.test(words) ? "cstring" : "ptr";
    const [type = ""] = words.split(/\s+/);
    return types[type] ?? (/^WGPU/.test(type) ? "ptr" : (`unknown ${type}` as NativeType));
  };
  const pattern = /^(?!static)([\w][\w\s*]*?)\b(hylo_\w+)\(([^)]*)\)\s*\{/gm;
  for (const [, returns, name, args] of source.matchAll(pattern))
    found.set(name!, {
      args: args!.trim() === "void" ? [] : args!.split(",").map((arg) => native(arg)),
      returns: native(returns!, true),
    });
  return found;
}

describe("the tables of C functions", () => {
  const read = (name: string) =>
    readFileSync(new URL("../../host/webgpu/" + name, import.meta.url), "utf8");
  const functions = declared(
    ["window.c", "surface.c", "shaders.m", "audio-device.c"].map(read).join("\n"),
  );

  it.each(
    Object.entries({ ...windowSymbols, ...shaderSymbols, ...audioSymbols, ...pipelineSymbols }),
  )("declares %s as the C code does", (name, symbol) => {
    expect(functions.get(name)).toEqual(symbol);
  });
});

/** The exported functions of a Rust file, also those in the `api` macro. */
function exported(source: string) {
  const found = new Map<string, { args: NativeType[]; returns: NativeType }>();
  const native = (type: string): NativeType =>
    /^(\*|Listener$)/.test(type) ? "ptr" : (type as NativeType);
  const pattern = /^(    fn|pub unsafe extern "C" fn) (\w+)\(([^)]*)\)(?: -> ([^{]+?))? \{/gm;
  for (const [, , name, args, returns] of source.matchAll(pattern)) {
    const types = args!
      .split(",")
      .map((arg) => arg.trim())
      .filter(Boolean)
      // The macro gives `dom` its type.
      .map((arg) => (/^_?dom$/.test(arg) ? "ptr" : native(arg.split(": ")[1] ?? "")));
    found.set(name!, { args: types, returns: returns ? native(returns) : "void" });
  }
  return found;
}

describe("the tables of the document's functions", () => {
  const read = (name: string) =>
    exported(readFileSync(new URL("../../host/blitz-dom/src/" + name, import.meta.url), "utf8"));
  const files = ["lib.rs", "cssom.rs", "events.rs", "shared.rs"];
  const functions = new Map(files.flatMap((name) => [...read(name)]));

  it.each(Object.entries({ ...domSymbols, ...sharedSymbols }))(
    "declares %s as the Rust code does",
    (name, symbol) => {
      expect(functions.get(name)).toEqual(symbol);
    },
  );
});
