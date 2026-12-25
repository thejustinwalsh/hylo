// The WebAssembly object and one of each thing between JavaScript and a module, with the
// modules of test/wasm. Bun prints the same lines, except for those with "ms" or "ns".
const files = (globalThis as unknown as { testFiles: string }).testFiles;
const load = async (name: string) => (await fetch(`${files}/${name}.wasm`)).arrayBuffer();
const show = (value: unknown): string =>
  typeof value === "bigint"
    ? `${value}n`
    : Array.isArray(value)
      ? `[${value.map(show).join(", ")}]`
      : typeof value === "function"
        ? "function"
        : Object.is(value, -0)
          ? "-0"
          : String(value);
const say = (name: string, work: () => unknown) => {
  let line: string;
  try {
    line = show(work());
  } catch (error) {
    // The engines have their own messages.
    line = `throws ${(error as Error)?.name ?? show(error)}`;
  }
  console.log(`${name}: ${line}`);
};
type Fn = (...values: unknown[]) => any;
type Exports = Record<string, Fn> & {
  memory: WebAssembly.Memory;
  table: WebAssembly.Table;
  changes: WebAssembly.Global;
  fixed: WebAssembly.Global;
};

const logged: number[] = [];
let onLog = (value: number): unknown => logged.push(value);
const count = new WebAssembly.Global({ value: "f64", mutable: true }, 2);
const env = {
  log: (value: number) => onLog(value),
  sum: (a: number, b: number) => a + b,
  pair: (a: number) => [a * 2, 0.5],
  big: (value: bigint) => value * 2n,
  start: 40,
  count,
};
const bytes = await load("all");
const module = new WebAssembly.Module(bytes);
say("imports", () => JSON.stringify(WebAssembly.Module.imports(module)));
say("exports", () => JSON.stringify(WebAssembly.Module.exports(module)));
say("validate", () => [WebAssembly.validate(bytes), WebAssembly.validate(new Uint8Array(3))]);
say("not a module", () => new WebAssembly.Module(new Uint8Array([1, 2, 3])));
say("not bytes", () => new WebAssembly.Module("x" as never));
say("no imports", () => new WebAssembly.Instance(module));
say("no function", () => new WebAssembly.Instance(module, { env: { ...env, log: 1 } } as never));
say("no global", () => new WebAssembly.Instance(module, { env: { ...env, count: 1 } } as never));
const instance = new WebAssembly.Instance(module, { env } as never);
const x = instance.exports as unknown as Exports;
say("names", () => Object.keys(x).join());
say("frozen", () => Object.isFrozen(x));
say("types", () => [
  instance instanceof WebAssembly.Instance,
  x.memory instanceof WebAssembly.Memory,
  x.table instanceof WebAssembly.Table,
  x.fixed instanceof WebAssembly.Global,
]);

say("add", () => [
  x.add!(2, 3),
  x.add!(0x7fffffff, 1),
  x.add!("4", { valueOf: () => 5 }),
  x.add!(1.9),
  x.add!(NaN, -1.9),
  x.add!(2 ** 32 + 7, 0),
]);
say("add a bigint", () => x.add!(1n, 2));
say("add a symbol", () => x.add!(Symbol(), 2));
say("valueOf throws", () =>
  x.add!(
    {
      valueOf: () => {
        throw new RangeError("no");
      },
    },
    1,
  ),
);
say("length", () => [x.add!.length, x.none!.length]);
say("none", () => x.none!());
say("float", () => [x.float!(0.1, 0.2), x.float!(NaN, 1), x.float!(-0, -0), x.float!(1e300, 0)]);
say("long", () => [x.long!(5n), x.long!(-(2n ** 63n)), x.long!(2n ** 64n + 1n)]);
say("long of a number", () => x.long!(5));
say("swap", () => x.swap!(7, 0.5));
say("indirect", () => [x.indirect!(9, 4, 0), x.indirect!(9, 4, 1)]);
say("indirect, wrong type", () => x.indirect!(1, 2, 2));
say("indirect, empty", () => x.indirect!(1, 2, 4));
say("indirect, outside", () => x.indirect!(1, 2, 400));

