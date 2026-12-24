// Writes matrix multiplication with three kinds of storage, untyped and typed.
//   node kinds.mjs <output folder>
import { writeFileSync } from "node:fs";
const out = process.argv[2];
const each = (work) => Array.from({ length: 16 }, (_, i) => work(i));
const sum = (left, right, i) =>
  [0, 1, 2, 3].map((k) => `${left(k * 4 + (i % 4))} * ${right((i >> 2) * 4 + k)}`).join(" + ");
const kinds = {
  array: {
    field: "e: number[];",
    make: `this.e = [${each((i) => i / 7)}];`,
    load: (m) => `const ${m}e = ${m}.e;`,
    at: (m) => (i) => `${m}e[${i}]`,
    set: (i, v) => `te[${i}] = ${v};`,
    first: "const te = this.e;",
  },
  float64: {
    field: null,
    make: `this.e = new Float64Array([${each((i) => i / 7)}]);`,
    load: (m) => `const ${m}e = ${m}.e;`,
    at: (m) => (i) => `${m}e[${i}]`,
    set: (i, v) => `te[${i}] = ${v};`,
    first: "const te = this.e;",
  },
  fields: {
    field: each((i) => `n${i}: number;`).join(" "),
    make: each((i) => `this.n${i} = ${i / 7};`).join(" "),
    load: () => "",
    at: (m) => (i) => `${m}.n${i}`,
    set: (i, v) => `this.n${i} = ${v};`,
    first: "",
  },
};
for (const typed of [false, true]) {
  let code = "const { print, performance } = globalThis;\n";
  for (const [name, kind] of Object.entries(kinds)) {
    if (typed && !kind.field) continue; // Typed mode has no Float64Array.
    const t = (type) => (typed ? ": " + type : "");
    code += `class ${name} {
  ${typed ? kind.field : ""}
  constructor() { ${kind.make} }
  multiply(a${t(name)}, b${t(name)})${t(name)} {
    ${kind.first} ${kind.load("a")} ${kind.load("b")}
    ${each((i) => `const v${i}${t("number")} = ${sum(kind.at("a"), kind.at("b"), i)};`).join("\n    ")}
    ${each((i) => kind.set(i, `v${i}`)).join(" ")}
    return this;
  }
}
(function ()${t("void")} {
  const a${t(name)} = new ${name}(), b${t(name)} = new ${name}(), c${t(name)} = new ${name}();
  let best${t("number")} = 1e9;
  for (let run${t("number")} = 0; run < 7; run++) {
    const start${t("number")} = ${typed ? "(performance.now(): number)" : "performance.now()"};
    for (let i${t("number")} = 0; i < 200000; i++) c.multiply(a, b);
    const time${t("number")} = ${typed ? "(performance.now(): number)" : "performance.now()"} - start;
    if (time < best) best = time;
  }
  print("${typed ? "typed" : "untyped"} ${name}: " + String(Math.round(best * 50) / 10) + " ns");
})();
`;
  }
  writeFileSync(`${out}/kinds_${typed ? "typed.flow" : "plain.js"}`, code);
}
