// WebAssembly. The build compiles the modules that it finds to machine code (wasm-find.ts and
// wasm-build.ts), and links them into the app. `new WebAssembly.Module(bytes)` finds a linked
// module by the hash of its bytes, so a loader such as three.js's does not change. Other
// modules do not run: iOS allows no new machine code, and Hermes has no WebAssembly.
import { native } from "../native.ts";
import { readStub } from "../wasm-stub.ts";
import type { Response } from "./fetch.ts";

type Bytes = ArrayBuffer | ArrayBufferView;
type Kind = "function" | "table" | "memory" | "global" | "tag";
type Limits = [number, number | null];
interface Item {
  name: string;
  kind: Kind;
  /** Of a function "ijf>d", of a global one of these letters. */
  type?: string;
  mutable?: boolean;
  limits?: Limits;
}
interface Shape {
  imports: (Item & { module: string })[];
  exports: Item[];
}
type Wasm = (...values: unknown[]) => unknown;
/** What JavaScript holds of a part of a module, or of one that it made. */
interface Part {
  /** An ArrayBuffer that keeps the part alive. */
  owner: ArrayBuffer;
  record: number;
  address: number;
}
/** wasm.cpp */
interface Native {
  setup(makeError: (kind: number, message: string) => Error): void;
  find(hash: string, length: number): number;
  about(module: number): string;
  create(module: number): ArrayBuffer;
  link(record: number, index: number, value: Wasm | number, record2?: number): void;
  pin(record: number): void;
  run(record: number): void;
  get(record: number, index: number): Wasm & number;
  memory(first: number, most: number): ArrayBuffer;
  table(first: number, most: number): ArrayBuffer;
  global(): ArrayBuffer;
  part(record: number, kind: 0 | 1 | 2): number;
  buffer(memory: number): ArrayBuffer;
  growMemory(memory: number, pages: number): number;
  tableSize(table: number): number;
  tableGet(table: number, index: number): Wasm | null;
  tableSet(table: number, index: number, value: unknown): boolean;
  tableGrow(table: number, more: number): number;
  adapt(value: Wasm, type: string): Wasm | undefined;
  readGlobal(address: number, type: number): number | bigint;
  writeGlobal(address: number, type: number, value: unknown): void;
}
const most32 = 0xffffffff;
const pages = 65536;
const letters: Record<string, string> = { i32: "i", i64: "j", f32: "f", f64: "d" };
const names: Record<string, string> = { i: "i32", j: "i64", f: "f32", d: "f64" };

/** Reads a module that only passes one import on, which Emscripten's addFunction makes. */
function passedOn(bytes: Uint8Array): Shape | undefined {
  if (bytes.length > 300 || bytes[8] !== 1) return undefined;
  let at = 10;
  const type = () => ({ 127: "i", 126: "j", 125: "f", 124: "d" })[bytes[at++]!] ?? "?";
  const list = () => Array.from({ length: bytes[at++]! }, type).join("");
  const text = () => {
    const length = bytes[at++]!;
    return String.fromCharCode(...bytes.subarray(at, (at += length)));
  };
  if (bytes[at++] !== 1 || bytes[at++] !== 0x60) return undefined;
  const signature = `${list()}>${list()}`;
  if (bytes[at] !== 2 || bytes[at + 2] !== 1) return undefined;
  at += 3;
  const [module, name] = [text(), text()];
  if (bytes[at++] !== 0 || bytes[at++] !== 0) return undefined;
  if (bytes[at] !== 7 || bytes[at + 2] !== 1) return undefined;
  at += 3;
  const exported = text();
  if (bytes[at++] !== 0 || bytes[at++] !== 0 || at !== bytes.length) return undefined;
  const item = { kind: "function" as const, type: signature };
  return { imports: [{ module, name, ...item }], exports: [{ name: exported, ...item }] };
}

