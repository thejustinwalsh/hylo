// Can every use of a class in a closed bundle be proven, so that it can be typed?
//   node closed.mjs <bundle.js> <node_modules with typescript> Vector3 Matrix4 ...
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [file, modules, ...wanted] = process.argv.slice(2);
const ts = createRequire(join(resolve(modules), "x.js"))("typescript");
const program = ts.createProgram([file], {
  allowJs: true,
  checkJs: true,
  noEmit: true,
  strictNullChecks: true,
  target: ts.ScriptTarget.ESNext,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts"],
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(file);
const { TypeFlags: T, SyntaxKind: K } = ts;
const typeOf = (node) => {
  try {
    return checker.getTypeAtLocation(node);
  } catch {
    return undefined;
  }
};
const parts = (type) => (type?.isUnion() ? type.types : type ? [type] : []);
const named = (type) => parts(type).map((part) => part.symbol?.name);
const vague = (type) => !type || parts(type).some((part) => part.flags & (T.Any | T.Unknown));

const facts = new Map(
  wanted.map((name) => [
    name,
    { subclasses: 0, proven: 0, unproven: 0, escapes: 0, blockers: new Map(), fields: new Set() },
  ]),
);
const classes = new Map();
const text = (node) => node.getText(source).replace(/\s+/g, " ").slice(0, 70);
const line = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
const block = (name, reason, node) => {
  const { blockers } = facts.get(name);
  if (!blockers.has(reason)) blockers.set(reason, []);
  blockers.get(reason).push(`${line(node)}: ${text(node)}`);
};
(function visit(node) {
  if (ts.isClassLike(node)) {
    const name =
      node.name?.text ?? (ts.isVariableDeclaration(node.parent) ? node.parent.name.text : "");
    classes.set(name, node.heritageClauses?.[0]?.types[0]?.expression.getText(source));
    if (facts.has(name))
      for (const member of checker
        .getDeclaredTypeOfSymbol(checker.getSymbolAtLocation(node.name))
        .getProperties())
        facts.get(name).fields.add(member.name);
  }
  ts.forEachChild(node, visit);
})(source);
const chain = (name) => {
  const list = [];
  for (let at = name; at && list.length < 20; at = classes.get(at)) list.push(at);
  return list;
};
for (const name of classes.keys())
  for (const parent of chain(name).slice(1)) if (facts.has(parent)) facts.get(parent).subclasses++;
const target = (type) => {
  for (const name of named(type))
    for (const parent of chain(name)) if (facts.has(parent)) return parent;
};

(function visit(node) {
  if (ts.isPropertyAccessExpression(node)) {
    const receiver = typeOf(node.expression),
      name = target(receiver);
    if (name && !vague(receiver)) facts.get(name).proven++;
    else if (vague(receiver))
      for (const fact of facts.values()) if (fact.fields.has(node.name.text)) fact.unproven++;
  }
  if (ts.isElementAccessExpression(node)) {
    const name = target(typeOf(node.expression));
    if (name) block(name, "computed key", node);
  }
  // A value of the class goes where the type is any.
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    let signature;
    try {
      signature = checker.getResolvedSignature(node);
    } catch {}
    (node.arguments ?? []).forEach((argument, i) => {
      const name = target(typeOf(argument));
      const parameter = signature?.parameters[Math.min(i, signature.parameters.length - 1)];
      if (name && (!parameter || vague(checker.getTypeOfSymbolAtLocation(parameter, node))))
        facts.get(name).escapes++;
    });
    if (
      /^Object\.(assign|definePropert|setPrototypeOf|freeze|keys|entries)/.test(
        node.expression.getText(source),
      ) &&
      node.arguments?.[0]
    ) {
      const name = target(typeOf(node.arguments[0]));
      if (name) block(name, node.expression.getText(source), node);
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken) {
    const left = node.left.getText(source);
    const match = /^(\w+)\.prototype\b/.exec(left);
    if (match && facts.has(match[1])) block(match[1], "prototype changed", node);
    if (ts.isPropertyAccessExpression(node.left)) {
      const name = target(typeOf(node.left.expression));
      if (
        name &&
        !facts.get(name).fields.has(node.left.name.text) &&
        !chain(named(typeOf(node.left.expression))[0]).slice(0, -1).length
      )
        block(name, "property added later", node);
      const symbol = checker.getSymbolAtLocation(node.left);
      if (name && symbol && symbol.flags & ts.SymbolFlags.Method)
        block(name, "method replaced on an instance", node);
    }
  }
  if (ts.isForInStatement(node)) {
    const name = target(typeOf(node.expression));
    if (name) block(name, "for in", node);
  }
  ts.forEachChild(node, visit);
})(source);
for (const [name, { subclasses, proven, unproven, escapes, blockers }] of facts) {
  console.log(
    `${name}: ${subclasses} subclasses; ${proven} proven uses; ${unproven} uses of its property names on an unknown object; ${escapes} times passed to an untyped parameter`,
  );
  for (const [reason, places] of blockers)
    console.log(`  ${reason}, ${places.length} times, such as ${places[0]}`);
}
