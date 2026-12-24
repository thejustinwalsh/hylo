/**
 * Random programs for the optimizer's differential tests.
 *
 * A program is built from the shapes the passes look for: a scratch object, a
 * tuple, an object built field by field, a loop over an array, a loop with a
 * constant bound, a small helper and its calls, an allocation in a loop, a
 * constant condition, a command buffer. Around and inside those shapes it puts
 * what real dependencies do and a type would hide: getters, setters, proxies,
 * `valueOf`, values of the wrong type, changed prototypes, names read before
 * they are set, closures, exceptions, generators, labels and `finally`.
 *
 * Every program reports what it does through `H`: see harness.ts. A program
 * is a tree of statements, so a failing one can be cut down by removing
 * statements: see shrink.ts.
 */

export interface GeneratorOptions {
  readonly seed: number;
  /** Write TypeScript with type annotations. The annotations are often wrong. */
  readonly typed: boolean;
  /** Write the way a minifier does: `var`, comma chains, short names used again. */
  readonly minified: boolean;
  /** Let the program change `Object.prototype` and `Array.prototype`. */
  readonly hostilePrototypes: boolean;
  /** Start the file with "use strict". TypeScript is always strict. */
  readonly strict: boolean;
}

/** One statement. A block has statements inside it and a closing line. */
export interface Statement {
  readonly head: string;
  readonly body?: Statement[];
  readonly tail?: string;
}

export interface Program {
  readonly options: GeneratorOptions;
  /** Declarations every unit can use. */
  readonly shared: Statement[];
  /** One function per unit. `probe` calls each one that is still there. */
  readonly units: {
    readonly name: string;
    readonly statement: Statement;
    readonly isAsync: boolean;
  }[];
}

export class Random {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    // mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(limit: number): number {
    return Math.floor(this.next() * limit);
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)]!;
  }
}

function leaf(head: string): Statement {
  return { head };
}

function block(head: string, body: Statement[], tail = "}"): Statement {
  return { head, body, tail };
}

function renderStatement(statement: Statement, indent: string, lines: string[]): void {
  lines.push(indent + statement.head);
  if (statement.body) {
    for (const child of statement.body) renderStatement(child, indent + "  ", lines);
    lines.push(indent + (statement.tail ?? "}"));
  }
}

/** The program text. `probe` runs every unit and collects what each returns or throws. */
export function render(program: Program): string {
  const lines: string[] = [];
  if (program.options.strict && !program.options.typed) lines.push('"use strict";');
  const any = program.options.typed ? ": any" : "";
  lines.push(`let H${any};`);
  for (const statement of program.shared) renderStatement(statement, "", lines);
  for (const unit of program.units) renderStatement(unit.statement, "", lines);
  lines.push(`function probe(h${any}) {`, "  H = h;", `  const out${any ? ": any[]" : ""} = [];`);
  for (const unit of program.units) {
    if (unit.isAsync) continue;
    lines.push(`  try { out.push(${unit.name}()); } catch (e) { out.push(H.caught(e)); }`);
  }
  lines.push("  return out;", "}");
  const asyncUnits = program.units.filter((unit) => unit.isAsync);
  if (asyncUnits.length > 0) {
    lines.push(`async function probeAsync(h${any}) {`, `  const out${any ? ": any[]" : ""} = [];`);
    for (const unit of asyncUnits) {
      lines.push(`  try { out.push(await ${unit.name}()); } catch (e) { out.push(H.caught(e)); }`);
    }
    lines.push("  return out;", "}");
  }
  return lines.join("\n") + "\n";
}

interface Scope {
  /** Names meant to hold a number. Any of them may hold something else. */
  readonly nums: string[];
  /** Names of `let` variables that may be assigned. */
  readonly lets: string[];
  /** Names meant to hold an object with `x` and `y`. */
  readonly objs: string[];
  /** Names meant to hold an array. */
  readonly arrs: string[];
}

function scopeWith(scope: Scope, more: Partial<Scope>): Scope {
  return {
    nums: [...scope.nums, ...(more.nums ?? [])],
    lets: [...scope.lets, ...(more.lets ?? [])],
    objs: [...scope.objs, ...(more.objs ?? [])],
    arrs: [...scope.arrs, ...(more.arrs ?? [])],
  };
}

const EMPTY: Scope = { nums: [], lets: [], objs: [], arrs: [] };
const NUMBERS = ["0", "1", "2", "3", "4", "5", "7", "(-1)", "(-0)", "0.5", "10", "(0 / 0)", "1e21"];
const ODD_VALUES = ['"5"', '""', "true", "null", "undefined", "(1 / 0)", "10n", '"a"'];
const ARITHMETIC = ["+", "-", "*", "/", "%", "|", "&", "^", "<<", ">>", ">>>", "**"];
const COMPARISON = ["<", "<=", ">", ">=", "==", "!=", "===", "!=="];
const SHORT_NAMES = [
  "a",
  "b",
  "c",
  "d",
  "e",
  "f",
  "i",
  "j",
  "k",
  "n",
  "o",
  "p",
  "q",
  "r",
  "s",
  "t",
];

class Builder {
  private readonly r: Random;
  private readonly options: GeneratorOptions;
  private ticks = 0;
  private names = 0;
  private short = 0;
  readonly shared: Statement[] = [];
  /** Helpers that take two values and return one. */
  private readonly valueHelpers: string[] = [];
  /** Helpers that take an object and a value and return nothing. */
  private readonly voidHelpers: string[] = [];
  /** Helpers that take one object and return a value. */
  private readonly objectHelpers: string[] = [];
  private inAsync = false;
  /** Helpers that return a new object. */
  private readonly makers: string[] = [];

  constructor(options: GeneratorOptions) {
    this.options = options;
    this.r = new Random(options.seed);
  }

  private tick(): number {
    return ++this.ticks;
  }

  /** A new name. Minified code takes short names and uses them again in each function. */
  private name(prefix: string): string {
    if (this.options.minified && this.r.chance(0.8)) {
      const name = SHORT_NAMES[this.short % SHORT_NAMES.length]!;
      const round = Math.floor(this.short / SHORT_NAMES.length);
      this.short++;
      return round === 0 ? name : `${name}${round}`;
    }
    return `${prefix}${this.names++}`;
  }

  /** Start the short names again, as a minifier does for each function. */
  private newFunction(): void {
    this.short = 0;
  }

  private type(text: string): string {
    return this.options.typed ? text : "";
  }

  private keyword(kind: "const" | "let"): string {
    return this.options.minified && this.r.chance(0.5) ? "var" : kind;
  }

  // ---- expressions ----------------------------------------------------

  /** A value that converts with a visible effect, or throws, where a number is expected. */
  private hostileValue(): string {
    const r = this.r;
    const n = this.tick();
    const k = r.int(5);
    return r.pick([
      () => `H.vo(${n}, ${k})`,
      () => `({ valueOf() { H.t(${n}); return ${k}; } })`,
      () => `({ valueOf: function named() { H.t(${n}); return ${k}; } })`,
      () => `({ toString() { H.t(${n}); return "${k}"; } })`,
      () => `({ [Symbol.toPrimitive]() { H.t(${n}); return ${k}; } })`,
      () => `H.px(${n}, { valueOf() { return ${k}; } })`,
      () => `Symbol("s")`,
      () => `[${k}]`,
      () => r.pick(ODD_VALUES),
    ])();
  }