function make(wasm: Native) {
  class CompileError extends Error {}
  class LinkError extends Error {}
  class RuntimeError extends Error {}
  class Exception {}
  class Tag {}
  for (const type of [CompileError, LinkError, RuntimeError])
    Object.defineProperty(type.prototype, "name", { value: type.name, configurable: true });
  const uncaught = 8;
  const stack = 10;
  wasm.setup((kind, message) =>
    kind === stack
      ? new RangeError(message)
      : kind === uncaught
        ? (new Exception() as Error)
        : new RuntimeError(message),
  );

  // Only this file makes objects of a part that a module has.
  const inside = Symbol("inside");
  const from = <T>(type: { prototype: T }, ...values: unknown[]): T =>
    new (type as unknown as new (...values: unknown[]) => T)(inside, ...values);
  const partOf = (owner: ArrayBuffer, kind: 0 | 1 | 2): Part => {
    const record = native.address(owner);
    return { owner, record, address: wasm.part(record, kind) };
  };
  const integer = (value: unknown, what: string, most: number): number => {
    const number = Math.trunc(Number(value));
    if (!(number >= 0 && number <= most))
      throw new TypeError(`WebAssembly: ${what} is not a valid size`);
    return number;
  };
  const limitsOf = (value: unknown, most: number, what: string): [number, number | undefined] => {
    if (typeof value !== "object" || value === null)
      throw new TypeError(`WebAssembly.${what}() needs an object with the initial size`);
    const { initial, maximum, shared } = value as Record<string, unknown>;
    if (shared) throw new TypeError(`WebAssembly.${what}: shared memory is not supported`);
    const first = integer(initial, "initial", most);
    if (maximum === undefined) return [first, undefined];
    const last = integer(maximum, "maximum", most32);
    if (last < first) throw new RangeError(`WebAssembly.${what}: maximum is below initial`);
    return [first, last];
  };
  class Memory {
    #part!: Part;
    #limits!: [number, number | undefined];
    constructor(limits: object, part?: Part, declared?: [number, number | undefined]) {
      if ((limits as unknown) === inside) {
        this.#part = part!;
        this.#limits = declared!;
        return;
      }
      const [first, last] = (this.#limits = limitsOf(limits, 65536, "Memory"));
      this.#part = partOf(wasm.memory(first, Math.min(last ?? 65536, 65536)), 0);
    }
    get buffer(): ArrayBuffer {
      return wasm.buffer(this.#part.address);
    }
    grow(more: number): number {
      const pages = integer(more, "the number of pages", most32);
      const old = wasm.growMemory(this.#part.address, pages);
      if (old < 0) throw new RangeError("WebAssembly.Memory.grow(): the maximum is reached");
      return old;
    }
    static part(memory: unknown): Part | undefined {
      return typeof memory === "object" && memory !== null && #part in memory
        ? memory.#part
        : undefined;
    }
    static limits(memory: Memory) {
      return memory.#limits;
    }
  }

  class Table {
    #part!: Part;
    #most!: number | undefined;
    constructor(limits: object, part?: unknown, most?: number) {
      if ((limits as unknown) === inside) {
        this.#part = part as Part;
        this.#most = most;
        return;
      }
      const { element } = limits as { element?: string };
      if (element !== "anyfunc" && element !== "funcref")
        throw new TypeError("WebAssembly.Table() needs the element anyfunc");
      const [first, last] = limitsOf(limits, 10_000_000, "Table");
      this.#most = last;
      this.#part = partOf(wasm.table(first, last ?? most32), 1);
      if (part !== undefined) for (let i = 0; i < first; i++) this.set(i, part as Wasm);
    }
    get length(): number {
      return wasm.tableSize(this.#part.address);
    }
    #index(index: unknown): number {
      const number = integer(index, "the index", most32);
      if (number >= this.length) throw new RangeError("WebAssembly.Table: no such index");
      return number;
    }
    get(index: number): Wasm | null {
      return wasm.tableGet(this.#part.address, this.#index(index));
    }
    set(index: number, value: Wasm | null = null): void {
      const at = this.#index(index);
      if (value !== null && typeof value !== "function")
        throw new TypeError("WebAssembly.Table.set() needs null or a function of a module");
      if (!wasm.tableSet(this.#part.address, at, value))
        throw new TypeError("WebAssembly.Table.set() needs a function of a module");
    }
    grow(more: number, value: Wasm | null = null): number {
      const old = wasm.tableGrow(this.#part.address, integer(more, "the number", most32));
      if (old < 0) throw new RangeError("WebAssembly.Table.grow(): the maximum is reached");
      if (value !== null) for (let i = old; i < this.length; i++) this.set(i, value);
      return old;
    }
    static part(table: unknown): Part | undefined {
      return typeof table === "object" && table !== null && #part in table
        ? table.#part
        : undefined;
    }
    static most(table: Table) {
      return table.#most;
    }
  }

  class Global {
    #part!: Part;
    #type!: string;
    #mutable!: boolean;
    constructor(type: { value: string; mutable?: boolean }, value?: unknown, item?: Item) {
      if ((type as unknown) === inside) {
        this.#part = value as Part;
        this.#type = item!.type!;
        this.#mutable = item!.mutable!;
        return;
      }
      const letter = letters[type.value];
      if (!letter)
        throw new TypeError(`WebAssembly.Global(): the type ${type.value} is not supported`);
      this.#type = letter;
      this.#mutable = !!type.mutable;
      this.#part = partOf(wasm.global(), 2);
      this.#write(value ?? (letter === "j" ? 0n : 0));
    }
    #write(value: unknown) {
      wasm.writeGlobal(this.#part.address, this.#type.charCodeAt(0), value);
    }
    get value(): unknown {
      return wasm.readGlobal(this.#part.address, this.#type.charCodeAt(0));
    }
    set value(value: unknown) {
      if (!this.#mutable) throw new TypeError("WebAssembly.Global: the value cannot change");
      this.#write(value);
    }
    valueOf() {
      return this.value;
    }
    static part(global: unknown): Part | undefined {
      return typeof global === "object" && global !== null && #part in global
        ? global.#part
        : undefined;
    }
    static matches(global: Global, item: Item) {
      return global.#type === item.type && global.#mutable === item.mutable;
    }
  }

  const bytesOf = (bytes: unknown): Uint8Array => {
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes))
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    throw new TypeError("WebAssembly: the source is not an ArrayBuffer or a view of one");
  };

  const isModule = (bytes: Uint8Array) =>
    bytes.length >= 8 && [0, 97, 115, 109, 1, 0, 0, 0].every((byte, i) => bytes[i] === byte);
  const findLinked = (bytes: Uint8Array): number => {
    if (!isModule(bytes)) return 0;
    // The build leaves only a stub of most modules in the page.
    const stub = readStub(bytes);
    if (stub) return wasm.find(stub.hash, stub.length);
    return wasm.find(native.hash(native.address(bytes), bytes.length), bytes.length);
  };

  class Module {
    /** Of a linked module. A module that only passes an import on has 0. */
    readonly linked: number = 0;
    readonly shape: Shape;
    constructor(source: Bytes) {
      const bytes = bytesOf(source);
      this.linked = findLinked(bytes);
      const shape = this.linked ? (JSON.parse(wasm.about(this.linked)) as Shape) : passedOn(bytes);
      if (!shape)
        throw new CompileError(
          isModule(bytes)
            ? `WebAssembly.Module(): this module of ${bytes.length} bytes is not in the app. ` +
                "Only modules that the build found can run"
            : "WebAssembly.Module(): the bytes are not a module",
        );
      this.shape = shape;
      // A program does not see these two.
      for (const key of ["linked", "shape"])
        Object.defineProperty(this, key, { enumerable: false });
    }
    static exports(module: Module) {
      return module.shape.exports.map(({ name, kind }) => ({ name, kind }));
    }
    static imports(module: Module) {
      return module.shape.imports.map(({ module: from, name, kind }) => ({
        module: from,
        name,
        kind,
      }));
    }
    static customSections(): ArrayBuffer[] {
      return []; // The app does not have the module's bytes to read them from.
    }
  }

  const link = (module: Module, imports: Record<string, Record<string, unknown>> | undefined) => {
    const { shape } = module;
    if (shape.imports.length && (typeof imports !== "object" || imports === null))
      throw new TypeError("WebAssembly.Instance(): the module needs an object with its imports");
    return shape.imports.map((item, index) => {
      const where = `WebAssembly.Instance(): Import #${index} "${item.module}" "${item.name}"`;
      const from = imports![item.module];
      if ((typeof from !== "object" && typeof from !== "function") || from === null)
        throw new TypeError(`${where}: the module is not an object`);
      const value = from[item.name];
      const refuse = (why: string): never => {
        throw new LinkError(`${where}: ${why}`);
      };
      const fits = ([least, last]: Limits, first: number, most: number | undefined) => {
        if (first < least) refuse(`the size is ${first}, and the module needs ${least}`);
        if (last !== null && (most === undefined || most > last))
          refuse("the maximum is too large");
      };
      switch (item.kind) {
        case "function": {
          if (typeof value !== "function") return refuse("a function is needed");
          const results = item.type!.length - item.type!.indexOf(">") - 1;
          if (results < 2) return value as Wasm;
          return (...values: unknown[]) => {
            const all = [...(value as (...values: unknown[]) => Iterable<unknown>)(...values)];
            if (all.length !== results)
              throw new TypeError(`${where}: ${results} results are needed`);
            return all;
          };
        }
        case "memory": {
          const part = Memory.part(value) ?? refuse("a WebAssembly.Memory is needed");
          const memory = value as Memory;
          fits(item.limits!, memory.buffer.byteLength / pages, Memory.limits(memory)[1]);
          return part;
        }
        case "table": {
          const part = Table.part(value) ?? refuse("a WebAssembly.Table is needed");
          fits(item.limits!, (value as Table).length, Table.most(value as Table));
          return part;
        }
        case "global": {
          if (typeof value === "number" || typeof value === "bigint") {
            if (item.mutable || (item.type === "j") !== (typeof value === "bigint"))
              refuse("a WebAssembly.Global is needed");
            return Global.part(new Global({ value: names[item.type!]! }, value))!;
          }
          const part = Global.part(value) ?? refuse("a WebAssembly.Global is needed");
          if (!Global.matches(value as Global, item)) refuse("the global has another type");
          return part;
        }
        default:
          return refuse(`a ${item.kind} is not supported`);
      }
    });
  };

  class Instance {
    readonly exports: Record<string, unknown>;
    constructor(module: Module, imports?: object) {
      if (!(module instanceof Module)) throw new TypeError("WebAssembly.Instance() needs a Module");
      const from = imports as Record<string, Record<string, unknown>> | undefined;
      const linked = link(module, from);
      this.exports = module.linked
        ? start(
            module.linked,
            module.shape,
            linked,
            module.shape.imports.map((item) => from![item.module]![item.name]),
          )
        : passOn(module.shape, linked[0] as Wasm);
    }
  }
  const passOn = (shape: Shape, value: Wasm) => {
    const type = shape.exports[0]!.type!;
    const made = wasm.adapt(value, type);
    if (!made)
      throw new LinkError(`WebAssembly: no module of the app has a function of type ${type}`);
    return Object.freeze(Object.assign(Object.create(null), { [shape.exports[0]!.name]: made }));
  };

  const imported = new WeakMap<ArrayBuffer, unknown[]>();
  const start = (module: number, shape: Shape, values: (Wasm | Part)[], given: unknown[]) => {
    const owner = wasm.create(module);
    const record = native.address(owner);
    imported.set(owner, values); // The module itself holds them weakly.
    values.forEach((value, index) => {
      if (typeof value === "function") wasm.link(record, index, value);
      else wasm.link(record, index, value.address, value.record);
      if (shape.imports[index]!.kind === "table") wasm.pin(record);
    });
    wasm.run(record);
    const exports: Record<string, unknown> = Object.create(null);
    shape.exports.forEach((item, index) => {
      const value = wasm.get(record, index);
      const part = { owner, record, address: value };
      // One that was imported is the same object again.
      const again = shape.imports.findIndex(
        (one, i) => one.kind === item.kind && (values[i] as Part).address === value,
      );
      const last = item.limits?.[1] ?? undefined;
      if (item.kind === "function") exports[item.name] = value;
      else if (item.kind === "tag") exports[item.name] = new Tag();
      else if (again >= 0) exports[item.name] = given[again];
      else if (item.kind === "memory")
        exports[item.name] = from(Memory, part, [item.limits![0], last]);
      else if (item.kind === "table") exports[item.name] = from(Table, part, last);
      else exports[item.name] = from(Global, part, item);
    });
    return Object.freeze(exports);
  };

  const compile = async (bytes: Bytes) => new Module(bytes);
  const instantiate = async (source: Bytes | Module, imports?: object) => {
    if (source instanceof Module) return new Instance(source, imports);
    const module = new Module(source);
    return { module, instance: new Instance(module, imports) };
  };
  const download = async (source: Response | Promise<Response>) => {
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
  const api = {
    Module,
    Instance,
    Memory,
    Table,
    Global,
    Tag,
    Exception,
    CompileError,
    LinkError,
    RuntimeError,
    compile,
    instantiate,
    validate(source: Bytes): boolean {
      const bytes = bytesOf(source);
      // A probe for a feature is false, so a library takes the form without it.
      return isModule(bytes) && (bytes.length === 8 || !!findLinked(bytes) || !!passedOn(bytes));
    },
    compileStreaming: async (source: Response) => compile(await download(source)),
    instantiateStreaming: async (source: Response, imports?: object) =>
      instantiate(await download(source), imports),
  };
  for (const type of [Module, Instance, Memory, Table, Global, Tag, Exception])
    Object.defineProperty(type.prototype, Symbol.toStringTag, {
      value: `WebAssembly.${type.name}`,
      configurable: true,
    });
  Object.defineProperty(api, Symbol.toStringTag, { value: "WebAssembly", configurable: true });
  return api;
}

/** The WebAssembly object. */
export const makeWasm = (): object =>
  make((globalThis as unknown as { hyloWasm: Native }).hyloWasm);
