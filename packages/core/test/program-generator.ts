/**
 * Small random programs for differential tests. Each one defines `probe()`,
 * which returns everything the program did that a caller could observe: a log
 * of values in the order they were produced, the objects that escaped, and the
 * final counters. The statements are built from the shapes the optimizer
 * looks for, with side effects, aliases and early exits mixed in.
 */

class Random {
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

const LITERALS = ["0", "1", "2", "3", "5", "7", "-1", "-0", "0.5", "10", "(0 / 0)"];
const OPERATORS = ["+", "-", "*", "%", "|", "&", "^", "<<", ">>>", "<", "<=", "===", "!==", "/"];
const PRELUDE = `
let g = 0;
const log = [];
const kept = [];
function tick(v) { log.push(v); return v; }
function bump() { g += 1; return g; }
function boom(v) { if (v > 6) { throw new RangeError("boom"); } return v; }
function use(p) { return p.x + p.y; }
function keep(p) { kept.push(p); return p.x; }
function mark(p) { p.seen = (p.seen || 0) + 1; return p.seen; }
function later(p) { kept.push(() => p.x); return 1; }
function grow(a) { if (a.length < 6) { a.push(g); } return a.length; }
function pair(a) { return [a, a]; }
function hold(a) { return () => a; }
`;

class Builder {
  private names = 0;
  private readonly helpers: string[] = [];
  private readonly expressionHelpers: string[] = [];
  private readonly voidHelpers: string[] = [];
  private readonly makers: string[] = [];
  private readonly random: Random;
  private readonly throws: boolean;
  constructor(random: Random, throws: boolean) {
    this.random = random;
    this.throws = throws;
  }

  private name(prefix: string): string {
    return `${prefix}${this.names++}`;
  }

  /** An expression over `atoms`. A pure one has no call and no assignment. */
  private expr(depth: number, atoms: readonly string[], pure = false): string {
    const r = this.random;
    if (depth <= 0 || r.chance(0.3)) {
      if (!pure && r.chance(0.3)) {
        const impure = ["tick(" + r.int(9) + ")", "bump()", "n++", "(m = m + 1)", "tick(n)"];
        if (this.throws) impure.push(`boom(${this.expr(0, atoms, true)})`);
        if (this.expressionHelpers.length > 0 && depth > 0) {
          impure.push(
            `${r.pick(this.expressionHelpers)}(${this.expr(depth - 1, atoms)}, ${this.expr(depth - 1, atoms)})`,
          );
        }
        return r.pick(impure);
      }
      return r.chance(0.5) ? r.pick(LITERALS) : r.pick(atoms);
    }
    const left = this.expr(depth - 1, atoms, pure);
    const right = this.expr(depth - 1, atoms, pure);
    const shape = r.int(10);
    if (shape === 0) return `(${left} ? ${right} : ${this.expr(depth - 1, atoms, pure)})`;
    if (shape === 1) return `(${left} && ${right})`;
    if (shape === 2) return `(${left} || ${right})`;
    if (shape === 3) return `(- ${left})`;
    return `(${left} ${r.pick(OPERATORS)} ${right})`;
  }

