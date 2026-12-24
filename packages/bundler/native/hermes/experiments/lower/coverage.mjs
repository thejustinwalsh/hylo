// How much of a closed bundle has a precise type, and whether the types are true.
//   node coverage.mjs <bundle.js> <node_modules with typescript> [instrumented.js]
// The checker reads the bundle with its JSDoc. The third argument writes a copy
// that counts each read and call at run time, and compares the values with the
// types. Run it with a program that sets globalThis.print, then read the report.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [file, modules, output] = process.argv.slice(2);
const ts = createRequire(join(resolve(modules), "x.js"))("typescript");
// @types/three, for the classes that the bundle and the package both have.
const hints = join(resolve(modules), "three-types.ts");
writeFileSync(hints, 'export * from "three/webgpu";\n');
const program = ts.createProgram([file, hints], {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  skipLibCheck: true,
  allowJs: true,
  checkJs: true,
  noEmit: true,
  strictNullChecks: true,
  noImplicitAny: false,
  target: ts.ScriptTarget.ESNext,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(file);
const { TypeFlags: T, SyntaxKind: K } = ts;

const published = new Map(
  checker
    .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(hints)))
    .map((symbol) =>
      symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol,
    )
    .filter((symbol) => symbol.flags & ts.SymbolFlags.Class)
    .map((symbol) => [symbol.name, checker.getDeclaredTypeOfSymbol(symbol)]),
);
let known = 0,
  better = 0;

/** What a compiler can do with the type: [group, runtime test or null, nullable]. */
function judge(type) {
  const parts = type.isUnion() ? type.types : [type];
  const nullable = parts.some((part) => part.flags & (T.Null | T.Undefined | T.Void));
  const rest = parts.filter((part) => !(part.flags & (T.Null | T.Undefined | T.Void)));
  if (!rest.length) return ["only null or undefined", "null", true];
  if (rest.some((part) => part.flags & (T.Any | T.Unknown))) return ["any", null, nullable];
  const names = new Set(rest.map(one));
  if (names.size > 1) return ["union", null, nullable];
  const [name] = names;
  if (name === "object") return ["object without a class", null, nullable];
  return [name.startsWith("class ") ? "class" : name, name, nullable];
}
function one(type) {
  if (type.flags & T.NumberLike) return "number";
  if (type.flags & T.StringLike) return "string";
  if (type.flags & T.BooleanLike) return "boolean";
  if (checker.isArrayType(type) || checker.isTupleType(type)) return "class Array";
  const declaration = type.symbol?.valueDeclaration;
  if (
    type.isClass?.() ||
    (declaration && ts.isClassLike(declaration) && !type.getConstructSignatures().length)
  )
    return "class " + type.symbol.name;
  if (type.getCallSignatures().length || type.getConstructSignatures().length) return "function";
  const name = type.symbol?.name;
  if (
    /^(Map|Set|WeakMap|WeakSet|Date|Promise|ArrayBuffer|DataView|(Big)?(Ui|I)nt\d+(Clamped)?Array|Float\d+Array)$/.test(
      name,
    )
  )
    return "class " + name;
  return "object";
}
const typeOf = (node) => {
  try {
    return checker.getTypeAtLocation(node);
  } catch {
    return null; // The checker itself can fail on code this large.
  }
};

const groups = [];
const reasons = [];
const functions = [];
const inserts = [];
const intern = (list, value) => (list.indexOf(value) + 1 || list.push(value)) - 1;
const reads = []; // [group, test, nullable, reason, function]

function why(node) {
  const receiver = typeOf(node.expression);
  if (!receiver) return "checker failed";
  if (ts.isElementAccessExpression(node)) {
    const key = typeOf(node.argumentExpression);
    if (key && !(key.flags & T.NumberLike)) return "computed key";
  }
  if (receiver.flags & T.Any) return "the object is any already";
  const symbol = checker.getSymbolAtLocation(
    ts.isPropertyAccessExpression(node) ? node.name : node,
  );
  if (!symbol) return "property not declared on the type";
  const declared = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (declared && ts.isBinaryExpression(declared.parent))
    return "set outside the constructor, or to an untyped value";
  return "declared any, or initialized from any";
}
function owner(node) {
  for (let at = node.parent; at; at = at.parent) if (at.lowered !== undefined) return at.lowered;
  return -1;
}
const isTarget = (node) => {
  const { parent } = node;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= K.FirstAssignment &&
    parent.operatorToken.kind <= K.LastAssignment
  )
    return true;
  if (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === K.PlusPlusToken || parent.operator === K.MinusMinusToken)
  )
    return true;
  if (
    ts.isDeleteExpression(parent) ||
    ts.isNewExpression(parent) ||
    ts.isTaggedTemplateExpression(parent)
  )
    return true;
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node)
    return true;
  if (
    ts.isArrayLiteralExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isSpreadElement(parent)
  ) {
    for (
      let at = parent;
      (at && ts.isExpression(at)) || (at && ts.isPropertyAssignment(at));
      at = at.parent
    )
      if (
        ts.isBinaryExpression(at.parent) &&
        at.parent.left === at &&
        at.parent.operatorToken.kind === K.EqualsToken
      )
        return true;
  }
  return false;
};
const nameOf = (node) => {
  const own =
    node.name && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name))
      ? node.name.text
      : "";
  if (ts.isConstructorDeclaration(node)) return node.parent.name?.text ?? "";
  if (own) return own;
  if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name))
    return node.parent.name.text;
  return "";
};