  /** An expression where a number is expected. */
  num(scope: Scope, depth: number): string {
    const r = this.r;
    if (depth <= 0 || r.chance(0.25)) {
      const choice = r.int(20);
      if (choice < 6) return r.pick(NUMBERS);
      if (choice < 11 && scope.nums.length > 0) return r.pick(scope.nums);
      if (choice < 13 && scope.objs.length > 0)
        return `${r.pick(scope.objs)}.${r.pick(["x", "y"])}`;
      if (choice < 14 && scope.arrs.length > 0) {
        return r.chance(0.3)
          ? `${r.pick(scope.arrs)}.length`
          : `${r.pick(scope.arrs)}[${r.int(4)}]`;
      }
      if (choice < 15) return this.hostileValue();
      if (choice < 16) return r.pick(ODD_VALUES);
      if (choice < 17 && scope.lets.length > 0) {
        const target = r.pick(scope.lets);
        return r.pick([
          `(${target}++)`,
          `(--${target})`,
          `(${target} = ${r.pick(NUMBERS)})`,
          `(${target} += 1)`,
        ]);
      }
      return `H.v(${this.tick()}, ${r.pick(NUMBERS)})`;
    }
    const a = () => this.num(scope, depth - 1);
    const shape = r.int(24);
    if (shape < 8) return `(${a()} ${r.pick(ARITHMETIC)} ${a()})`;
    if (shape < 10) return `(${a()} ${r.pick(COMPARISON)} ${a()})`;
    if (shape < 12) return `(${a()} ? ${a()} : ${a()})`;
    if (shape < 13) return `(${a()} ? ${a()} : ${a()} ? ${a()} : ${a()})`;
    if (shape < 14) return `(${a()} && ${a()})`;
    if (shape < 15) return `(${a()} || ${a()})`;
    if (shape < 16) return `(${a()} ?? ${a()})`;
    if (shape < 17) return `(${r.pick(["-", "+", "!", "~", "typeof ", "void "])}${a()})`;
    if (shape < 18) return `(H.t(${this.tick()}), ${a()})`;
    if (shape < 19) return `H.v(${this.tick()}, ${a()})`;
    if (shape < 21 && this.valueHelpers.length > 0) {
      return `${r.pick(this.valueHelpers)}(${a()}, ${a()})`;
    }
    if (shape < 22 && this.objectHelpers.length > 0) {
      return `${r.pick(this.objectHelpers)}(${this.obj(scope, depth - 1)})`;
    }
    if (shape < 23 && scope.objs.length > 0) {
      return r.chance(0.5)
        ? `(${r.pick(scope.objs)}.${r.pick(["x", "y", "zz"])} = ${a()})`
        : `({ x: ${a()}, y: ${a()} }).${r.pick(["x", "y", "y", "zz", "toString"])}`;
    }
    return `(${a()} ${r.pick(ARITHMETIC)} ${a()})`;
  }

  /** An expression where an object with `x` and `y` is expected. */
  obj(scope: Scope, depth: number): string {
    const r = this.r;
    const a = () => this.num(scope, Math.max(0, depth - 1));
    const choice = r.int(24);
    if (choice < 7) return `{ x: ${a()}, y: ${a()} }`;
    if (choice < 12 && scope.objs.length > 0) return r.pick(scope.objs);
    if (choice < 14) return `H.go(${this.tick()}, ${a()}, ${a()})`;
    if (choice < 15) return `H.px(${this.tick()}, { x: ${a()}, y: ${a()} })`;
    if (choice < 17) return `new P(${a()}, ${a()})`;
    if (choice < 19) return `new Q(${a()}, ${a()})`;
    if (choice < 20) return `H.id({ x: ${a()}, y: ${a()} })`;
    if (choice < 21) return `Object.freeze({ x: ${a()}, y: ${a()} })`;
    if (choice < 22) return `{ get x() { H.t(${this.tick()}); return ${r.int(5)}; }, y: ${a()} }`;
    if (choice < 23 && this.makers.length > 0) return `${r.pick(this.makers)}(${a()}, ${a()})`;
    return r.pick(["null", "undefined", "5", `{ x: ${a()} }`, `{ y: ${a()}, x: ${a()} }`]);
  }

  /** An expression with no call, assignment or hostile value written in it. */
  private quiet(names: readonly string[], depth: number): string {
    const r = this.r;
    if (depth <= 0 || r.chance(0.3)) {
      return names.length > 0 && r.chance(0.7) ? r.pick(names) : r.pick(NUMBERS);
    }
    const a = () => this.quiet(names, depth - 1);
    const shape = r.int(10);
    if (shape < 5) return `(${a()} ${r.pick(ARITHMETIC)} ${a()})`;
    if (shape < 7) return `(${a()} ${r.pick(COMPARISON)} ${a()})`;
    if (shape < 8) return `(${a()} ? ${a()} : ${a()})`;
    if (shape < 9) return `(${a()} ${r.pick(["&&", "||", "??"])} ${a()})`;
    return `(${r.pick(["-", "!", "~", "typeof "])}${a()})`;
  }

  // ---- shared declarations ---------------------------------------------

  private makeShared(): void {
    const r = this.r;
    const num = this.type(": number");
    const any = this.type(": any");
    const vec = this.type(": V");
    if (this.options.typed) {
      this.shared.push(
        leaf("interface V { x: number; y: number; zz?: number; w?: number; seen?: number }"),
      );
    }
    // Two writes of one argument. A setter on the object can run between them.
    this.shared.push(
      leaf(`function set2(o${any}, a${any})${this.type(": void")} { o.x = a; o.y = a; }`),
    );
    if (!this.options.typed) {
      // The same two writes in a function that is strict whatever the file is.
      this.shared.push(leaf(`function set2s(o, a) { "use strict"; o.x = a; o.y = a; }`));
    }
    // `==` converts an object, so it can call the object's own `valueOf`.
    this.shared.push(leaf(`function eq0(p${any})${any} { return p == 0 ? 1 : 2; }`));
    // A shared variable, and a function that changes it behind a caller's back.
    this.shared.push(
      leaf(`let G0${num} = 1;`),
      leaf(`function bumpG()${this.type(": number")} { G0 = G0 + 1; return G0; }`),
    );
    this.shared.push(
      block(`class P {`, [
        ...(this.options.typed ? [leaf("x: number; y: number;")] : []),
        leaf(`constructor(x${num}, y${num}) { this.x = x; this.y = y; }`),
        leaf("sum() { return this.x + this.y; }"),
        leaf(`static make(x${num}) { return new P(x, x); }`),
      ]),
      block(`class Q extends P {`, [
        ...(this.options.typed ? [leaf("k: number;")] : []),
        leaf(`constructor(x${num}, y${num}) { H.t(${this.tick()}); super(x, y); this.k = x; }`),
        leaf(`get zz() { H.t(${this.tick()}); return this.k; }`),
        leaf(`set zz(v) { H.log("Q.zz", v); }`),
        leaf("sum() { return super.sum() + 1; }"),
      ]),
    );

    for (let count = r.int(3) + 2; count > 0; count--) {
      this.newFunction();
      const name = this.name("h");
      const [a, b] = [this.name("a"), this.name("b")];
      const t = this.name("t");
      const s = this.name("s");
      const body = r.pick([
        () => `return ${this.quiet([a, b], 2)};`,
        () => `return ${this.quiet([a], 2)};`,
        () => `return ${a};`,
        () => `return ${b};`,
        // The parameters in the other order, and one of them twice.
        () => `return ${b} ${r.pick(ARITHMETIC)} ${a};`,
        () => `return [${b}, ${a}];`,
        () => `return ${a} + ${b} + ${a};`,
        () => `return ${this.quiet([a, b], 1)} ? ${a} : ${b};`,
        () => `return ${a}.x + ${b};`,
        () => `return ${a} == ${b};`,
        () => `return [${a}, ${b}];`,
        () => `return { x: ${a}, y: ${b} };`,
        () => `const ${t} = ${this.quiet([a, b], 1)}; return ${this.quiet([t, a, b], 1)};`,
        () =>
          `const ${t} = ${this.quiet([a, b], 1)}; const ${s} = ${this.quiet([t, a], 1)}; return ${this.quiet([s, t], 1)};`,
        () => `const ${t} = [${a}, ${b}]; return ${t}[0] ${r.pick(ARITHMETIC)} ${t}[1];`,
        () => `const ${t} = { x: ${a}, y: ${b} }; return ${t}.x ${r.pick(ARITHMETIC)} ${t}.y;`,
        () => `return ${this.num({ ...EMPTY, nums: [a, b] }, 2)};`,
        () => `if (${this.quiet([a, b], 1)}) { return ${a}; } return ${b};`,
        () => `return this === undefined ? ${a} : ${b};`,
        () => `return typeof this;`,
        () => `return arguments.length + ${a};`,
        () => `${a} = ${a} + 1; return ${a} + ${b};`,
        () => `return ${name}.length + ${a};`,
        () => `return (() => ${a} + ${b})();`,
        () => `return new.target === undefined ? ${a} : ${b};`,
      ])();
      this.shared.push(leaf(`function ${name}(${a}${any}, ${b}${any})${any} { ${body} }`));
      this.valueHelpers.push(name);
    }

    for (let count = r.int(2) + 1; count > 0; count--) {
      this.newFunction();
      const name = this.name("w");
      const [o, a] = [this.name("o"), this.name("a")];
      const t = this.name("t");
      const body = r.pick([
        () => `${o}.x = ${a}; ${o}.y = ${o}.x + ${a};`,
        () => `${o}.x = ${a}; ${o}.y = ${a};`,
        () => `${o}.x = ${a}; ${o}.y = ${a};`,
        () => `${o}.y = ${a}; ${o}.x = ${a};`,
        () => `${o}.x += ${a}; H.log("w", ${a});`,
        () => `const ${t} = ${o}.x; ${o}.x = ${o}.y; ${o}.y = ${t} + ${a};`,
        () => `if (${a} > 2) { ${o}.x = ${a}; } else { ${o}.y = ${a}; }`,
        () => `${o}.zz = ${a};`,
        () => `H.keep(${o}); ${o}.x = ${a};`,
        () => `${a} = ${a} + 1; ${o}.x = ${a};`,
        () => `H.log("w", ${a}); H.log("w", ${a});`,
        // The argument is read again after a call that may have changed it.
        () => `${o}.x = ${a}; bumpG(); ${o}.y = ${a};`,
        () => `H.log("w", ${a}); bumpG(); H.log("w", ${a});`,
        () => `let ${t} = ${a}; ${t} += ${o}.x; ${o}.y = ${t};`,
      ])();
      // A strict helper in a sloppy file: its failed writes throw, the caller's do not.
      const directive = !this.options.strict && !this.options.typed && r.chance(0.5);
      this.shared.push(
        leaf(
          `function ${name}(${o}${any}, ${a}${any})${this.type(": void")} { ${directive ? '"use strict"; ' : ""}${body} }`,
        ),
      );
      this.voidHelpers.push(name);
    }

    for (let count = r.int(3) + 2; count > 0; count--) {
      this.newFunction();
      const name = this.name("u");
      const p = this.name("p");
      const body = r.pick([
        () => `return ${p}.x + ${p}.y;`,
        () => `return ${p}.x;`,
        () => `H.keep(${p}); return ${p}.x;`,
        () => `${p}.seen = (${p}.seen || 0) + 1; return ${p}.seen;`,
        () => `H.keep(() => ${p}.x); return 1;`,
        () => `return ${p} == 0 ? 1 : 2;`,
        () => `return ${p} === ${p} ? ${p}.y : 0;`,
        () => `return ${p}.x * ${p}.x + ${p}.y;`,
        () => `return ${p}.zz;`,
        () => `return ${p} + 1;`,
        () => `return typeof ${p};`,
        () => `return "x" in ${p} ? 1 : 0;`,
        () => `return ${p}.y - ${p}.w;`,
        () => `return Object.keys(${p}).length;`,
        () => `for (const k in ${p}) { H.log("key", k); } return 0;`,
        () => `return ${p}.sum ? ${p}.sum() : -1;`,
      ])();
      this.shared.push(leaf(`function ${name}(${p}${vec})${any} { ${body} }`));
      this.objectHelpers.push(name);
    }

    for (let count = r.int(2) + 1; count > 0; count--) {
      this.newFunction();
      const name = this.name("m");
      const [a, b] = [this.name("a"), this.name("b")];
      const o = this.name("o");
      const body = r.pick([
        () => `return { x: ${a}, y: ${b} };`,
        () => `return { x: ${a} + ${b}, y: ${a} };`,
        () => `const ${o} = { x: ${a}, y: ${b} }; return ${o};`,
        () => `const ${o}${vec} = { x: ${a}, y: ${b} }; ${o}.zz = ${a}; return ${o};`,
        () => `return { x: ${a}, y: ${b}, get zz() { H.t(${this.tick()}); return 1; } };`,
        () => `return H.keep({ x: ${a}, y: ${b} });`,
        () => `return ${a} > 1 ? { x: ${a}, y: ${b} } : { y: ${b}, x: ${a} };`,
      ])();
      this.shared.push(leaf(`function ${name}(${a}${num}, ${b}${num})${vec} { ${body} }`));
      this.makers.push(name);
    }
  }

