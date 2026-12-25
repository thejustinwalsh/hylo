// WebAssembly. The engine compiles a module's bytes when the program runs. A module that the
// build compiled to machine code is linked into the app, under the name that the hash of its
// bytes gives, and is used in place of them. So a loader such as three.js's does not change.
import { native } from "../native.ts";
import type { Response } from "./fetch.ts";

type Module = object;
type Instance = { readonly exports: Record<string, unknown> };
type Bytes = ArrayBuffer | ArrayBufferView;
interface ModuleClass {
  new (bytes: Bytes): Module;
  fromNativeUnit(name: string): Module;
  exports(module: Module): unknown[];
  imports(module: Module): unknown[];
}
interface Engine {
  Module: ModuleClass;
  Instance: new (module: Module, imports?: object) => Instance;
  compile(bytes: Bytes): Promise<Module>;
}

const linked = (engine: Engine, bytes: Bytes): Module | undefined => {
  if (!bytes || typeof bytes !== "object" || !(bytes.byteLength > 0)) return undefined;
  try {
    return engine.Module.fromNativeUnit(
      "wasm_" + native.hash(native.address(bytes), bytes.byteLength),
    );
  } catch {
    return undefined; // The app has no such unit, or these are not bytes.
  }
};

/** Changes the engine's own object. Without WebAssembly in the engine, this does nothing. */
export function installWasm(engine: Engine | undefined): boolean {
  if (!engine?.Module.fromNativeUnit) return false;
  const { Module, compile } = engine;
  const compileBytes = async (bytes: Bytes) =>
    linked(engine, bytes) ?? (await compile.call(engine, bytes));
  const instantiate = async (source: Bytes | Module, imports?: object) => {
    if (source instanceof Module) return new engine.Instance(source, imports);
    const module = await compileBytes(source as Bytes);
    return { module, instance: new engine.Instance(module, imports) };
  };
  const bytesOf = async (source: Response | Promise<Response>) => {
    const response = await source;
    if (!response.ok)
      throw new TypeError(`WebAssembly: ${response.url} has the status ${response.status}`);
    const type = response.headers.get("content-type")?.trim().toLowerCase();
    if (type !== "application/wasm")
      throw new TypeError(
        `WebAssembly: ${response.url} is ${type || "of no type"}, not application/wasm`,
      );
    return response.arrayBuffer();
  };
  const own = {
    // Its objects are the engine's, so instanceof and the static functions work.
    Module: new Proxy(Module, {
      construct: (_, [bytes]) => linked(engine, bytes as Bytes) ?? new Module(bytes as Bytes),
    }),
    compile: compileBytes,
    instantiate,
    compileStreaming: async (source: Response) => compileBytes(await bytesOf(source)),
    instantiateStreaming: async (source: Response, imports?: object) =>
      instantiate(await bytesOf(source), imports),
  };
  for (const [name, value] of Object.entries(own))
    Object.defineProperty(engine, name, { value, configurable: true, writable: true });
  return true;
}
