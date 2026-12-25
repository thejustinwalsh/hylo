// Feeds wrong types and shapes to every lowered method, and changes objects and
// prototypes behind the caches. Every engine must print the same lines.
import * as THREE from "three/webgpu";
const { print } = globalThis;
const { Vector3, Vector4, Matrix3, Matrix4, Matrix2, Quaternion, Color, Object3D } = THREE;

const show = (value, depth = 0) => {
  // Hermes does not keep the source of a function.
  if (typeof value === "function") return "a function";
  if (value === null || typeof value !== "object")
    return Object.is(value, -0) ? "-0" : typeof value === "string" ? `"${value}"` : String(value);
  if (depth > 2) return "...";
  if (Array.isArray(value)) return `[${Array.from(value, (item) => show(item, depth + 1))}]`;
  return `{${Object.keys(value).map((key) => key + ":" + show(value[key], depth + 1))}}`;
};
let hash = 2166136261,
  cases = 0,
  thrown = 0;
const log = (text) => {
  cases++;
  if (globalThis.verbose) print(text);
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
};
const attempt = (name, work) => {
  let text;
  try {
    text = show(work());
  } catch (error) {
    text = "throws " + error.constructor.name;
    thrown++;
  }
  log(name + " " + text);
};
let garbage = [];
const collect = () => {
  for (let i = 0; i < 20000; i++) garbage[i % 1000] = { i, text: [i, "x" + i] };
  globalThis.gc?.();
};

// 1. Every lowered method, with one input replaced at a time.
const odd = [
  undefined,
  null,
  "7",
  "text",
  NaN,
  -0,
  Infinity,
  true,
  5n,
  Symbol.iterator,
  {},
  [],
  () => 1,
  { valueOf: () => 3 },
  {
    valueOf() {
      throw new Error("no");
    },
  },
];
const m4 = () => new Matrix4().set(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16.5);
const m3 = () => new Matrix3().set(1, 2, 3, 4, 5, 6, 7, 8, 9.5);
const v3 = () => new Vector3(1.5, 2, 3),
  v4 = () => new Vector4(1, 2, 3, 4),
  q = () => new Quaternion(0.1, 0.2, 0.3, 0.9);