  // ---- statements -------------------------------------------------------

  /** A few statements that do something visible with what is in scope. */
  /** A resource that records when it is disposed. In an async function it may be awaited. */
  private disposable(name: string): string {
    if (this.inAsync && this.r.chance(0.3)) {
      // Nothing to dispose, but leaving the block still waits one turn.
      return `Promise.resolve().then(() => H.log("micro", ${this.tick()})); { await using ${name} = null; } H.log("after", 1);`;
    }
    return this.inAsync && this.r.chance(0.6)
      ? `await using ${name} = { async [Symbol.asyncDispose]() { H.t(${this.tick()}); } };`
      : `using ${name} = { [Symbol.dispose]() { H.t(${this.tick()}); } };`;
  }

  private filler(scope: Scope, count: number, depth: number): Statement[] {
    const out: Statement[] = [];
    for (let index = 0; index < count; index++) out.push(this.statement(scope, depth));
    return out;
  }

  private statement(scope: Scope, depth: number): Statement {
    const r = this.r;
    const n = () => this.num(scope, 2);
    const choice = r.int(depth <= 0 ? 10 : 26);
    if (choice < 3) return leaf(`H.log("v", ${n()});`);
    if (choice < 4 && scope.lets.length > 0) return leaf(`${r.pick(scope.lets)} = ${n()};`);
    if (choice < 6 && scope.objs.length > 0) {
      return leaf(`${r.pick(scope.objs)}.${r.pick(["x", "y", "zz", "w"])} = ${n()};`);
    }
    if (choice < 7 && scope.objs.length > 0 && this.voidHelpers.length > 0) {
      return leaf(`${r.pick(this.voidHelpers)}(${r.pick(scope.objs)}, ${n()});`);
    }
    if (choice < 8 && scope.objs.length > 0) return leaf(`H.log("o", ${r.pick(scope.objs)});`);
    if (choice < 9 && scope.arrs.length > 0) {
      const array = r.pick(scope.arrs);
      return leaf(
        r.pick([
          `if (${array}.length < 7) ${array}.push(${n()});`,
          `${array}.pop();`,
          `${array}[${r.int(5)}] = ${n()};`,
          `H.log("a", ${array});`,
          `${array}.length = ${r.int(4)};`,
        ]),
      );
    }
    if (choice < 10)
      return leaf(this.options.minified ? `(${n()}), ${n()};` : `H.log("v", ${n()});`);
    const inner = (extra: Partial<Scope> = {}) =>
      this.filler(scopeWith(scope, extra), r.int(2) + 1, depth - 1);
    if (choice < 13) {
      return block(`if (${n()}) {`, [...inner(), leaf("} else {"), ...inner()].filter(Boolean));
    }
    if (choice < 15) {
      const error = this.name("e");
      return block("try {", [
        ...inner(),
        leaf(`} catch (${error}) {`),
        leaf(`H.caught(${error});`),
        ...(r.chance(0.5) ? [leaf("} finally {"), leaf(`H.t(${this.tick()});`)] : []),
      ]);
    }
    if (choice < 17) {
      const i = this.name("i");
      const label = this.name("L");
      const labelled = r.chance(0.4);
      return block(
        `${labelled ? label + ": " : ""}for (let ${i} = 0; ${i} < ${r.int(4) + 1}; ${i}++) {`,
        [
          ...(labelled && r.chance(0.6)
            ? [leaf(`if (${this.quiet([i], 1)}) ${r.pick(["continue", "break"])} ${label};`)]
            : r.chance(0.3)
              ? [leaf(`if (${this.quiet([i], 1)}) ${r.pick(["continue", "break"])};`)]
              : []),
          ...inner({ nums: [i] }),
          ...(r.chance(0.3) ? [leaf(`H.keep(() => ${i});`)] : []),
        ],
      );
    }
    if (choice < 18) {
      return block(`switch (${n()}) {`, [
        leaf("case 1:"),
        ...inner(),
        ...(r.chance(0.5) ? [leaf("break;")] : []),
        leaf("case 2: {"),
        ...inner(),
        leaf("}"),
        leaf("default:"),
        ...inner(),
      ]);
    }
    if (choice < 19) {
      const [a, b] = [this.name("a"), this.name("b")];
      const pattern = r.pick([
        `const [${a}, ${b} = ${n()}] = [${n()}, ${r.chance(0.5) ? "undefined" : n()}];`,
        `const { x: ${a}, y: ${b} = ${n()} } = ${this.obj(scope, 1)};`,
        `const [${a}, ...${b}] = [${n()}, ${n()}, ${n()}];`,
        `const { x: ${a}, ...${b} } = { x: ${n()}, y: ${n()}, z: ${n()} };`,
      ]);
      return block("{", [leaf(pattern), leaf(`H.log("d", [${a}, ${b}]);`)]);
    }
    if (choice < 20) return leaf(`if (${n()} > 6) throw new RangeError("r");`);
    if (choice < 21) {
      const v = this.name("v");
      return block("{", [leaf(`${this.keyword("const")} ${v} = ${n()};`), ...inner({ nums: [v] })]);
    }
    if (choice < 22) {
      const d = this.name("d");
      return block("{", [
        // Helper code that stood in for `using` would call this `push`.
        ...(this.options.hostilePrototypes && r.chance(0.5)
          ? [
              leaf(
                `{ const push = Array.prototype.push; Array.prototype.push = function (...items) { H.log("push", items.length); return push.apply(this, items); }; }`,
              ),
            ]
          : []),
        leaf(this.disposable(d)),
        ...inner(),
      ]);
    }
    if (choice < 23 && this.options.minified) {
      // The inner function is not async, whatever the unit is.
      const outerAsync = this.inAsync;
      this.inAsync = false;
      const functionBody = inner();
      this.inAsync = outerAsync;
      return block("(function () {", functionBody, "})();");
    }
    if (choice < 24) {
      const g = this.name("g");
      const x = this.name("x");
      return block("{", [
        leaf(`function* ${g}() { yield ${n()}; H.t(${this.tick()}); yield ${n()}; }`),
        leaf(`for (const ${x} of ${g}()) { H.log("y", ${x}); ${r.chance(0.3) ? "break;" : ""} }`),
      ]);
    }
    if (choice < 25) {
      const o = this.name("o");
      return block("{", [
        leaf(`${this.keyword("const")} ${o}${this.type(": any")} = ${this.obj(scope, 2)};`),
        ...inner({ objs: [o] }),
      ]);
    }
    return leaf(`H.log("s", [...[${n()}, ${n()}], ${n()}]);`);
  }

