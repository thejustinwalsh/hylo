import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { embindFunction } from "../../host/workers/embind.ts";
import { webScript } from "../../host/workers/web-script.ts";
import { classicScript } from "../src/classic-script.ts";
import { prepareWorkers } from "../src/workers.ts";

let folder = "";
afterEach(() => rmSync(folder, { recursive: true, force: true }));
function dist(files: Record<string, string>): string {
  folder = mkdtempSync(join(tmpdir(), "hylo-workers-"));
  for (const [name, code] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), code);
  }
  return folder;
}
const read = (name: string) => readFileSync(join(folder, name), "utf8");

test("finds the scripts that a page and its workers start, and their types", () => {
  const page = `new Worker(new URL(new URL("assets/a.js", location.href).href, import.meta.url), { type: "module" });
new globalThis.Worker("/public.js?v=2");`;
  const files = {
    "assets/index.js": page,
    "assets/a.js": `new Worker(new URL("b.js", location.href), { name: "module" })`,
    "assets/b.js": "",
    "public.js": "",
    "unused.js": "",
  };
  const { entries, dynamic } = prepareWorkers(dist(files));
  expect(entries).toEqual([
    { file: "assets/b.js", type: "classic" },
    { file: "assets/a.js", type: "module" },
    { file: "public.js", type: "classic" },
  ]);
  expect(dynamic).toEqual([]);
  expect(read("assets/index.js")).toBe(page);
});

test("puts the files of importScripts into a classic worker", () => {
  const { dynamic } = prepareWorkers(
    dist({
      "index.js": `new Worker("lib/w.js")`,
      "lib/w.js": `importScripts("a.js", "../b.js"); use(a, b);`,
      "lib/a.js": "var a = 1",
      "b.js": "var b = 2",
    }),
  );
  expect(dynamic).toEqual([]);
  expect(read("lib/w.js")).toMatch(/^var a = 1\n;\nvar b = 2\n; use\(a, b\);$/);
});

test("names the scripts whose worker only exists at run time", () => {
  const { entries, dynamic } = prepareWorkers(
    dist({
      "blob.js": `new Worker(URL.createObjectURL(new Blob([code])))`,
      "built.js": `const body = make(); new Worker(URL.createObjectURL(new Blob(["let a;", body])))`,
      "changed.js": `let a = "x"; a = f(); new Worker(URL.createObjectURL(new Blob(["1;", a])))`,
      "missing.js": `new Worker("gone.js")`,
      "imports.js": `importScripts(name)`,
      "asks.js": `typeof importScripts === "function" && typeof Worker; const Worker2 = 1;`,
    }),
  );
  expect(entries).toEqual([]);
  expect(dynamic).toEqual(["blob.js", "built.js", "changed.js", "imports.js", "missing.js"]);
});