say("table", () => [
  x.table.length,
  x.table.get(0),
  x.table.get(5),
  x.table.get(0) === x.table.get(0),
]);
say("table call", () => (x.table.get(1) as Fn)(10, 4));
say("table set", () => (x.table.set(4, x.table.get(1)), x.indirect!(10, 1, 4)));
say("table set an export", () => (x.table.set(4, x.add as never), x.indirect!(10, 1, 4)));
say("table clear", () => (x.table.set(4, null), x.indirect!(10, 1, 4)));
say("table set JavaScript", () => x.table.set(3, (() => 1) as never));
say("table outside", () => x.table.get(99));
say("table grow", () => [x.table.grow(2), x.table.length, x.table.get(7)]);
say("table grow too far", () => x.table.grow(100));

const text = (at: number, length = 5) =>
  String.fromCharCode(...new Uint8Array(x.memory.buffer, at, length));
say("data", () => text(16));
say("copy", () => (x.copy!(17, 16, 5), text(16, 6)));
say("fill", () => (x.fill!(16, 65, 3), text(16, 6)));
say("init", () => (x.init!(32), text(32)));
say("init after drop", () => (x.drop!(), x.init!(32)));
say("copy outside", () => x.copy!(65530, 0, 100));
say("load", () => (new DataView(x.memory.buffer).setInt32(101, -5, true), x.load!(101)));
say("store", () => (x.store!(200, 77), new Int32Array(x.memory.buffer)[50]));
for (const at of [65532, 65533, 65536, -1, -4]) say(`load ${at}`, () => x.load!(at));
say("load far", () => x.loadFar!(-1));
say("store outside", () => x.store!(70000, 1));
say("after a trap", () => [x.add!(1, 1), x.load!(200)]);

const before = x.memory.buffer;
const view = new Uint8Array(before);
say("buffer", () => [
  before === x.memory.buffer,
  before.byteLength,
  before.constructor === ArrayBuffer,
]);
say("grow", () => [
  x.grow!(2),
  x.size!(),
  before.byteLength,
  view.length,
  x.memory.buffer.byteLength,
]);
say(
  "new pages",
  () => (x.store!(3 * 65536 - 4, 9), new Uint8Array(x.memory.buffer)[3 * 65536 - 4]),
);
const second = x.memory.buffer;
say("grow from JavaScript", () => [x.memory.grow(1), x.size!(), second.byteLength, x.load!(200)]);
say("grow by 0", () => [x.memory.grow(0), x.size!(), x.grow!(0)]);
say("grow too far", () => [x.grow!(100), x.size!()]);
say("grow too far from JavaScript", () => x.memory.grow(100));

say("divide", () => [x.divide!(7, -2)]);
say("divide by 0", () => x.divide!(1, 0));
say("divide too large", () => x.divide!(-(2 ** 31), -1));
say("to an integer", () => [x.toInt!(-1.9), x.toIntSat!(1e20), x.toIntSat!(NaN)]);
say("to an integer, NaN", () => x.toInt!(NaN));
say("to an integer, too large", () => x.toInt!(1e10));
say("unreachable", () => x.stop!());
say("deep", () => x.deep!(5000));
say("forever", () => x.forever!());
say("after forever", () => x.deep!(100));

say("imports", () => (x.callsLog!(-3), logged.join()));
say("import with a result", () => x.callsSum!(1, 2.5));
say("import with two", () => x.callsPair!(4));
say("import with a bigint", () => x.callsBig!(2n ** 62n));
say("import throws", () => {
  onLog = () => {
    throw new SyntaxError("mine");
  };
  x.callsLog!(1);
});
say("import throws a string", () => {
  onLog = () => {
    throw "mine";
  };
  x.callsLog!(1);
});
say("import calls back", () => {
  onLog = (v) => (v > 0 ? x.callsLog!(v - 1) : logged.push(1000 + v));
  x.callsLog!(50);
  return logged.at(-1);
});
say("import traps inside", () => {
  onLog = () => {
    try {
      x.stop!();
    } catch {
      logged.push(-7);
    }
  };
  x.callsLog!(1);
  return logged.at(-1);
});
say("import grows", () => {
  onLog = () => x.memory.grow(1);
  x.callsLog!(1);
  return [x.size!(), x.load!(200)];
});
say("import never ends", () => {
  onLog = () => x.callsLog!(1);
  x.callsLog!(1);
});
say("after that", () => {
  onLog = () => 0;
  x.callsLog!(1);
  return x.add!(1, 2);
});