  /** Changes to the built-in prototypes, each visible when something relies on them. */
  private pollution(): Statement[] {
    const r = this.r;
    if (!this.options.hostilePrototypes || r.chance(0.55)) return [];
    const n = this.tick();
    return [
      leaf(
        r.pick([
          `Object.defineProperty(Object.prototype, "zz", { set(v) { H.log("set zz", v); }, get() { H.t(${n}); return 9; }, configurable: true });`,
          `Object.defineProperty(Object.prototype, "w", { value: 9, writable: false, configurable: true });`,
          `Object.prototype.w = 9;`,
          `Object.prototype.zz = 4;`,
          `Object.defineProperty(Object.prototype, "x", { set(v) { H.log("set x", v); }, get() { return 3; }, configurable: true });`,
          `Object.defineProperty(Array.prototype, "2", { get() { H.t(${n}); return 7; }, set(v) { H.log("set 2", v); }, configurable: true });`,
          `Array.prototype[5] = 7;`,
          `{ const push = Array.prototype.push; Array.prototype.push = function (...items) { H.log("push", items.length); return push.apply(this, items); }; }`,
          `{ const pop = Array.prototype.pop; Array.prototype.pop = function () { H.t(${n}); return pop.call(this); }; }`,
          `Array.prototype[Symbol.iterator] = function* () { H.t(${n}); for (let i = 0; i < this.length; i++) yield this[i]; };`,
          `Object.defineProperty(Object.prototype, "kind", { set(v) { H.log("set kind", v); }, get() { return 1; }, configurable: true });`,
          `Object.defineProperty(Object.prototype, "0", { get() { H.t(${n}); return 8; }, configurable: true });`,
        ]),
      ),
    ];
  }

  // ---- units ------------------------------------------------------------

  private unit(index: number): Program["units"][number] {
    const r = this.r;
    this.newFunction();
    const name = `unit${index}`;
    const isAsync = r.chance(0.15);
    this.inAsync = isAsync;
    const n = this.name("n");
    const base: Scope = { ...EMPTY, nums: [n], lets: [n] };
    const body: Statement[] = [
      ...this.pollution(),
      leaf(`let ${n}${this.type(": any")} = ${r.pick(NUMBERS)};`),
    ];
    const scenarios: (() => Statement[])[] = [
      () => this.scratchObject(base),
      () => this.tuple(base),
      () => this.builtObject(base),
      () => this.arrayLoop(base),
      () => this.countedLoop(base),
      () => this.helperCalls(base),
      () => this.loopAllocation(base),
      () => this.constants(base),
      () => this.commandBuffer(base),
      () => this.madeObject(base),
      () => this.earlyRead(base),
      () => this.watchedObject(base),
      () => this.resultAsReference(base),
      () => this.changingArgument(base),
      () => this.strictness(base),
      () => this.filler(base, r.int(4) + 2, 3),
    ];
    for (let count = r.int(2) + 1; count > 0; count--) body.push(...r.pick(scenarios)());
    if (r.chance(0.03)) {
      // Direct eval reads a local by name. Nothing in the code shows the use.
      const d = this.name("d");
      body.push(
        leaf(`const ${d} = ${r.pick(NUMBERS)};`),
        leaf(`H.log("ev", eval(${JSON.stringify(d)}) + eval(${JSON.stringify(n)}));`),
      );
    }
    if (!this.options.strict && !this.options.typed && r.chance(0.08)) {
      // Names that mean something else at run time than they do on the page.
      const [o, s] = [this.name("o"), this.name("s")];
      const helper = r.pick(this.valueHelpers);
      body.push(
        r.chance(0.5)
          ? leaf(
              `const ${o} = { x: ${n}, y: 2 }; const ${s} = { ${o}: { x: 9, y: 9 } }; with (${s}) { H.log("with", ${o}.x + ${o}.y); }`,
            )
          : leaf(
              `eval("var ${helper} = function () { return 0; }"); H.log("ev", ${helper}(1, 2));`,
            ),
      );
    }
    if (isAsync) body.push(leaf(`await null; H.t(${this.tick()});`));
    if (isAsync && r.chance(0.3)) {
      // An object with no disposer cannot be held by `await using`: the declaration throws.
      const o = this.name("o");
      body.push(
        block("try {", [
          leaf(`await using ${o} = { x: ${n}, y: 2 };`),
          leaf(`H.log("f", ${o}.x + ${o}.y);`),
          leaf("} catch (e) {"),
          leaf("H.caught(e);"),
        ]),
      );
    }
    if (isAsync && r.chance(0.5)) {
      // An unused name, but not a dead one: a number cannot be disposed, so this throws.
      body.push(
        leaf(`await using ${this.name("d")} = ${r.pick(["5", "5", "null", "undefined"])};`),
      );
    }
    body.push(leaf(`return ${this.num(base, 1)};`));
    return {
      name,
      isAsync,
      statement: block(`${isAsync ? "async " : ""}function ${name}()${this.type(": any")} {`, body),
    };
  }