const lowered = [
  [v3, "setScalar", () => [4]],
  [v3, "applyMatrix3", () => [m3()]],
  [v3, "applyMatrix4", () => [m4()]],
  [v3, "applyQuaternion", () => [q()]],
  [v3, "crossVectors", () => [v3(), v3()]],
  [v3, "setFromMatrixPosition", () => [m4()]],
  [m3, "set", () => [9, 8, 7, 6, 5, 4, 3, 2, 1]],
  [m3, "copy", () => [m3()]],
  [m3, "multiplyMatrices", () => [m3(), m3()]],
  [m3, "transposeIntoArray", () => [[0, 0, 0, 0, 0, 0, 0, 0, 0]]],
  [v4, "set", () => [1, 2, 3, 4]],
  [v4, "setScalar", () => [2]],
  [v4, "applyMatrix4", () => [m4()]],
  [v4, "setFromMatrixPosition", () => [m4()]],
  [m4, "set", () => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]],
  [m4, "copy", () => [m4()]],
  [m4, "copyPosition", () => [m4()]],
  [m4, "multiplyMatrices", () => [m4(), m4()]],
  [m4, "compose", () => [v3(), q(), v3()]],
  [() => new Color(1, 0.5, 0.2), "setScalar", () => [0.5]],
  [() => new Color(1, 0.5, 0.2), "applyMatrix3", () => [m3()]],
  [() => new Matrix2(), "set", () => [1, 2, 3, 4]],
];
const damage = [
  (object, value) => {
    const key = Object.keys(object)[0];
    if (key) object[key] = value;
  },
  (object, value) => {
    if (object.elements) object.elements[1] = value;
  },
  (object, value) => {
    if (object.elements) object.elements = [value, 1];
  },
  (object) => {
    if (object.elements) object.elements = new Float32Array(object.elements);
  },
  (object) => {
    if (object.elements) Object.freeze(object.elements);
  },
  (object) => {
    Object.freeze(object);
  },
  (object) => {
    if (object.elements) delete object.elements[2];
  },
  (object) => {
    if (object.elements) object.elements.length = 3;
  },
  (object) => {
    delete object[Object.keys(object)[0]];
  },
  (object) => {
    object.extra = 1;
  },
  (object) => {
    const key = Object.keys(object)[0];
    if (key) {
      const old = object[key];
      Object.defineProperty(object, key, {
        get: () => old,
        set() {
          throw new RangeError("set");
        },
      });
    }
  },
  (object) => {
    const key = Object.keys(object)[0];
    if (key) Object.defineProperty(object, key, { value: object[key], writable: false });
  },
  (object) => {
    if (object.elements)
      Object.defineProperty(object.elements, 0, { get: () => 42, configurable: true });
  },
  (object) => {
    for (let i = 0; i < 80; i++) object["p" + i] = i;
  },
];
for (const [make, method, args] of lowered) {
  const run = (name, change) => {
    for (let warm = 0; warm < 3; warm++) make()[method](...args());
    const self = make(),
      list = args();
    attempt(method + name, () => {
      change(self, list);
      const result = self[method](...list);
      return [result === self, self, list];
    });
    log(show(self));
  };
  run("", () => {});
  run(" aliased", (self, list) => {
    if (list[0]?.constructor === self.constructor) list[0] = self;
  });
  run(" twice aliased", (self, list) => list.fill(self));
  run(" no arguments", (self, list) => {
    list.length = 0;
  });
  for (const [i, value] of odd.entries()) {
    for (let at = 0; at < args().length; at++)
      run(` argument ${at} ${i}`, (self, list) => {
        list[at] = value;
      });
    attempt(`${method} this ${i}`, () => make()[method].apply(value, args()));
    for (const change of damage.slice(0, 3)) {
      run(` self ${i}`, (self) => change(self, value));
      run(` input ${i}`, (self, list) => change(Object(list[0]), value));
    }
  }
  for (const [i, change] of damage.entries()) {
    run(` damaged self ${i}`, (self) => change(self, "9"));
    run(` damaged input ${i}`, (self, list) => change(Object(list[0]), "9"));
    collect();
  }
}
for (let warm = 0; warm < 3; warm++)
  attempt("transpose into itself", () => {
    const matrix = m3();
    matrix.transposeIntoArray(matrix.elements);
    return matrix;
  });
print(`methods: ${cases} cases, ${thrown} throw, hash ${(hash >>> 0).toString(16)}`);

// 2. The property cache: one place in the code, while what it sees changes.
const read = (object) => object.answer;
const readKey = (object, key) => object[key];
const both = (name, object) => {
  for (let i = 0; i < 3; i++) attempt(name, () => [read(object), readKey(object, "answer")]);
};
class A {}
class B extends A {}
class C extends B {}
const c = new C();
both("absent", c);
A.prototype.answer = 1;
both("added far up", c);
B.prototype.answer = 2;
both("shadowed", c);
c.answer = 3;
both("own", c);
delete c.answer;
both("own deleted", c);
both("fresh", new C());
delete B.prototype.answer;
both("uncovered", c);
both("uncovered", new C());
Object.defineProperty(A.prototype, "answer", {
  get() {
    return this === c ? "me" : "other";
  },
  configurable: true,
});
both("getter", c);
both("getter", new C());
Object.defineProperty(A.prototype, "answer", { get: undefined, set() {} });
both("no getter", new C());
Object.setPrototypeOf(B.prototype, { answer: "new parent" });
both("parent replaced", new C());
Object.setPrototypeOf(B.prototype, null);
both("parent removed", new C());
Object.prototype.answer = "root";
both("root", {});
both("root", c);
delete Object.prototype.answer;
both("root removed", {});
class Big {}
class Small extends Big {}
for (let i = 0; i < 200; i++) Big.prototype["m" + i] = i;
const small = new Small();
both("dictionary, absent", small);
Big.prototype.answer = 5;
both("dictionary, added", small);
Object.defineProperty(Big.prototype, "answer", { get: () => 6, configurable: true });
both("dictionary, getter", small);
delete Big.prototype.answer;
both("dictionary, deleted", small);
Big.prototype.answer = 7;
both("dictionary, again", small);
const big = {};
for (let i = 0; i < 200; i++) big["m" + i] = i;
both("large object", big);
big.answer = 1;
both("large object, added", big);
delete big.answer;
both("large object, deleted", big);
const twins = [0, 1].map((n) => Object.create({ answer: n })); // One class, two parents.
for (let i = 0; i < 6; i++) both("twins", twins[i & 1]);
const own = [1, 2].map((n) => Object.defineProperty({}, "answer", { get: () => n })); // One class, two getters.
for (let i = 0; i < 6; i++) both("own getters", own[i & 1]);
both("proxy", new Proxy({}, { get: (_, key) => String(key) }));
both("under a proxy", Object.create(new Proxy({}, { get: (_, key) => String(key) })));
both("string", "text");
both("number", 5);
attempt("null", () => read(null));
class Thrower {
  get answer() {
    throw new TypeError("getter");
  }
}
both("getter throws", new Thrower());
const deep = {
  get answer() {
    return deep.count-- > 0 ? this.answer : "end";
  },
  count: 50,
};
both("getter in a getter", deep);
const endless = {
  get answer() {
    return this.answer;
  },
};
attempt("endless getter", () => read(endless));
for (const key of ["0", "1", "-1", "length", "answer", "", "01"])
  attempt("key " + key, () => [
    readKey([7, 8], key),
    readKey({ 0: "zero", "01": "text" }, key),
    readKey("ab", key),
  ]);