  private makeHelpers(): void {
    const r = this.random;
    const params = ["a", "b", "g"];
    for (let i = r.int(3) + 1; i > 0; i--) {
      const name = this.name("h");
      const body = r.pick([
        () => `return ${this.expr(2, ["a", "b"], true)};`,
        () => `return ${this.expr(2, params, true)};`,
        () => `return ${this.expr(2, ["a"], true)};`,
        () => `return a;`,
        () => `return ${this.expr(1, ["a", "b"], true)} ? a : b;`,
        () =>
          `const t = ${this.expr(1, params, true)}; return ${this.expr(1, ["t", "a", "b"], true)};`,
        () => `const t = [a, b]; return t[0] ${r.pick(OPERATORS)} t[1];`,
        () => `return ${this.expr(2, params)};`,
        () => `if (${this.expr(1, ["a", "b"], true)}) { return a; } return b;`,
      ])();
      this.helpers.push(`function ${name}(a, b) { ${body} }`);
      this.expressionHelpers.push(name);
    }
    for (let i = r.int(2) + 1; i > 0; i--) {
      const name = this.name("v");
      const body = r.pick([
        "o.x = a; o.y = o.x + a;",
        "o.y = a; o.x = a;",
        "o.x += a; log.push(a);",
        "const t = o.x; o.x = o.y; o.y = t + a;",
        "o.x = a; g += a;",
      ]);
      this.helpers.push(`function ${name}(o, a) { ${body} }`);
      this.voidHelpers.push(name);
    }
    for (let i = r.int(2) + 1; i > 0; i--) {
      const name = this.name("mk");
      const body = r.pick([
        "{ a, b }",
        "{ a: a, b: b }",
        "{ b: b, a: a }",
        "{ a: a, b: a }",
        "{ a: b, b: 1 }",
        "{ a: a, b: a + b }",
        "{ a: a }",
      ]);
      this.helpers.push(`function ${name}(a, b) { return ${body}; }`);
      this.makers.push(name);
    }
  }