  /** `const o = { x, y }` used through its fields: scratch-elision. */
  private scratchObject(scope: Scope): Statement[] {
    const r = this.r;
    const o = this.name("o");
    const inner = scopeWith(scope, { objs: [o] });
    const keys = r.pick([["x", "y"], ["x", "y"], ["y", "x"], ["x"], ["x", "y", "zz"]]);
    const literal =
      `{ ${keys.map((key) => `${key}: ${this.num(scope, 2)}`).join(", ")}` +
      r.pick(["", "", "", ", __proto__: null", `, get w() { H.t(${this.tick()}); return 1; }`]) +
      " }";
    // `await using` on an object with no disposer throws where it is declared.
    const awaited = this.inAsync && r.chance(0.6);
    const out: Statement[] = [
      leaf(
        `${awaited ? "await using" : this.keyword(r.pick(["const", "const", "let"]))} ${o}${this.type(": V")} = ${literal};`,
      ),
    ];
    for (let count = awaited ? 0 : r.int(4) + 1; count > 0; count--) {
      out.push(
        r.pick([
          () => leaf(`${o}.x = ${this.num(inner, 2)};`),
          () => leaf(`${o}.y = ${o}.x ${r.pick(ARITHMETIC)} ${this.num(scope, 1)};`),
          () => leaf(`${o}.${r.pick(["zz", "w"])} = ${this.num(scope, 1)};`),
          () => leaf(`H.log("f", ${o}.${r.pick(["x", "y", "zz", "w", "toString"])});`),
          () => leaf(`H.log("f", ${o}.x ${r.pick(ARITHMETIC)} ${o}.y);`),
          () => leaf(`${scope.lets[0]} = ${o}.x + ${o}.y;`),
          () => this.statement(inner, 1),
          () => leaf(`H.log("esc", ${o});`),
          () => leaf(`H.keep(() => ${o}.x);`),
          () => leaf(`${o}.x++;`),
          () => leaf(`delete ${o}.y;`),
          () => leaf(`H.log("in", "zz" in ${o});`),
        ])(),
      );
    }
    out.push(leaf(`H.log("f", ${o}.x + ${o}.y);`));
    return out;
  }

  /** `const t = [a, b]` read by index: tuple-sroa. */
  private tuple(scope: Scope): Statement[] {
    const r = this.r;
    const t = this.name("t");
    const size = r.int(3) + 1;
    const elements = Array.from({ length: size }, () => this.num(scope, 2));
    if (r.chance(0.1)) elements[r.int(size)] = "";
    const out: Statement[] = [
      leaf(`${this.keyword("const")} ${t}${this.type(": any[]")} = [${elements.join(", ")}];`),
    ];
    for (let count = r.int(3) + 1; count > 0; count--) {
      out.push(
        r.pick([
          () => leaf(`H.log("e", ${t}[${r.int(size + 1)}]);`),
          () => leaf(`${t}[${r.int(size)}] = ${this.num(scope, 1)};`),
          () => leaf(`H.log("e", ${t}[0] ${r.pick(ARITHMETIC)} ${t}[${r.int(size)}]);`),
          () => leaf(`H.log("len", ${t}.length);`),
          () => leaf(`H.log("esc", ${t});`),
          () => leaf(`${scope.lets[0]} = ${t}[${r.int(size)}];`),
          () => leaf(`${t}[${r.int(size)}]++;`),
        ])(),
      );
    }
    return out;
  }

  /** `const o = {}; o.a = ...` : shape-stabilization and scratch-elision. */
  private builtObject(scope: Scope): Statement[] {
    const r = this.r;
    const o = this.name("o");
    const inner = scopeWith(scope, { objs: [o] });
    const out: Statement[] = [
      leaf(
        `${this.keyword("const")} ${o}${this.type(": any")} = ${r.pick(["{}", "{}", `{ x: ${this.num(scope, 1)} }`, "{ __proto__: null }"])};`,
      ),
    ];
    const keys = ["x", "y", "zz", "w", "kind"];
    if (this.options.hostilePrototypes && r.chance(0.4)) {
      // An assignment finds this setter on the prototype. A definition would not.
      const key = r.pick(["x", "y"]);
      return [
        leaf(
          `Object.defineProperty(Object.prototype, "${key}", { set(v) { H.log("set ${key}", v); }, get() { return 3; }, configurable: true });`,
        ),
        leaf(`const ${o}${this.type(": any")} = {};`),
        leaf(`${o}.x = ${this.num(scope, 1)};`),
        leaf(`${o}.y = ${this.num(scope, 1)};`),
        leaf(`H.log("built", ${o}.x + ${o}.y, Object.keys(${o}));`),
      ];
    }
    for (let count = r.int(4) + 1; count > 0; count--) {
      out.push(
        r.pick([
          () => leaf(`${o}.${r.pick(keys)} = ${this.num(scope, 2)};`),
          () => leaf(`${o}.${r.pick(keys)} = ${this.num(inner, 1)};`),
          () => leaf(`${o}.y = ${o}.x;`),
          () => leaf(`H.t(${this.tick()});`),
          () => leaf(`H.log("v", ${this.num(scope, 1)});`),
          () => leaf(`if (${this.num(scope, 1)}) ${o}.${r.pick(keys)} = ${this.num(scope, 1)};`),
        ])(),
      );
    }
    out.push(
      leaf(
        r.pick([
          `H.log("built", ${o});`,
          `H.log("built", ${o}.x + ${o}.y);`,
          `H.keep(${o});`,
          `H.log("keys", Object.keys(${o}));`,
        ]),
      ),
    );
    return out;
  }

  /** `for (let i = 0; i < a.length; i++)`: loop-bound-cache. */
  private arrayLoop(scope: Scope): Statement[] {
    const r = this.r;
    const a = this.name("a");
    const i = this.name("i");
    const inner = scopeWith(scope, { arrs: [a], nums: [i] });
    const elements = Array.from({ length: r.int(4) + 1 }, () => this.num(scope, 1));
    if (r.chance(0.1)) elements[r.int(elements.length)] = "";
    const loopBody: Statement[] = [];
    for (let count = r.int(3) + 1; count > 0; count--) {
      loopBody.push(
        r.pick([
          () => leaf(`H.log("el", ${a}[${i}]);`),
          () => leaf(`${scope.lets[0]} = ${a}[${i}] ${r.pick(ARITHMETIC)} ${i};`),
          () => leaf(`if (${a}.length < 6 && ${this.quiet([i], 1)}) ${a}.push(${i});`),
          () => leaf(`if (${this.quiet([i], 1)}) ${a}.pop();`),
          () => leaf(`H.log("el", [...${a}].length);`),
          () => leaf(`H.log("el", ${a}[${i} + 1]);`),
          () => this.statement(inner, 1),
          () => leaf(`H.keep(() => ${a}[${i}]);`),
          () => leaf(`if (${a}.length < 6) H.id(${a}).push(1);`),
        ])(),
      );
    }
    if (this.options.hostilePrototypes && r.chance(0.5)) {
      // Array.prototype answers a read past the end, or the iteration, and cuts the array short.
      const size = r.int(3) + 3;
      const plain = Array.from({ length: size }, (_, k) => String(k + 1));
      const past = r.chance(0.5);
      const patch = past
        ? `Object.defineProperty(Array.prototype, "${size}", { get() { H.t(${this.tick()}); if (this.length > 1) this.length = 1; return 7; }, configurable: true });`
        : `{ const values = Array.prototype.values; Array.prototype[Symbol.iterator] = function () { H.t(${this.tick()}); if (this.length > 1) this.length = this.length - 1; return values.call(this); }; }`;
      return [
        leaf(patch),
        leaf(`const ${a}${this.type(": any[]")} = [${plain.join(", ")}];`),
        block(`for (let ${i} = 0; ${i} < ${a}.length; ${i}++) {`, [
          leaf(`H.log("el", ${a}[${i}]);`),
          leaf(past ? `H.log("el", ${a}[${i} + 2]);` : `H.log("el", [...${a}].length);`),
        ]),
        leaf(`H.log("arr", ${a}.length);`),
      ];
    }
    return [
      leaf(`${this.keyword("const")} ${a}${this.type(": any[]")} = [${elements.join(", ")}];`),
      block(
        `for (let ${i} = 0; ${i} ${r.pick(["<", "<", "<", "<="])} ${a}.length${r.chance(0.1) ? " && " + i + " < 8" : ""}; ${r.pick([`${i}++`, `${i}++`, `++${i}`, `${i} += 1`, `${i} += 2`])}) {`,
        loopBody,
      ),
      leaf(r.chance(0.3) ? `H.log("arr", ${a});` : `H.log("arr", ${a}.length);`),
    ];
  }