// Classes die, and their memory is used again.
for (let round = 0; round < 40; round++) {
  const Fresh =
    round % 2
      ? class {
          get answer() {
            return round;
          }
        }
      : class {
          constructor() {
            this.answer = -round;
          }
        };
  const object = new Fresh();
  both("round", object);
  collect();
  both("round, later", object);
}

for (let round = 0; round < 3000; round++) {
  const object = {};
  for (let i = 0; i < round % 9; i++) object[`u${round}_${i}`] = i;
  object.answer = round;
  attempt("reused class", () => [
    read(object),
    readKey(object, "answer"),
    read({ ["w" + round]: 1 }),
  ]);
  if (round % 25 === 0) collect();
}

// 3. Elements and stores.
const put = (target, key, value) => {
  target[key] = value;
  return target;
};
const targets = [
  () => [1, 2, 3],
  () => [1, , 3],
  () => Object.freeze([1, 2]),
  () => Object.seal([1, 2]),
  () => Object.preventExtensions([1]),
  () => new Float32Array(2),
  () => new Uint8Array(2),
  () => ({ 0: 1 }),
  () => "text",
  () => [{ a: 1 }, "s"],
  () => Object.defineProperty([1, 2], 0, { writable: false }),
];
for (const [i, make] of targets.entries())
  for (const key of [0, 1, 2, 5, -1, 1.5, "1", NaN, -0])
    for (const value of [9, "9", null, { b: 2 }, NaN])
      attempt(`put ${i} ${String(key)}`, () => put(make(), key, value));
const setter = (object, value) => {
  object.answer = value;
  return object;
};
for (const make of [
  () => ({ answer: 1 }),
  () => ({ answer: "s" }),
  () => ({}),
  () => Object.freeze({ answer: 1 }),
  () => ({
    set answer(value) {
      this.kept = value;
    },
  }),
  () =>
    Object.create({
      set answer(value) {
        this.other = value;
      },
    }),
])
  for (const value of [1, "2", { c: 3 }, undefined])
    for (let i = 0; i < 3; i++) attempt("store", () => setter(make(), value));
// An old object keeps the only reference to a new one.
const old = { answer: 1 },
  list = [1, 2, 3];