  private statement(atoms: readonly string[], depth: number): string {
    const r = this.random;
    const e = (d = 2, pure = false): string => this.expr(d, atoms, pure);
    const kinds: (() => string)[] = [
      // Field-by-field construction.
      () => {
        const o = this.name("o");
        const lines = [r.chance(0.5) ? `const ${o} = {};` : `const ${o} = { x: ${e()} };`];
        lines.push(`${o}.x = ${e()};`);
        if (r.chance(0.3)) lines.push(`tick(${e(1)});`);
        lines.push(`${o}.y = ${r.chance(0.3) ? `${o}.x + ${e(1)}` : e()};`);
        if (r.chance(0.4)) lines.push(`if (${e(1)}) { ${o}.z = ${e(1)}; }`);
        if (r.chance(0.3)) {
          lines.push(
            `if (${e(1)}) { ${o}.p = ${e(1)}; ${o}.q = ${e(1)}; } else { ${o}.p = ${e(1)}; ${o}.q = ${e(1)}; }`,
          );
        }
        if (r.chance(0.15)) {
          // A function declared later can read the object while it is built.
          const peek = this.name("peek");
          lines.push(
            `${o}.w = ${peek}();`,
            `function ${peek}() { return ${o}.y === undefined ? 1 : 2; }`,
          );
        }
        if (r.chance(0.15))
          lines.push(`${o}.r = [${e(1)}]; ${o}.s = ${o}.r; log.push(${o}.r === ${o}.s);`);
        lines.push(
          r.pick([
            `log.push(${o}.x, ${o}.y, ${o}.z);`,
            `log.push(use(${o}));`,
            `log.push(Object.keys(${o}).join());`,
            `kept.push(${o});`,
            `log.push(JSON.stringify(${o}), "z" in ${o});`,
            `log.push(${r.pick(this.voidHelpers)}(${o}, ${e(1)}), ${o}.x, ${o}.y);`,
          ]),
        );
        return lines.join("\n");
      },
      // A local object used only through its fields.
      () => {
        const s = this.name("s");
        const lines = [
          r.chance(0.15)
            ? `let ${s};\n{ ${s} = { x: ${e()}, y: ${e()} }; }`
            : `const ${s} = { x: ${e()}, y: ${e()} };`,
        ];
        if (r.chance(0.5)) lines.push(`${s}.x = ${s}.y + ${e(1)};`);
        if (r.chance(0.1))
          lines.push(`log.push(typeof ${s}.toString, ${s}.constructor === Object);`);
        if (r.chance(0.3)) lines.push(`if (${e(1)}) { ${s}.y += ${e(1)}; }`);
        if (r.chance(0.2)) lines.push(`${s}.z = ${e(1)};`);
        if (r.chance(0.2)) {
          lines.push(`const f${s} = () => ${s}.x; ${s}.x = ${e(1)}; log.push(f${s}());`);
        }
        if (r.chance(0.2)) lines.push(`${r.pick(this.voidHelpers)}(${s}, ${e(1)});`);
        if (r.chance(0.15)) lines.push(`log.push(use(${s}));`);
        lines.push(`log.push(${s}.x, ${s}.y);`);
        return lines.join("\n");
      },
      // A local tuple.
      () => {
        const t = this.name("t");
        const lines = [`const ${t} = [${e()}, ${e()}, ${e(1)}];`];
        if (r.chance(0.5)) lines.push(`${t}[0] = ${t}[1] + ${e(1)};`);
        lines.push(`log.push(${t}[0], ${t}[2]${r.chance(0.3) ? `, ${t}.length` : ""});`);
        return lines.join("\n");
      },
      // A loop bounded by an array's length.
      () => {
        const a = this.name("a");
        const i = this.name("i");
        const inner = [...atoms, i, `${a}[${i}]`];
        const body = [`log.push(${a}[${i}]);`];
        if (r.chance(0.3))
          body.push(`if (${a}.length < 6 && ${this.expr(1, inner)}) { ${a}.push(${i}); }`);
        if (r.chance(0.15)) body.push(`if (${this.expr(1, inner)}) { ${a}.pop(); }`);
        if (r.chance(0.2)) body.push(`log.push(grow(${a}));`);
        if (r.chance(0.2)) body.push(`if (${this.expr(1, inner)}) { break; }`);
        if (r.chance(0.3)) body.push(`n += ${this.expr(2, inner)};`);
        if (r.chance(0.3) && depth > 0) body.push(this.statement(inner, depth - 1));
        const step = r.chance(0.1) ? `${i}++, ${a}.length > 4 && ${a}.pop()` : `${i}++`;
        return (
          `const ${a} = [${e(1)}, ${e(1)}, ${e(1)}];\n` +
          `for (let ${i} = 0; ${i} < ${a}.length; ${step}) {\n${body.join("\n")}\n}`
        );
      },
      // A loop with a fixed trip count.
      () => {
        const i = this.name("i");
        const start = r.int(3) - 1;
        const count = r.int(5);
        const inner = [...atoms, i];
        const body = [`log.push(${i}, ${this.expr(2, inner)});`];
        if (r.chance(0.25)) body.push(`if (${this.expr(1, inner)}) { continue; }`);
        if (r.chance(0.2)) body.push(`if (${this.expr(1, inner)}) { break; }`);
        if (r.chance(0.3)) body.push(`kept.push(() => ${i} + n);`);
        if (r.chance(0.5) && depth > 0) body.push(this.statement(inner, depth - 1));
        const test = r.chance(0.3) ? `${i} <= ${start + count - 1}` : `${i} < ${start + count}`;
        return `for (let ${i} = ${start}; ${test}; ${i}++) {\n${body.join("\n")}\n}`;
      },
      // A fresh object per iteration, handed to a callee.
      () => {
        const i = this.name("i");
        const v = this.name("v");
        const lim = this.name("lim");
        const inner = [...atoms, i];
        const callee = r.pick(["use", "use", "use", "keep", "mark", "later"]);
        const body = [`const ${v} = { x: ${i}, y: ${this.expr(1, inner)} };`];
        if (r.chance(0.3)) body.push(`${v}.x = ${this.expr(1, inner)};`);
        body.push(`n += ${callee}(${v});`);
        if (r.chance(0.3)) body.push(`log.push(${v}.x, ${v}.y, ${v}.seen);`);
        if (r.chance(0.15)) body.push(`kept.push(() => ${v}.y);`);
        if (r.chance(0.3)) {
          const w = this.name("w");
          body.push(`const ${w} = { x: n, y: ${i} }; log.push(use(${w}));`);
        }
        return (
          `const ${lim} = tick(${r.int(4)});\n` +
          `for (let ${i} = 0; ${i} < ${lim}; ${i}++) {\n${body.join("\n")}\n}`
        );
      },
      // An array of records, filled and then read.
      () => {
        const b = this.name("b");
        const i = this.name("i");
        const c = this.name("c");
        const push = (inner: readonly string[]): string =>
          r.chance(0.5)
            ? `${b}.push({ a: ${this.expr(1, inner)}, b: ${this.expr(1, inner)} });`
            : `${b}.push(${r.pick(this.makers)}(${this.expr(1, inner)}, ${this.expr(1, inner)}));`;
        const fill = r.chance(0.5)
          ? `{ ${push(atoms)} ${r.chance(0.5) ? push(atoms) : ""} }`
          : `for (let ${i} = 0; ${i} < 3; ${i}++) { ${push([...atoms, i])} }`;
        const read = r.pick([
          `for (let ${i} = 0; ${i} < ${b}.length; ${i}++) { const ${c} = ${b}[${i}]; log.push(${c}.a, ${c}.b); }`,
          `{ const ${c} = ${b}[0]; log.push(${c}.a + ${c}.b); }`,
          `for (let ${i} = 0; ${i} < ${b}.length; ${i}++) { const ${c} = ${b}[${i}]; kept.push(() => ${c}.a); }`,
          `log.push(${b}.length);`,
        ]);
        return `const ${b} = [];\n${fill}\n${read}${r.chance(0.2) ? `\n{ ${b}.length = 0; }` : ""}`;
      },
      // Calls to small helpers.
      () => {
        const h = r.pick(this.expressionHelpers);
        const call = `${h}(${e()}, ${e()})`;
        const x = this.name("r");
        return r.pick([
          `const ${x} = ${call}; log.push(${x});`,
          `if (${call}) { log.push(1); } else { log.push(2); }`,
          `log.push(${call});`,
          `function ${x}() { return ${call}; }\nlog.push(${x}());`,
          `${call};`,
          `const ${x} = pair({ k: ${e(1)} }); log.push(${x}[0] === ${x}[1], ${x}[0].k);`,
          `const ${x} = hold(n); n = ${e(1)}; log.push(${x}());`,
          `const ${x} = hold(${e(1)}); log.push(${x}(), ${x}());`,
          `{ const t = { x: ${e(1)}, y: ${e(1)} }; ${r.pick(this.voidHelpers)}(t, t.x); log.push(t.x, t.y); }`,
          `{ const t = { x: 1, y: 2 }; ${r.pick(this.voidHelpers)}(t, ${e(1)}); log.push(t.x, t.y); }`,
        ]);
      },
      // Code with no effect, and constants.
      () => {
        const d = this.name("d");
        return r.pick([
          `const ${d} = ${e(2, true)};`,
          `const ${d} = ${e(2, true)}; log.push(${d});`,
          `if (1 > 2) { log.push(99); }`,
          `log.push(${this.expr(3, LITERALS, true)});`,
          `log.push("s" + ${e(1, true)}, ${e(1, true)} + "s");`,
        ]);
      },
      () => `${r.pick(["n", "m"])} = ${e()};`,
      () =>
        depth > 0
          ? `if (${e(1)}) {\n${this.statement(atoms, depth - 1)}\n} else {\n${this.statement(atoms, depth - 1)}\n}`
          : `log.push(${e()});`,
      () =>
        depth > 0
          ? `try {\n${this.statement(atoms, depth - 1)}\n} catch (e) { log.push("inner"); } finally { log.push(n); }`
          : `log.push(${e()});`,
    ];
    return r.pick(kinds)();
  }

  program(): string {
    this.makeHelpers();
    const statements: string[] = [];
    for (let i = this.random.int(5) + 3; i > 0; i--) {
      statements.push(this.statement(["n", "m", "g"], 2));
    }
    const body = this.throws
      ? `try {\n${statements.join("\n")}\n} catch (e) { log.push("caught " + e.name); }`
      : statements.join("\n");
    return (
      PRELUDE +
      this.helpers.join("\n") +
      `\nfunction probe() {\nlet n = 0;\nlet m = 1;\n${body}\n` +
      `return [log, kept.map((k) => (typeof k === "function" ? k() : k)), g, n, m];\n}\n`
    );
  }
}

/** The program for `seed`. The same seed always gives the same text. */
export function generateProgram(seed: number): string {
  const random = new Random(seed);
  return new Builder(random, random.chance(0.4)).program();
}