  /** `for (let i = 0; i < 3; i++)`: loop-unroll. */
  private countedLoop(scope: Scope): Statement[] {
    const r = this.r;
    const i = this.name("i");
    const label = this.name("L");
    const labelled = r.chance(0.25);
    const inner = scopeWith(scope, { nums: [i] });
    const loopBody: Statement[] = [];
    for (let count = r.int(3) + 1; count > 0; count--) {
      loopBody.push(
        r.pick([
          () => leaf(`H.log("i", ${this.quiet([i], 2)});`),
          () => leaf(`${scope.lets[0]} = ${this.num(inner, 2)};`),
          () => leaf(`H.keep(() => ${i});`),
          () =>
            leaf(
              `if (${this.quiet([i], 1)}) ${r.pick(["continue", "break"])}${labelled ? " " + label : ""};`,
            ),
          () => this.statement(inner, 2),
          () => leaf(`if (${this.quiet([i], 1)}) return ${i};`),
          () =>
            block("try {", [
              leaf(`H.log("i", ${this.num(inner, 1)});`),
              leaf("} finally {"),
              leaf(`H.t(${this.tick()});`),
            ]),
          () => leaf(`const ${this.name("c")} = ${i} * 2;`),
          () => leaf(`${i}${r.pick(["++", " += 0", " = " + i])};`),
        ])(),
      );
    }
    const bound = r.pick(["1", "2", "3", "4", "0", "5", scope.lets[0]!]);
    const start = r.pick(["0", "0", "0", "1", "(-1)"]);
    // A bound that the loop can change may never be reached. The fuse point stops such a run.
    if (bound === scope.lets[0]) loopBody.unshift(leaf(`H.t(${this.tick()});`));
    return [
      block(
        `${labelled ? label + ": " : ""}for (${r.pick(["let", "let", "let", "var"])} ${i} = ${start}; ${i} ${r.pick(["<", "<", "<="])} ${bound}; ${r.pick([`${i}++`, `${i}++`, `${i} += 1`, `${i} += 2`])}) {`,
        loopBody,
      ),
    ];
  }

  /** Calls to the shared helpers with every kind of argument: inline. */
  private helperCalls(scope: Scope): Statement[] {
    const r = this.r;
    const out: Statement[] = [];
    const o = this.name("o");
    out.push(leaf(`const ${o}${this.type(": any")} = ${this.obj(scope, 1)};`));
    const inner = scopeWith(scope, { objs: [o] });
    for (let count = r.int(4) + 1; count > 0; count--) {
      const helper = r.pick(this.valueHelpers);
      const arg = () =>
        r.pick([
          () => this.num(inner, 2),
          () => this.num(inner, 0),
          () => this.hostileValue(),
          () => `${o}.x`,
          () => o,
          () => `H.v(${this.tick()}, ${this.num(inner, 1)})`,
          () => `${scope.lets[0]}++`,
          () => scope.lets[0]!,
          () => `{ x: ${this.num(inner, 1)}, y: ${this.num(inner, 1)} }`,
        ])();
      out.push(
        r.pick([
          () => leaf(`H.log("call", ${helper}(${arg()}, ${arg()}));`),
          () => leaf(`${scope.lets[0]} = ${helper}(${arg()}, ${arg()});`),
          () => leaf(`const ${this.name("c")} = ${helper}(${arg()}, ${arg()});`),
          () => leaf(`return ${helper}(${arg()}, ${arg()});`),
          () => leaf(`if (${helper}(${arg()}, ${arg()})) { H.t(${this.tick()}); }`),
          () => leaf(`${helper}(${arg()}, ${arg()});`),
          () =>
            leaf(`${r.pick(this.voidHelpers)}(${r.pick([o, o, this.obj(inner, 1)])}, ${arg()});`),
          () => leaf(`${r.pick(this.voidHelpers)}(${o}, G0); H.log("call", ${o});`),
          // A write to a frozen object throws in strict code and is dropped in sloppy code.
          // A class body is always strict, so the call sits in one half the time.
          () => {
            const call = `try { ${r.pick(this.voidHelpers)}(Object.freeze({ x: 1, y: 2 }), ${this.num(inner, 0)}); H.log("call", "quiet"); } catch (e) { H.caught(e); }`;
            const c = this.name("C");
            return leaf(
              r.chance(0.5) ? call : `class ${c} { static run() { ${call} } } ${c}.run();`,
            );
          },
          // A setter changes the variable that is also the second argument.
          () => {
            const s = this.name("s");
            const v = scope.lets[0]!;
            return leaf(
              `const ${s}${this.type(": any")} = { set x(q) { ${v} = ${v} + 1; H.log("set", q); }, get x() { return 5; }, y: 0 }; ` +
                `${r.pick(this.voidHelpers)}(${s}, ${v}); H.log("call", ${s}.y, ${v});`,
            );
          },
          () => leaf(`H.log("call", ${helper}(${arg()}));`),
          // Two arguments whose order shows, and a variable next to a change of it.
          () =>
            leaf(
              `H.log("call", ${helper}(H.v(${this.tick()}, ${this.num(inner, 0)}), H.v(${this.tick()}, ${this.num(inner, 0)})));`,
            ),
          () => leaf(`H.log("call", ${helper}(${scope.lets[0]}, ${scope.lets[0]}++));`),
          () =>
            leaf(
              `H.log("call", ${helper}(${scope.lets[0]}, (${scope.lets[0]} = ${this.num(inner, 0)})));`,
            ),
          () => leaf(`H.log("call", ${helper}.call(${o}, ${arg()}, ${arg()}));`),
          () =>
            leaf(`H.log("call", ${helper}(${arg()}, ${arg()}) + ${helper}(${arg()}, ${arg()}));`),
          () => leaf(`H.log("call", new ${helper}(${arg()}, ${arg()}));`),
        ])(),
      );
    }
    if (r.chance(0.06)) {
      const helper = r.pick(this.valueHelpers);
      out.unshift(leaf(`${helper} = function () { H.t(${this.tick()}); return 1; };`));
    }
    return out.filter(
      (statement, index) => index === out.length - 1 || !statement.head.startsWith("return "),
    );
  }

  /** An object made in each turn of a loop: hoist-reuse. */
  private loopAllocation(scope: Scope): Statement[] {
    const r = this.r;
    const i = this.name("i");
    const p = this.name("p");
    const inner = scopeWith(scope, { nums: [i] });
    const withP = scopeWith(inner, { objs: [p] });
    const loopBody: Statement[] = [
      leaf(
        `const ${p}${this.type(": V")} = { x: ${this.num(inner, 1)}, y: ${this.num(inner, 1)}${r.pick(["", "", "", "", ", toString: function named() { return 'p'; }", ", valueOf: function named() { H.keep(this); return 0; }", ", valueOf: function named() { H.keep(this); return 0; }"])} };`,
      ),
    ];
    const clean = r.chance(0.5);
    if (r.chance(0.15)) {
      // The only use hands the object to code that keeps it.
      loopBody.push(leaf(`H.keep(${p});`));
      return [block(`for (let ${i} = 0; ${i} < ${r.int(3) + 2}; ${i}++) {`, loopBody)];
    }
    if (loopBody[0]!.head.includes("valueOf")) {
      // The only use is a call that looks harmless, and hands the object to its own method.
      loopBody.push(leaf(`H.log("u", eq0(${p}));`));
      return [block(`for (let ${i} = 0; ${i} < ${r.int(3) + 2}; ${i}++) {`, loopBody)];
    }
    for (let count = r.int(3) + 1; count > 0; count--) {
      loopBody.push(
        r.pick([
          ...(clean
            ? [
                () =>
                  leaf(
                    `H.log("u", ${r.pick(this.objectHelpers)}(${p}) + ${r.pick(this.objectHelpers)}(${p}));`,
                  ),
                () => leaf(`${scope.lets[0]} = ${r.pick(this.objectHelpers)}(${p});`),
              ]
            : [
                () => this.statement(withP, 1),
                () => leaf(`H.log("u", ${p} == ${this.num(inner, 0)});`),
                () => leaf(`H.log("u", ${p} + "");`),
                () => leaf(`if (${this.quiet([i], 1)}) continue;`),
              ]),
          () => leaf(`H.log("u", ${r.pick(this.objectHelpers)}(${p}));`),
          () => leaf(`${scope.lets[0]} = ${r.pick(this.objectHelpers)}(${p});`),
          () => leaf(`${r.pick(this.voidHelpers)}(${p}, ${this.num(inner, 1)});`),
          () => leaf(`H.log("u", ${p}.x + ${p}.y);`),
          () => leaf(`${p}.x = ${this.num(inner, 1)};`),
          // The object outlives its turn of the loop.
          () => leaf(`H.keep(${p}); ${p}.x = ${i};`),
        ])(),
      );
    }
    return [block(`for (let ${i} = 0; ${i} < ${r.int(3) + 2}; ${i}++) {`, loopBody)];
  }