(function visit(node) {
  if (ts.isFunctionLike(node) && node.body) {
    node.lowered = functions.length;
    const types = node.parameters.map((parameter) =>
      judge(typeOf(parameter) ?? { flags: T.Any, isUnion: () => false }),
    );
    const of = ts.isClassLike(node.parent) ? (node.parent.name?.text ?? "") + "." : "";
    functions.push({
      name: nameOf(node),
      label: of + nameOf(node),
      parameters: types.map(([group, , nullable]) => [group, nullable]),
      reads: 0,
      precise: 0,
      nullable: 0,
    });
    if (ts.isBlock(node.body) && !node.asteriskToken) {
      // After "super()" nothing changes: this only counts the call.
      const at = node.body.statements[0]?.getStart(source) ?? node.body.getStart(source) + 1;
      const names = node.parameters.map(({ name, dotDotDotToken, initializer }) =>
        ts.isIdentifier(name) && !dotDotDotToken && !initializer ? name.text : "undefined",
      );
      const tests = types.map(([, test, nullable], i) =>
        names[i] === "undefined" ? 0 : test ? (nullable ? "?" : "") + test : 0,
      );
      functions.at(-1).tests = tests;
      inserts.push([at, 0, 0, `__call(${node.lowered}, [${names}]);`]);
    }
  }
  if (ts.isClassLike(node)) node.members.forEach((member) => (member.inClass = true));
  if (
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    !isTarget(node)
  ) {
    const type = typeOf(node);
    let [group, test, nullable] = type ? judge(type) : ["any", null, false];
    const callee = ts.isCallExpression(node.parent) && node.parent.expression === node;
    const at = owner(node);
    const reason = test ? "" : group === "any" ? why(node) : group;
    const receiver = typeOf(node.expression)?.symbol?.name;
    if (!test && ts.isPropertyAccessExpression(node) && published.has(receiver)) {
      known++;
      const field = published.get(receiver).getProperty(node.name.text);
      if (field && judge(checker.getTypeOfSymbol(field))[1]) better++;
    }
    const id = reads.push([intern(groups, group), test, nullable, intern(reasons, reason), at]) - 1;
    if (at >= 0) {
      functions[at].reads++;
      if (test) functions[at].precise++;
      if (test && nullable) functions[at].nullable++;
    }
    const chained =
      (ts.isPropertyAccessExpression(node.parent) ||
        ts.isElementAccessExpression(node.parent) ||
        ts.isCallExpression(node.parent)) &&
      node.parent.expression === node &&
      node.flags & ts.NodeFlags.OptionalChain;
    if (
      !callee &&
      !chained &&
      node.expression.kind !== K.SuperKeyword &&
      node.name?.text !== "raw"
    ) {
      const start = node.getStart(source),
        end = node.getEnd();
      inserts.push([start, 1, -end, `__read(${id}, `], [end, -1, -start, ")"]);
    }
  }
  ts.forEachChild(node, visit);
})(source);

const percent = (part, whole) => `${((100 * part) / whole).toFixed(1)}%`;
const table = (map, total) =>
  [...map]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => `  ${percent(count, total).padStart(6)} ${name}`)
    .join("\n");
const tally = (pairs) =>
  pairs.reduce((map, [name, count]) => map.set(name, (map.get(name) ?? 0) + count), new Map());
const clean = ({ reads, precise, parameters }) =>
  precise === reads &&
  parameters.every(([group]) => !["any", "union", "object without a class"].includes(group));
console.log(
  `${reads.length} property reads, ${functions.length} functions, ${functions.filter(clean).length} (${percent(functions.filter(clean).length, functions.length)}) with precise reads and parameters`,
);
console.log(
  "Reads by type:\n" +
    table(
      tally(reads.map(([group, , nullable]) => [groups[group] + (nullable ? " or null" : ""), 1])),
      reads.length,
    ),
);
const vague = reads.filter(([, test]) => !test);
console.log(
  "Reasons for a vague type:\n" +
    table(tally(vague.map(([, , , reason]) => [reasons[reason], 1])), vague.length),
);
console.log(
  `${known} of ${vague.length} vague reads are on a class that @types/three describes. It has a precise type for ${better} of them.`,
);
const classes = new Map();
(function visit(node) {
  if (ts.isClassLike(node) && node.name) {
    const type = checker.getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(node.name));
    const fields = type
      .getProperties()
      .filter(
        (field) =>
          !(field.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Prototype)) &&
          field.valueDeclaration,
      );
    const kinds = fields.map((field) => judge(checker.getTypeOfSymbolAtLocation(field, node)));
    classes.set(
      node.name.text,
      kinds.every(([, test]) => test && test !== "null")
        ? "all fields precise"
        : "some field vague",
    );
  }
  ts.forEachChild(node, visit);
})(source);
console.log(
  `${classes.size} classes:\n` +
    table(tally([...classes.values()].map((value) => [value, 1])), classes.size),
);

if (output) {
  const text = readFileSync(file, "utf8");
  inserts.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  let result = "",
    last = 0;
  for (const [at, , , insert] of inserts) {
    result += text.slice(last, at) + insert;
    last = at;
  }
  const data = {
    groups,
    reasons,
    reads,
    functions: functions.map((entry) => ({ ...entry, clean: clean(entry) })),
  };
  writeFileSync(
    output,
    `const __data = ${JSON.stringify(data)};\n` +
      readFileSync(new URL("./coverage-runtime.js", import.meta.url), "utf8") +
      result +
      text.slice(last),
  );
}
