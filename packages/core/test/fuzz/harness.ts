/**
 * Runs a generated program and reports everything it did that code outside
 * it could see, as one string. Each run gets a new realm, so a program may
 * change `Object.prototype` and the next run still starts clean.
 *
 * The program gets one object, `H`. Everything `H` does is written to a log
 * in the order it happens, so two runs agree only if they evaluate the same
 * things in the same order. `H.t(n)` also counts down a fuse and throws when
 * it reaches zero. Running one program with each fuse length throws at every
 * point the program passes through.
 */
import * as vm from "node:vm";

/**
 * Runs inside the new realm. It keeps its own copies of the built-ins it
 * needs and builds its log by joining strings, so nothing the program adds to
 * a prototype can change what it records.
 */
const HARNESS = String.raw`
(function () {
  var ownKeys = Reflect.ownKeys, describe = Object.getOwnPropertyDescriptor;
  var protoOf = Object.getPrototypeOf, isArray = Array.isArray, quote = JSON.stringify;
  var objectProto = Object.prototype, arrayProto = Array.prototype, functionProto = Function.prototype;
  var isView = ArrayBuffer.isView, is = Object.is, NativeProxy = Proxy, define = Object.defineProperty;
  var WeakMapGet = WeakMap.prototype.get, WeakMapSet = WeakMap.prototype.set, WeakMapHas = WeakMap.prototype.has;
  var apply = Reflect.apply, reflectGet = Reflect.get, reflectSet = Reflect.set, reflectHas = Reflect.has;
  var symbolText = Symbol.prototype.toString, String_ = String, NativeError = Error;
  var out = "";
  var fuse = __fuse;
  var ticks = 0;
  var proxies = new WeakMap();

  function Boom(at) { this.at = at; }
  Boom.prototype = { __proto__: null, name: "Boom" };

  function snapshot(value) {
    var seen = new WeakMap(), next = 0;
    function walk(v, depth) {
      var type = typeof v;
      if (type === "number") return is(v, -0) ? "-0" : String_(v);
      if (type === "string") return quote(v);
      if (type === "undefined" || type === "boolean" || v === null) return String_(v);
      if (type === "bigint") return String_(v) + "n";
      if (type === "symbol") return apply(symbolText, v, []);
      if (apply(WeakMapHas, seen, [v])) return "@" + apply(WeakMapGet, seen, [v]);
      var id = next++;
      apply(WeakMapSet, seen, [v, id]);
      if (apply(WeakMapHas, proxies, [v])) return "#" + id + "<proxy " + apply(WeakMapGet, proxies, [v]) + ">";
      if (v instanceof Boom) return "#" + id + "<Boom " + v.at + ">";
      if (depth > 6) return "#" + id + "<deep>";
      var text = "#" + id;
      var proto = protoOf(v);
      if (type === "function") text += "<fn>";
      else if (isView(v)) text += "<view>";
      else if (isArray(v)) text += "[]";
      if (proto === null) text += "<null proto>";
      else if (proto !== objectProto && proto !== arrayProto && proto !== functionProto) {
        var ctor = describe(proto, "constructor");
        var named = ctor && typeof ctor.value === "function" ? describe(ctor.value, "name") : undefined;
        text += "<" + (named && typeof named.value === "string" ? named.value : "?") + ">";
      }
      var keys = ownKeys(v);
      text += "{";
      if (isArray(v)) text += "length=" + v.length + ";";
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (key === "length" && (isArray(v) || type === "function")) continue;
        if (type === "function" && (key === "prototype" || key === "arguments" || key === "caller")) continue;
        var d = describe(v, key);
        text += (typeof key === "symbol" ? apply(symbolText, key, []) : key) + (d.enumerable ? "" : "~") + (d.writable === false ? "!" : "") + ":";
        text += "value" in d ? walk(d.value, depth + 1) : "<accessor>";
        text += ";";
      }
      return text + "}";
    }
    return walk(value, 0);
  }

  function log(tag, value) {
    out += tag + (arguments.length > 1 ? " " + snapshot(value) : "") + "\n";
  }
  // A program that loops for ever is stopped here. Nothing it does can catch this.
  var halt = { __proto__: null };
  function tick(n) {
    if (++ticks > 20000) throw halt;
    out += "t" + n + "\n";
    if (fuse > 0 && --fuse === 0) throw new Boom(n);
  }

  var H = {
    __proto__: null,
    Boom: Boom,
    log: function (tag, value) { if (arguments.length > 1) log(tag, value); else log(tag); },
    /** Mark a point of evaluation. */
    t: function (n) { tick(n); },
    /** Mark a point of evaluation and pass a value through. */
    v: function (n, value) { tick(n); return value; },
    /** An object that converts to k and says when it is asked to. */
    vo: function (n, k) {
      return { valueOf: function () { tick(n); return k; }, toString: function () { tick(n); return "s" + k; } };
    },
    /** An object whose x and y are accessors. */
    go: function (n, x, y) {
      var store = { x: x, y: y };
      return {
        get x() { tick(n); return store.x; }, set x(value) { log("set x " + n, value); store.x = value; },
        get y() { tick(n); return store.y; }, set y(value) { log("set y " + n, value); store.y = value; },
      };
    },
    /** A proxy that reports every read, write and membership test. */
    px: function (n, target) {
      var proxy = new NativeProxy(target, {
        get: function (t, key, receiver) { out += "get" + n + " " + String_(key) + "\n"; tick(n); return reflectGet(t, key, receiver); },
        set: function (t, key, value, receiver) { out += "set" + n + " " + String_(key) + "\n"; tick(n); return reflectSet(t, key, value, receiver); },
        has: function (t, key) { out += "has" + n + " " + String_(key) + "\n"; return reflectHas(t, key); },
      });
      apply(WeakMapSet, proxies, [proxy, n]);
      return proxy;
    },
    /** Keep a value alive and visible. A later change to it shows in the result. */
    kept: [],
    keep: function (value) { define(H.kept, H.kept.length, { value: value, writable: true, enumerable: true, configurable: true }); return value; },
    /** Report an error the program caught. */
    caught: function (error) { if (error === halt) throw halt; var text = describeError(error); out += "caught " + text + "\n"; return text; },
    /** Call back into the program. */
    call: function (fn) { tick(0); return fn(); },
    id: function (value) { return value; },
  };

  function describeError(error) {
    if (error === halt) return "halt";
    if (error instanceof Boom) return "Boom " + error.at;
    try {
      // The message can name a variable the optimizer renamed, so only the kind counts.
      if (error instanceof NativeError) {
        var name = describe(protoOf(error), "name");
        return "Error " + (name && typeof name.value === "string" ? name.value : "?");
      }
    } catch (e) {}
    return "thrown " + snapshot(error);
  }

  globalThis.__run = function (probe, probeAsync) {
    try {
      log("result", probe(H));
    } catch (error) {
      out += "probe threw " + describeError(error) + "\n";
    }
    if (probeAsync) {
      try {
        probeAsync(H).then(
          function (value) { log("async result", value); },
          function (error) { out += "async threw " + describeError(error) + "\n"; }
        );
      } catch (error) {
        out += "async start threw " + describeError(error) + "\n";
      }
    }
  };
  globalThis.__finish = function () {
    log("kept", H.kept);
    return out + "ticks " + ticks + "\n";
  };
})();
`;