  /** Constant conditions and unused values: constant-fold and dead-code-elimination. */
  private constants(scope: Scope): Statement[] {
    const r = this.r;
    const [a, b, c] = [this.name("A"), this.name("B"), this.name("c")];
    const d = this.name("d");
    const out: Statement[] = [
      leaf(
        `const ${a} = ${r.pick(["3", "0", "1", "(-0)", "0.5", "(0 / 0)", '"3"', "true", "10n", "null"])};`,
      ),
      leaf(
        `const ${b} = ${a} ${r.pick([...ARITHMETIC, ...COMPARISON])} ${r.pick(["2", "0", "1", a, '"2"'])};`,
      ),
    ];
    const inner = scopeWith(scope, { nums: [a, b] });
    for (let count = r.int(4) + 1; count > 0; count--) {
      out.push(
        r.pick([
          () =>
            block(
              `if (${r.pick([b, `${a} > 1`, "false", "true", "0", `${b} === ${b}`, `typeof ${a} === "number"`])}) {`,
              [
                ...this.filler(inner, 1, 1),
                ...(r.chance(0.3) ? [leaf(`var ${d} = 1;`)] : []),
                ...(r.chance(0.2) ? [leaf(`function ${c}() { return 1; }`)] : []),
                leaf("} else {"),
                ...this.filler(inner, 1, 1),
              ],
            ),
          () =>
            leaf(
              `${this.keyword(r.pick(["const", "let"]))} ${this.name("x")} = ${this.num(inner, 2)};`,
            ),
          () => leaf(`const ${this.name("x")} = ${this.obj(inner, 1)};`),
          () => leaf(`(${this.num(inner, 2)});`),
          () => leaf(`H.log("k", ${this.quiet([a, b], 2)});`),
          () => leaf(`H.log("k", ${b} ? ${this.num(inner, 1)} : ${this.num(inner, 1)});`),
          () => leaf(this.disposable(this.name("x"))),
          () => leaf(`H.log("k", typeof ${d} + typeof ${c});`),
          () =>
            block(
              `while (${r.pick(["false", "0", `${b} === "never"`])}) {`,
              this.filler(inner, 1, 1),
            ),
          () => leaf(`return ${this.quiet([a, b], 1)};`),
        ])(),
      );
    }
    return out.filter(
      (statement, index) => index === out.length - 1 || !statement.head.startsWith("return "),
    );
  }

  /** `buf.push({ kind, a })` then a loop over `buf`: command-buffer-sroa. */
  private commandBuffer(scope: Scope): Statement[] {
    const r = this.r;
    const buf = this.name("buf");
    const i = this.name("i");
    const c = this.name("c");
    const out: Statement[] = [leaf(`const ${buf}${this.type(": any[]")} = [];`)];
    if (r.chance(0.5)) {
      // The plain form: commands of one shape, read in bounds, then a reset.
      if (this.options.hostilePrototypes && r.chance(0.5)) {
        // A program may watch `push`. Then one push per command is not three.
        out.unshift(
          leaf(
            `{ const push = Array.prototype.push; Array.prototype.push = function (...items) { H.log("push", items.length); return push.apply(this, items); }; }`,
          ),
        );
      }
      for (let count = r.int(3) + 1; count > 0; count--) {
        out.push(
          leaf(
            `${buf}.push({ kind: ${r.int(3)}, a: ${this.num(scope, 1)}, b: ${this.num(scope, 1)} });`,
          ),
        );
      }
      if (r.chance(0.45)) {
        // A read that no loop bound covers: past the end it gives undefined, and the field read throws.
        const d = this.name("c");
        out.push(
          block("try {", [
            leaf(`const ${d} = ${buf}[${r.int(5)}];`),
            leaf(`H.log("cmd", ${d}.kind + ${d}.a);`),
            leaf("} catch (e) {"),
            leaf("H.caught(e);"),
          ]),
        );
      }
      out.push(
        block(
          `for (let ${i} = 0; ${i} ${r.pick(["<", "<", "<", "<", "<", "<="])} ${buf}.length; ${i}++) {`,
          [
            leaf(`const ${c} = ${buf}[${i}];`),
            leaf(
              r.pick([
                `H.log("cmd", ${c}.kind + ${c}.a);`,
                `H.log("cmd", [${c}.kind, ${c}.a, ${c}.b]);`,
                `if (${c}.kind === 1) { H.log("cmd", ${c}.a); } else { H.log("cmd", ${c}.b); }`,
              ]),
            ),
          ],
        ),
        // Mostly a reset. Sometimes a cut that keeps commands, which is not one.
        leaf(`${buf}.length = ${r.pick(["0", "0", "0", "1", "2"])};`),
        leaf(`H.log("buf", ${buf}.length);`),
      );
      if (r.chance(0.4)) {
        // Stretch the buffer: the new places hold nothing, and reading a field of nothing throws.
        const [j, d] = [this.name("j"), this.name("c")];
        out.push(
          leaf(`${buf}.push({ kind: 1, a: 2, b: 3 });`),
          leaf(`${buf}.length = ${r.int(3) + 2};`),
          block("try {", [
            block(`for (let ${j} = 0; ${j} < ${buf}.length; ${j}++) {`, [
              leaf(`const ${d} = ${buf}[${j}];`),
              leaf(`H.log("cmd", ${d}.kind + ${d}.a);`),
            ]),
            leaf("} catch (e) {"),
            leaf("H.caught(e);"),
          ]),
        );
      }
      return out;
    }
    for (let count = r.int(3) + 1; count > 0; count--) {
      out.push(
        leaf(
          r.pick([
            `${buf}.push({ kind: ${r.int(3)}, a: ${this.num(scope, 1)}, b: ${this.num(scope, 1)} });`,
            `${buf}.push({ kind: ${r.int(3)}, a: ${this.num(scope, 1)}, b: ${this.num(scope, 1)} });`,
            `${buf}.push({ kind: ${r.int(3)}, a: ${this.num(scope, 1)} });`,
            `${buf}.push({ a: ${this.num(scope, 1)}, kind: ${r.int(3)}, b: 0 });`,
            `${buf}.push(${this.obj(scope, 1)});`,
          ]),
        ),
      );
    }
    const loopBody = [
      leaf(`const ${c} = ${buf}[${r.pick([i, i, i, `${i} + 1`, "0"])}];`),
      leaf(
        r.pick([
          `H.log("cmd", ${c}.kind + ${c}.a);`,
          `H.log("cmd", [${c}.kind, ${c}.a, ${c}.b]);`,
          `if (${c}.kind === 1) { H.log("cmd", ${c}.a); } else { H.log("cmd", ${c}.b); }`,
          `H.log("cmd", ${c});`,
          `H.log("cmd", ${c}.a); ${r.chance(0.5) ? `${buf}.length = 0;` : ""}`,
        ]),
      ),
    ];
    out.push(
      block(
        `for (let ${i} = ${r.pick(["0", "0", "0", "1", "-1"])}; ${i} ${r.pick(["<", "<", "<", "<="])} ${buf}.length; ${i}++) {`,
        loopBody,
      ),
      leaf(
        r.pick([
          `${buf}.length = 0;`,
          `${buf}.length = 0;`,
          `${buf}.length = 1;`,
          `${buf}.length = 9;`,
          "",
        ]),
      ),
      leaf(`H.log("buf", ${buf}.length);`),
    );
    return out.filter((statement) => statement.head !== "");
  }

  /** A helper that returns a new object, used through its fields. */
  private madeObject(scope: Scope): Statement[] {
    const r = this.r;
    const o = this.name("o");
    const maker = r.pick(this.makers);
    const out: Statement[] = [
      leaf(`const ${o} = ${maker}(${this.num(scope, 1)}, ${this.num(scope, 1)});`),
    ];
    for (let count = r.int(3) + 1; count > 0; count--) {
      out.push(
        leaf(
          r.pick([
            `H.log("m", ${o}.x + ${o}.y);`,
            `H.log("m", ${maker}(${this.num(scope, 1)}, ${this.num(scope, 0)}).${r.pick(["x", "y", "zz"])});`,
            `H.log("m", ${o}.zz);`,
            `${o}.x = ${this.num(scope, 1)};`,
            `H.log("m", ${o});`,
            `H.log("m", ${o} === ${maker}(1, 2));`,
            `H.log("m", ${r.pick(this.objectHelpers)}(${o}));`,
          ]),
        ),
      );
    }
    return out;
  }