collect();
for (let i = 0; i < 20; i++) {
  setter(old, { i });
  put(list, 1, { i });
  collect();
  attempt("kept", () => [old, list]);
  setter(old, i);
  put(list, 1, i);
  attempt("kept", () => [old, list]);
}
// 4. Cells that move or die while the caches know them. Young objects move in the first
// collection, and old ones when the collector packs its heap.
const pressure = [];
const churn = (round) => {
  // Fills the old generation with holes, so that its cells move and places are used again.
  for (let i = 0; i < 400; i++)
    pressure[(round * 131 + i * 7) % 4000] = {
      a: i,
      ["p" + (i % 50)]: [i, { round }],
      b: "s" + round,
    };
  if (round % 3 === 0) collect();
  else for (let i = 0; i < 3000; i++) garbage[i % 700] = [i, { i }];
};
const at = (object) => object.moving;
const atKey = (object, key) => object[key];
for (let round = 0; round < 600; round++) {
  // A new prototype chain is young. The cache keeps the object that has the property.
  const base = { ["b" + (round % 5)]: 0, moving: round };
  const far = Object.create(Object.create(base));
  const near = Object.create({
    get moving() {
      return this.own + round;
    },
  });
  near.own = 1000;
  const big = {};
  for (let i = 0; i < 70; i++) big["m" + i] = i; // A dictionary.
  if (round % 2) big.moving = -round;
  const under = Object.create(big);
  const all = () =>
    [far, near, under, base].map((object) => [at(object), atKey(object, "moving"), object.none]);
  attempt("moves, before", all);
  churn(round);
  attempt("moves, after", all);
  base.moving = "new " + round;
  if (round % 4 === 0) big.moving = "in the dictionary";
  if (round % 4 === 1) delete big.moving;
  if (round % 4 === 2) Object.setPrototypeOf(far, { moving: "another" });
  if (round % 4 === 3) Object.defineProperty(base, "moving", { get: () => "a getter" });
  attempt("moves, changed", all);
  churn(round + 1);
  attempt("moves, changed, after", all);
}
// Names that nothing keeps, first absent and then present. A name's number is used again.
for (let round = 0; round < 60; round++) {
  const empty = {};
  const names = Array.from({ length: 120 }, (_, i) => `gone${round}_${i}`);
  attempt("absent", () => names.filter((name) => empty[name] !== undefined).length);
  names.length = 0;
  collect();
  collect();
  const later = Array.from({ length: 120 }, (_, i) => `here${round}_${i}`);
  const full = Object.create(null);
  for (const [i, name] of later.entries()) full[name] = i;
  attempt("present", () => later.map((name) => [full[name], empty[name]]));
}
// A store replaces the last reference to a symbol while the collector may be marking.
const holder = { answer: 0 };
for (let round = 0; round < 300; round++) {
  holder.answer = Symbol("kept " + round);
  list[1] = Symbol("listed " + round);
  churn(round);
  const [one, two] = [holder.answer, list[1]];
  setter(holder, round);
  put(list, 1, round);
  for (let i = 0; i < 40; i++) garbage[i] = Symbol("other " + i);
  churn(round + 1);
  attempt("a symbol", () => [String(one), two.description, holder.answer, list[1]]);
}

// 5. A literal makes a new RegExp each time, with its own lastIndex and properties.
const expressions = [
  () => /a(b)?/g,
  () => /a(b)?/g,
  () => /a(b)?/,
  () => /(?<year>\d+)-(?<month>\d+)/u,
  () => /[^a-z\u00e9]+/giy,
  () => /^/ms,
];
for (let i = 0; i < 40; i++) {
  const make = expressions[i % 6];
  const one = make(),
    two = make();
  attempt("a RegExp", () => [one === two, one.source, one.flags, one.lastIndex, String(one)]);
  attempt("lastIndex", () => {
    const found = one.exec("ab 2024-12 É");
    return [
      found && [...found],
      found && found.groups && { ...found.groups },
      one.lastIndex,
      two.lastIndex,
    ];
  });
  one.kept = i;
  two.lastIndex = 1;
  if (one.compile) one.compile("z", "i");
  if (i % 7 === 0) collect();
  attempt("the next one", () => {
    const next = make();
    return [next.kept, next.source, next.flags, next.lastIndex, "xab 1-2".replace(next, "<$1>")];
  });
}
const parent = new Object3D(),
  child = new Object3D();
parent.add(child);
parent.position.x = "3";
child.scale.y = null;
parent.rotation.set(1, "2", 3);
attempt("a scene with wrong values", () => {
  parent.updateMatrixWorld();
  return child.matrixWorld.elements;
});
print(`all: ${cases} cases, ${thrown} throw, hash ${(hash >>> 0).toString(16)}`);