export interface RunOptions {
  /** Throw at this many ticks. Zero never throws. */
  readonly fuse?: number;
  /** Run the program as strict code even if it does not say so. */
  readonly strict?: boolean;
  readonly timeoutMs?: number;
}

export interface Run {
  /** Everything the program did, one event per line. */
  readonly trace: string;
  /** How many fuse points the run passed. */
  readonly ticks: number;
}

const harnessScript = new vm.Script(HARNESS, { filename: "harness.js" });

/**
 * Run a program that defines `probe(H)` and perhaps `probeAsync(H)`. The
 * program is the body of a function, as a bundler would wrap a module, so its
 * top-level names are its own. A program that does not compile, or does not
 * end in time, gives a trace that says so.
 */
export function run(program: string, options: RunOptions = {}): Run {
  const context = vm.createContext(
    { __fuse: options.fuse ?? 0 },
    { microtaskMode: "afterEvaluate" },
  );
  const timeout = options.timeoutMs ?? 2000;
  harnessScript.runInContext(context);
  const wrapped =
    `(function () {${options.strict ? '"use strict";' : ""}${program}\n` +
    `;__run(probe, typeof probeAsync === "function" ? probeAsync : undefined);\n})();`;
  let failure = "";
  try {
    new vm.Script(wrapped, { filename: "program.js" }).runInContext(context, { timeout });
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    const code = (error as { code?: unknown } | null)?.code;
    failure =
      code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? "timeout\n" : `did not run: ${String(name)}\n`;
  }
  let trace: string;
  try {
    trace = String(vm.runInContext("__finish()", context, { timeout }));
  } catch {
    trace = "finish failed\n";
  }
  trace += failure;
  const match = /ticks (\d+)\n/.exec(trace);
  return { trace, ticks: match ? Number(match[1]) : 0 };
}