  /**
   * An object whose fields are getters that record each read, declared with a
   * type that says they are plain numbers. Reads of it sit where a pass would
   * drop, move or copy a pure value.
   */
  private watchedObject(scope: Scope): Statement[] {
    const r = this.r;
    const g = this.name("g");
    const helper = this.valueHelpers.length > 0 ? r.pick(this.valueHelpers) : undefined;
    const out: Statement[] = [
      leaf(
        `${this.keyword("const")} ${g}${this.type(": V")} = H.go(${this.tick()}, ${this.num(scope, 1)}, ${this.num(scope, 1)});`,
      ),
    ];
    for (let count = r.int(3) + 1; count > 0; count--) {
      out.push(
        leaf(
          r.pick([
            `const ${this.name("u")} = ${g}.x;`,
            `const ${this.name("u")} = [${g}.y, ${g}.x];`,
            `${g}.x;`,
            `${g}.x, ${g}.y;`,
            `H.log("w", H.v(${this.tick()}, 1) + ${g}.x);`,
            `if (${g}.x) { H.t(${this.tick()}); }`,
            ...(helper
              ? [
                  `H.log("w", ${helper}(${g}.x, H.v(${this.tick()}, 2)));`,
                  `H.log("w", ${helper}(H.v(${this.tick()}, 2), ${g}.y));`,
                  `${helper}(${g}.x, ${g}.y);`,
                ]
              : []),
          ]),
        ),
      );
    }
    return out;
  }

  /**
   * A call whose result is called, tagged or deleted. If the helper returns
   * `p.x` and the call is replaced by `m.x`, then `m.x()` gets `m` as `this`
   * and `delete m.x` removes the field.
   */
  private resultAsReference(scope: Scope): Statement[] {
    const r = this.r;
    const m = this.name("m");
    const helper = r.pick(this.objectHelpers);
    const use = r.pick([
      `H.log("ref", ${helper}(${m})());`,
      `H.log("ref", ${helper}(${m})\`t\`);`,
      `H.log("ref", delete ${helper}(${m}), "x" in ${m});`,
      `H.log("ref", typeof ${helper}(${m}), ${helper}(${m})?.());`,
    ]);
    return [
      leaf(
        `const ${m}${this.type(": any")} = { x: function () { return this === ${m} ? "method" : typeof this; }, y: ${this.num(scope, 0)} };`,
      ),
      block("try {", [leaf(use), leaf("} catch (e) {"), leaf("H.caught(e);")]),
    ];
  }

  /**
   * A write to a frozen object throws in strict code and is dropped in sloppy
   * code. The helper and its caller differ in strictness: a class body is
   * always strict, and so is a function that says so.
   */
  private strictness(scope: Scope): Statement[] {
    const r = this.r;
    const c = this.name("C");
    const call = (helper: string) =>
      `try { ${helper}(Object.freeze({ x: 1, y: 2 }), ${this.num(scope, 0)}); H.log("call", "quiet"); } catch (e) { H.caught(e); }`;
    return [
      leaf(
        this.options.typed || r.chance(0.5)
          ? `class ${c} { static run() { ${call("set2")} } } ${c}.run();`
          : call("set2s"),
      ),
    ];
  }

  /** A setter changes the variable that is also passed as the value to store. */
  private changingArgument(scope: Scope): Statement[] {
    const s = this.name("s");
    const v = scope.lets[0]!;
    return [
      leaf(
        `const ${s}${this.type(": any")} = { set x(q) { ${v} = ${v} + 1; H.log("set", q); }, get x() { return 5; }, y: 0 };`,
      ),
      leaf(`set2(${s}, ${v});`),
      leaf(`H.log("call", ${s}.y, ${v});`),
    ];
  }

  /** A name used before its declaration has run. */
  private earlyRead(scope: Scope): Statement[] {
    const r = this.r;
    if (r.chance(0.4)) {
      // A hoisted function reads a local object while the object is still being built.
      const [g, f, o] = [this.name("g"), this.name("f"), this.name("o")];
      const first = r.pick([`${f}()`, `H.v(${this.tick()}, 1)`, `${f}() + 1`]);
      return [
        leaf(
          // With `y` first, `f` runs after `y` has its value but before the object exists.
          `const ${g} = function ()${this.type(": any")} { const ${o} = ${r.chance(0.5) ? `{ x: ${first}, y: ${this.num(scope, 0)} }` : `{ y: ${this.num(scope, 0)}, x: ${first} }`}; ` +
            `H.log("early", ${o}.x + ${o}.y, ${f}()); return ${o}.x; function ${f}()${this.type(": any")} { return ${o}.y; } };`,
        ),
        block("try {", [
          leaf(`H.log("early", ${g}());`),
          leaf("} catch (e) {"),
          leaf("H.caught(e);"),
        ]),
      ];
    }
    const late = this.name("late");
    const f = this.name("f");
    const helper = r.pick(this.valueHelpers);
    if (r.chance(0.3)) {
      // A loop bound, or a condition, named before its constant has a value.
      const [j, bound] = [this.name("j"), r.int(3) + 2];
      const kind = r.pick(["const", "const", "let", "var"]);
      return [
        leaf(
          r.pick([
            `function ${f}() { for (let ${j} = 0; ${j} < ${late}; ${j}++) { H.log("early", ${j}); } return ${late}; }`,
            `function ${f}() { if (${late} === ${bound}) { H.t(${this.tick()}); } return ${late} + 1; }`,
          ]),
        ),
        block("try {", [
          leaf(`H.log("early", ${f}());`),
          leaf("} catch (e) {"),
          leaf("H.caught(e);"),
        ]),
        leaf(`${kind} ${late} = ${bound};`),
        leaf(`H.log("late", ${f}());`),
      ];
    }
    if (r.chance(0.25)) {
      // A bare read that looks dead. It throws, and the rest of the function never runs.
      return [
        leaf(
          r.pick([
            `const ${this.name("u")} = ${late};`,
            `${late};`,
            `const ${this.name("u")} = [${late}];`,
          ]),
        ),
        leaf(`H.t(${this.tick()});`),
        leaf(`${r.pick(["const", "let"])} ${late} = ${this.num(scope, 0)};`),
        leaf(`H.log("late", ${late});`),
      ];
    }
    return [
      block("try {", [
        leaf(
          r.pick([
            `H.log("early", ${helper}(${late}, H.v(${this.tick()}, 1)));`,
            `H.log("early", ${helper}(H.v(${this.tick()}, 1), ${late}));`,
            `H.log("early", ${f}());`,
            `H.log("early", typeof ${late});`,
            `H.log("early", ${helper}(1, 2));`,
            `const ${this.name("u")} = ${late};`,
            `const ${this.name("u")} = [${late}, 1];`,
            `${late};`,
          ]),
        ),
        leaf(`} catch (e) {`),
        leaf(`H.caught(e);`),
      ]),
      leaf(
        `${r.pick(["const", "let", "const", "var"])} ${late}${this.type(": any")} = ${r.pick([this.num(scope, 1), this.obj(scope, 1), "{ x: 1, y: 2 }", "[1, 2]"])};`,
      ),
      leaf(
        `function ${f}() { return ${r.pick([late, `${late}.x`, `${late} + 1`, `${helper}(${late}, 1)`])}; }`,
      ),
      leaf(`H.log("late", ${f}());`),
    ];
  }

  build(): Program {
    this.makeShared();
    const units: Program["units"] = [];
    for (let index = 0, count = this.r.int(3) + 2; index < count; index++) {
      units.push(this.unit(index));
    }
    return { options: this.options, shared: this.shared, units };
  }
}

/** The options a seed stands for. Each seed fixes the language, style and hostility. */
export function optionsForSeed(seed: number): GeneratorOptions {
  const r = new Random(seed ^ 0x5eed);
  const typed = seed % 3 === 0;
  return {
    seed,
    typed,
    minified: r.chance(0.35),
    hostilePrototypes: r.chance(0.5),
    strict: typed || r.chance(0.5),
  };
}

export function generate(options: GeneratorOptions): Program {
  return new Builder(options).build();
}
