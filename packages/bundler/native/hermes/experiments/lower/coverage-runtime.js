// Added by coverage.mjs in front of the bundle: counts, and compares values with types.
const __reads = new Float64Array(__data.reads.length),
  __wrong = new Map(),
  __calls = new Float64Array(__data.functions.length);
const __chains = new WeakMap();
function __names(prototype) {
  let names = __chains.get(prototype);
  if (!names) {
    names = new Set();
    for (let at = prototype; at; at = Object.getPrototypeOf(at))
      if (Object.hasOwn(at, "constructor")) names.add(at.constructor.name);
    __chains.set(prototype, names);
  }
  return names;
}
function __agrees(test, nullable, value) {
  if (value == null) return nullable;
  if (test === "null") return false;
  if (test.startsWith("class "))
    return typeof value === "object" && __names(Object.getPrototypeOf(value)).has(test.slice(6));
  return typeof value === test;
}
function __read(id, value) {
  if (!__count) return value;
  __reads[id]++;
  const [, test, nullable] = __data.reads[id];
  if (test && !__agrees(test, nullable, value)) __wrong.set(id, (__wrong.get(id) ?? 0) + 1);
  return value;
}
function __call(id, values) {
  if (!__count) return;
  __calls[id]++;
  const { tests } = __data.functions[id];
  values.forEach((value, i) => {
    const test = tests[i];
    if (test && !__agrees(test.replace("?", ""), test[0] === "?", value)) {
      const key = `${__data.functions[id].label}, argument ${i}: ${test}`;
      __wrong.set(key, (__wrong.get(key) ?? 0) + 1);
    }
  });
}
let __count = false;
globalThis.__report = () => {
  const total = __reads.reduce((a, b) => a + b),
    calls = __calls.reduce((a, b) => a + b);
  const tally = (pairs, whole) => {
    const map = new Map();
    for (const [name, count] of pairs) map.set(name, (map.get(name) ?? 0) + count);
    return [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([name, count]) => `  ${((100 * count) / whole).toFixed(1).padStart(5)}% ${name}`)
      .join("\n");
  };
  const { groups, reasons, reads, functions } = __data;
  const wrong = [...__wrong].filter(([key]) => typeof key === "number");
  const text = [
    `While it ran: ${total} reads, ${calls} calls`,
    "Reads by type:\n" +
      tally(
        reads.map(([group, , nullable], i) => [
          groups[group] + (nullable ? " or null" : ""),
          __reads[i],
        ]),
        total,
      ),
    "Reasons for a vague type (share of all reads):\n" +
      tally(
        reads.flatMap(([, test, , reason], i) => (test ? [] : [[reasons[reason], __reads[i]]])),
        total,
      ),
    `Calls to functions with precise reads and parameters: ${((100 * functions.reduce((sum, entry, i) => sum + (entry.clean ? __calls[i] : 0), 0)) / calls).toFixed(1)}%`,
    `Wrong types: ${wrong.length} of ${reads.filter(([, test], i) => test && __reads[i]).length} typed places that ran, ${((100 * wrong.reduce((sum, [, count]) => sum + count, 0)) / total).toFixed(1)}% of reads`,
    ...wrong
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(
        ([id, count]) =>
          `  ${count} in ${functions[reads[id][4]]?.label}: expected ${reads[id][1]}`,
      ),
    `Wrong arguments: ${[...__wrong].filter(([key]) => typeof key === "string").length} parameters`,
    ...[...__wrong]
      .filter(([key]) => typeof key === "string")
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([key, count]) => `  ${count} ${key}`),
  ];
  globalThis.print(text.join("\n"));
};
globalThis.__start = () => {
  __count = true;
};