say("globals", () => [x.globals!(), count.value, x.changes.value, x.fixed.value]);
say("global from JavaScript", () => {
  count.value = 10;
  x.changes.value = 6n;
  return [x.globals!(), x.changes.value];
});
say("fixed global", () => {
  x.fixed.value = 2;
});

const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
const table = new WebAssembly.Table({ element: "anyfunc", initial: 3 });
const shared = await load("shared");
{
  const { instance: a, module: again } = await WebAssembly.instantiate(shared, {
    env: { memory, table },
  });
  const b = new WebAssembly.Instance(again, { env: { memory, table } });
  const one = a.exports as unknown as Exports;
  const two = b.exports as unknown as Exports;
  say(
    "shared memory",
    () => (
      one.write!(5, 200),
      [two.read!(5), new Uint8Array(memory.buffer)[5], one.memory === memory]
    ),
  );
  say("shared growth", () => [
    one.grow!(),
    memory.buffer.byteLength,
    two.memory.buffer === memory.buffer,
  ]);
  say("shared table", () => [(table.get(0) as Fn)(), one.call!(0)]);
  say(
    "too small",
    () =>
      new WebAssembly.Instance(again, {
        env: { memory: new WebAssembly.Memory({ initial: 0, maximum: 4 }), table },
      }),
  );
  say(
    "no maximum",
    () =>
      new WebAssembly.Instance(again, {
        env: { memory: new WebAssembly.Memory({ initial: 1 }), table },
      }),
  );
}
say("a table's function outlives its module", () => {
  for (let i = 0; i < 200_000; i++) logged[0] = [i].length;
  return (table.get(0) as Fn)();
});

{
  let f = (value: number): number => value + 1;
  const made = await WebAssembly.instantiate(await load("throws"), {
    env: { f: (v: number) => f(v) },
  });
  const e = made.instance.exports as unknown as Exports;
  say("catches its own", () => e.caught!(3));
  say("does not catch", () => e.uncaught!());
  say("no throw", () => e.guards!(1));
  f = () => {
    throw new SyntaxError("mine");
  };
  say("catches JavaScript's", () => e.guards!(1));
  say("throws it again", () => e.passes!(1));
  say("catches after that", () => e.caught!(4));
}
{
  const made = await WebAssembly.instantiate(await load("simd"));
  const s = made.instance.exports as unknown as Exports;
  const floats = new Float32Array(s.memory.buffer);
  floats.set([1, 2, 3, 4, 10, 20, 30, 40.5]);
  say(
    "simd",
    () => (
      s.add!(0, 16, 32),
      s.shuffle!(32, 48),
      [...floats.subarray(8, 16)].map((v) => v.toPrecision(5)).join()
    ),
  );
  say("simd dot", () => [s.dot!(0, 16), s.saturate!(20000)]);
}
// Emscripten's addFunction makes such a module for a function: it only passes "e.f" on.
{
  const adapter = new WebAssembly.Module(
    new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 2, 7, 1, 1, 101, 1, 102, 0, 0,
      7, 5, 1, 1, 102, 0, 0,
    ]),
  );
  const { f } = new WebAssembly.Instance(adapter, { e: { f: (a: number, b: number) => a * b } })
    .exports;
  say(
    "addFunction",
    () => ((x.table as WebAssembly.Table).set(4, f as never), x.indirect!(6, 7, 4)),
  );
}

// Many instances end, and their memory with them.
say("many instances", () => {
  let total = 0;
  for (let i = 0; i < 300; i++) {
    const one = new WebAssembly.Instance(module, { env } as never).exports as unknown as Exports;
    one.store!(0, i);
    total += one.load!(0) + new Uint8Array(one.memory.buffer)[16]!;
  }
  return total;
});

const time = (name: string, work: () => void, runs: number) => {
  let best = Infinity;
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    work();
    best = Math.min(best, performance.now() - start);
  }
  console.log(`${name}: ${((best / runs) * 1e6).toFixed(1)} ns`);
};
const { add, callsMany } = x;
const js = (a: number, b: number) => (a + b) | 0;
const n = 1_000_000;
time(
  "a call of JavaScript",
  () => {
    for (let i = 0; i < n; i++) js(i, 1);
  },
  n,
);
time(
  "a call into the module",
  () => {
    for (let i = 0; i < n; i++) add!(i, 1);
  },
  n,
);
onLog = () => 0;
time("a call out of the module, and one more in JavaScript", () => callsMany!(n), n);
console.log("wasm-api done");
export {};
