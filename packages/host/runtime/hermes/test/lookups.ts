// Reads of properties while the objects and their prototypes change. Any engine must print
// the same: this is for a Hermes whose cache of lookups we changed.
type Any = Record<string, any>;
const out: string[] = [];
const say = (name: string, value: unknown) => out.push(name + ": " + String(value));
// One place in the code that reads each name, so that its cache sees every object.
const read = {
  a: (o: any) => o.a,
  b: (o: any) => o.b,
  c: (o: any) => o.c,
  toString: (o: Any) => typeof o.toString,
  length: (o: any) => o.length,
};
const often = (get: (o: any) => unknown, ...objects: unknown[]) => {
  let last: unknown[] = [];
  for (let i = 0; i < 40; i++) last = objects.map(get);
  return last.join();
};
const chain = (depth: number, top: Any = {}) => {
  let object = top;
  for (let i = 0; i < depth; i++) object = Object.create(object, { ["own" + i]: { value: i } });
  return object;
};

for (const depth of [0, 1, 2, 3, 5, 6, 7, 9]) {
  const top: Any = { a: 1 };
  const low = chain(depth, top);
  say(`depth ${depth}`, [often(read.a, low), often(read.b, low)]);
  top.b = 2;
  say(" added at the top", often(read.b, low));
  top.a = 3;
  say(" written at the top", often(read.a, low));
  delete top.a;
  say(" deleted", often(read.a, low));
  Object.defineProperty(top, "a", { get: () => "got", configurable: true });
  say(" a getter", often(read.a, low));
  Object.defineProperty(top, "a", { value: 5, writable: true, configurable: true });
  say(" a value again", often(read.a, low));
  if (depth > 1) {
    const middle = Object.getPrototypeOf(low);
    middle.a = 6;
    say(" shadowed in the middle", often(read.a, low));
    delete middle.a;
    say(" and not", often(read.a, low));
    Object.setPrototypeOf(middle, { a: 7 });
    say(" another prototype", often(read.a, low));
    Object.setPrototypeOf(middle, null);
    say(" none", [often(read.a, low), often(read.toString, low)]);
  }
}

// Objects with so many names that a class for each addition would be too many.
for (const kind of ["object", "prototype", "prototype's prototype"]) {
  const big: Any = {};
  for (let i = 0; i < 500; i++) big["name" + i] = i;
  const low = chain(["object", "prototype", "prototype's prototype"].indexOf(kind), big);
  say(`many names, ${kind}`, often(read.a, low));
  big.a = 1;
  say(" added", often(read.a, low));
  big.a = 2;
  say(" written", often(read.a, low));
  delete big.a;
  say(" deleted", often(read.a, low));
  big.c = 4;
  say(" another added", [often(read.a, low), often(read.c, low)]);
  big.a = 3;
  say(" added again", often(read.a, low));
  Object.defineProperty(big, "a", { get: () => "got", configurable: true });
  say(" a getter", often(read.a, low));
  delete big.name7;
  delete big.a;
  say(" and gone", [often(read.a, low), often(read.c, low)]);
  Object.setPrototypeOf(big, { a: 9 });
  say(" from its new prototype", often(read.a, low));
  for (let i = 0; i < 200; i++) {
    big["more" + i] = i;
    if (read.a(low) !== 9 || read.c(low) !== 4) say("wrong", i);
  }
}

const missing = [{}, { x: 1 }, [], () => 1, new Map(), Object.create(null), "text", 5];
say("missing", often(read.b, ...missing));
(Object.prototype as Any).b = "all";
say("on Object.prototype", often(read.b, ...missing));
delete (Object.prototype as Any).b;
say("and not", often(read.b, ...missing));
say(
  "length",
  often(
    read.length,
    [1, 2],
    "abc",
    (_a: unknown, _b: unknown) => 0,
    { length: 7 },
    {},
    new Uint8Array(3),
  ),
);

let calls = 0;
const proxy: Any = new Proxy({}, { get: (_, name) => (name === "a" ? ++calls : undefined) });
say("a proxy", [
  often(read.a, proxy),
  often(read.a, Object.create(proxy)),
  often(read.a, chain(3, proxy)),
]);
say("lazy", often(read.length, ...[1, 2, 3].map((n) => new Function("return " + n))));
class A {
  get c() {
    return this.constructor.name;
  }
}
class B extends A {}
class C extends B {}
class D extends C {
  override get c() {
    return "D's " + super.c;
  }
}
say("getters", often(read.c, new A(), new B(), new C(), new D()));
say(
  "receivers",
  often((o) => Reflect.get(A.prototype, "c", o), new C(), { constructor: { name: "none" } }),
);

// More classes and names than the cache has places, with a random program.
let seed = 1;
const random = (n: number) => (seed = (seed * 48271) % 0x7fffffff) % n;
const names = Array.from({ length: 40 }, (_, i) => "p" + i);
const gets = names.map((name) => new Function("o", `return o.${name}`) as (o: Any) => unknown);
const objects: Any[] = [{}];
const slow = (o: Any | null, name: string): unknown => {
  for (; o; o = Object.getPrototypeOf(o))
    if (Object.prototype.hasOwnProperty.call(o, name))
      return Object.getOwnPropertyDescriptor(o, name)!.value;
  return undefined;
};
let wrong = 0;
for (let step = 0; step < 200000; step++) {
  const object = objects[random(objects.length)]!;
  const name = random(names.length);
  const action = random(40);
  if (action === 0) objects[random(300)] = Object.create(object);
  else if (action === 1) object[names[name]!] = step;
  else if (action === 2) delete object[names[name]!];
  else if (action === 3 && step % 50 === 0)
    for (let i = 0; i < 100; i++) object["q" + random(1000)] = i;
  else if (action === 4)
    Object.defineProperty(object, names[name]!, {
      value: step,
      enumerable: !random(2),
      configurable: true,
      writable: true,
    });
  else if (gets[name]!(object) !== slow(object, names[name]!)) wrong++;
  for (let i = 0; i < objects.length; i++) objects[i] ??= {};
}
say("a random program, wrong reads", wrong);
console.log(out.join("\n"));
