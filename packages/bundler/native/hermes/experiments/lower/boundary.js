// The untyped side: right and wrong uses, then the cost of each crossing.
const { typed, print, performance } = globalThis;
const attempt = (name, work) => {
  let result;
  try {
    result = "gives " + String(work());
  } catch (error) {
    result = "throws " + error.message;
  }
  print(`${name}: ${result}`);
};
class Plain {
  constructor() {
    this.x = 1;
    this.y = 2;
    this.z = 3;
  }
}
class Sub extends Plain {}
const v = typed.create(1, 2, 3);
attempt("set and get", () => (typed.setX(v, 5), typed.getX(v)));
attempt("read directly", () => v.x);
attempt("write directly", () => {
  v.x = 9;
  return v.x;
});
attempt("write a string", () => typed.setX(v, "7"));
attempt("write undefined", () => typed.setX(v, undefined));
attempt("untyped object of the same shape", () => typed.getX(new Plain()));
attempt("subclass of an untyped class", () => typed.setX(new Sub(), 1));
attempt("object of another typed class", () => typed.setX(typed.other(), 1));
attempt("object with the typed prototype", () =>
  typed.setX(Object.create(Object.getPrototypeOf(v)), 1),
);
attempt("typed prototype set later", () =>
  typed.getX(Object.setPrototypeOf({ x: "text" }, Object.getPrototypeOf(v))),
);
attempt("a number", () => typed.setX(3, 1));
attempt("the vector afterwards", () => `${v.x} ${v.y} ${v.z}`);

const count = 5e6;
const time = (name, work) => {
  let best = Infinity;
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    work();
    best = Math.min(best, performance.now() - start);
  }
  print(`${name}: ${((best * 1e6) / count).toFixed(2)} ns`);
};
const plain = new Plain();
const { getX, setX, create } = typed;
let sum = 0;
time("empty loop", () => {
  for (let i = 0; i < count; i++) sum += i;
});
time("untyped object, write and read", () => {
  for (let i = 0; i < count; i++) {
    plain.x = i;
    sum += plain.x;
  }
});
time("typed object inside typed code, write and read", () => typed.inside(count));
time("typed object from untyped code, plain read", () => {
  for (let i = 0; i < count; i++) sum += v.x;
});
time("typed object from untyped code, accessor read", () => {
  for (let i = 0; i < count; i++) sum += getX(v);
});
time("typed object from untyped code, accessor write", () => {
  for (let i = 0; i < count; i++) setX(v, i);
});
time("untyped new", () => {
  for (let i = 0; i < count; i++) sum += new Plain().x;
});
time("typed new through a factory", () => {
  for (let i = 0; i < count; i++) sum += create(i, i, i).x;
});
