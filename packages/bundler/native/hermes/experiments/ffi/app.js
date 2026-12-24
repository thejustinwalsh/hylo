// Plain JavaScript, as a game bundle is.
(function () {
  "use strict";
  const { native, ptr } = globalThis;
  const check = (name, actual, expected) => {
    if (actual !== expected) throw new Error(`${name}: ${actual} is not ${expected}`);
    print(`ok ${name}: ${actual}`);
  };
  print(`system: ${native.system()}`);
  check("add", native.add(20, 22), 42);
  check("Float32Array", native.sum(ptr(new Float32Array([1.5, 2.5, 4])), 3), 8);
  check("subarray", native.sum(ptr(new Float32Array([100, 1, 2]).subarray(1)), 2), 3);
  check("C string", native.length(ptr(new Uint8Array([104, 121, 108, 111, 0]))), 4);

  let message = "";
  try {
    native.add("1", 2);
  } catch (error) {
    message = error.name;
  }
  check("wrong argument type", message, "TypeError");
  const wrong = native.addUnchecked("1", 2);
  print(`the same call without checks returns ${typeof wrong} ${wrong}`);

  const time = (name, count, run) => {
    run(1000);
    let best = Infinity;
    for (let i = 0; i < 5; ++i) {
      const start = performance.now();
      run(count);
      best = Math.min(best, performance.now() - start);
    }
    print(`${name}: ${((best * 1e6) / count).toFixed(2)} ns per call`);
  };
  time("typed code to C", 1e7, (n) => native.typedCalls(n));
  time("untyped code to C", 1e7, (n) => {
    let total = 0;
    for (let i = 0; i < n; ++i) total = native.add(total, 1);
    return total;
  });
  const floats = new Float32Array(4);
  time("untyped code to C with a typed array", 1e7, (n) => {
    for (let i = 0; i < n; ++i) native.sum(ptr(floats), 4);
  });

  // A callback from another thread, awaited.
  const waiting = new Map();
  const out = new Uint32Array(2);
  const request = (id) =>
    new Promise((resolve) => {
      waiting.set(id, resolve);
      native.start(id);
    });
  globalThis.pending = (async () => {
    check("awaited callback", await request(7), 1);
  })();
  const end = performance.now() + 2000;
  while (!native.next(ptr(out))) if (performance.now() > end) throw new Error("no callback");
  waiting.get(out[0])(out[1]);
})();