test("works out the text of a Blob", () => {
  const code = `const size = { a: 1, "b": [!0, null, -2] };
function work() { postMessage(SIZE) }
class Loader {
  url = "";
  start() {
    const f = work.toString();
    const body = ["let SIZE = " + JSON.stringify(size), f.substring(f.indexOf("{") + 1, f.lastIndexOf("}")).trim()].join("\\n");
    this.url = URL.createObjectURL(new Blob([body, \`//\${1}\`]));
    return new Worker(this.url);
  }
}`;
  const { entries, dynamic } = prepareWorkers(dist({ "index.js": code }));
  expect(dynamic).toEqual([]);
  expect(entries).toEqual([{ file: "hylo-workers/0-0.js", type: "classic", text: { site: 0 } }]);
  const start = code.indexOf("URL.createObjectURL");
  const blob = code.slice(start, code.indexOf(";", start));
  expect(read("index.js")).toBe(code.replace(blob, `globalThis.hyloWorkerText(${blob},0,"")`));
  // The same expression, run.
  const text =
    new Function(`${code.replace(blob, "[body, `//${1}`].join('')").replace("new Worker(this.url)", "this.url")}
return new Loader().start();`)() as string;
  expect(read("hylo-workers/0-0.js")).toBe(text);
});

const three = new URL("../../../node_modules/three/examples/jsm/", import.meta.url);
test("compiles the worker of the installed DRACOLoader, once for each decoder", () => {
  const loader = readFileSync(new URL("loaders/DRACOLoader.js", three), "utf8");
  const files = { "assets/index.js": loader, "draco/draco_decoder.js": "var js;" };
  expect(prepareWorkers(dist(files)).entries.map(({ text }) => text)).toEqual([
    { site: 0, fill: "draco/draco_decoder.js" },
  ]);
  rmSync(folder, { recursive: true });
  // Without a decoder in the app, such as with one from a CDN, the worker runs as text.
  expect(prepareWorkers(dist({ "assets/index.js": loader }))).toEqual({
    entries: [],
    dynamic: ["assets/index.js"],
  });
  rmSync(folder, { recursive: true });
  // A version that builds its text in another way is not guessed at.
  const other = loader.replace("fn.substring(", "change( fn ).substring(");
  expect(other).not.toBe(loader);
  expect(prepareWorkers(dist({ ...files, "assets/index.js": other })).dynamic).toEqual([
    "assets/index.js",
  ]);
});

test("keeps what a classic script does at its top", () => {
  expect(classicScript("function onmessage() { this }\n(function (r) {})(this);")).toBe(
    "module = exports = require = undefined;\nfunction onmessage() { this }\n(function (r) {})(self);\nglobalThis.onmessage = onmessage;",
  );
});

test("runs embind's functions like the ones that Function makes", () => {
  const log: unknown[] = [];
  const type = (name: string) => ({
    toWireType: (list: unknown[] | null, value: unknown) => (list?.push(name), [name, value]),
    fromWireType: (value: unknown) => ["from", value],
    readValueFromPointer: (at: number) => at * 2,
  });
  const given: Record<string, unknown> = {
    humanName: "A.b",
    throwBindingError: (text: string) => {
      throw new Error(text);
    },
    invoker: (...args: unknown[]) => (log.push(args), args.length),
    fn: 7,
    runDestructors: (list: unknown[]) => log.push([...list]),
    retType: type("ret"),
    classParam: type("class"),
    argType0: type("0"),
    argType1: type("1"),
    arg0Wired_dtor: (value: unknown) => log.push(["dtor", value]),
    emval_returnValue: (...args: unknown[]) => args.slice(1),
  };
  const names = Object.keys(given);
  // As createJsInvoker and craftInvokerFunction write them, now and in older versions.
  const invoker = (list: string, dot: boolean) => {
    const to = dot ? ".toWireType" : "['toWireType']";
    const from = dot ? ".fromWireType" : "['fromWireType']";
    return `\n        return function (arg0, arg1) {\n        if (arguments.length !== 2) {\n          throwBindingError('function ' + humanName + ' called with ' + arguments.length + ' arguments, expected 2');\n        }${list === "null" ? "" : "var destructors = [];\n"}var thisWired = classParam${to}(${list}, this);
var arg0Wired = argType0${to}(${list}, arg0);${dot ? " // std::string" : ""}
var arg1Wired = argType1${to}(${list}, arg1);
var rv = invoker(fn, thisWired, arg0Wired, arg1Wired);
${list === "null" ? "arg0Wired_dtor(arg0Wired);" : "runDestructors(destructors);"}
var ret = retType${from}(rv);
return ret;
}
`;
  };
  const caller = (call: string) => `return function (obj, func, destructorsRef, args) {
  var arg0 = argType0.readValueFromPointer(args);
  var arg1 = argType1.readValueFromPointer(args+8);
  var rv = ${call};
  return emval_returnValue(retType, destructorsRef, rv);
};
`;
  class Pair {
    list: unknown[];
    constructor(...list: unknown[]) {
      this.list = list;
    }
  }
  const cases: [string, unknown[]][] = [
    [invoker("null", false), ["x", "y"]],
    [invoker("destructors", true), ["x", "y"]],
    [invoker("null", false), ["one"]],
    [
      caller("func.call(obj, arg0, arg1)"),
      [
        { me: 1 },
        function (this: unknown, ...a: unknown[]) {
          return [this, a];
        },
        5,
        100,
      ],
    ],
    [caller("new func(arg0, arg1)"), [null, Pair, 5, 100]],
  ];
  for (const [body, args] of cases) {
    const run = (make: (...texts: string[]) => any) => {
      log.length = 0;
      let result: unknown;
      try {
        result = make(...names, body)(...Object.values(given)).call({ self: 1 }, ...args);
      } catch (error) {
        result = String(error);
      }
      return { result, log: [...log] };
    };
    expect(run(embindFunction)).toEqual(run(Function));
  }
  expect(() => embindFunction("a", "return a + 1")).toThrow(EvalError);
  expect(webScript("typeof process; f(Function,x)")).toBe("typeof undefined; f(Function,x)");
  expect(webScript("toWireType; f(Function,x)")).toContain("f(globalThis.hyloEmbind,x)");
});
