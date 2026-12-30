import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const ts = require(process.env.HYLO_VECTOR_TYPESCRIPT || "typescript");

const templates = {
  mask: "function kernel(out, input, count, cutoff, high, low) { for (let i = 0; i < count; i++) out[i] = input[i] > cutoff ? high : low; }",
  affine:
    "function kernel(out, input, add, count, scale) { for (let i = 0; i < count; i++) out[i] = input[i] * scale + add[i]; }",
};

function shape(fn, file) {
  if (
    !fn.body ||
    !ts.isBlock(fn.body) ||
    fn.asteriskToken ||
    fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return "";
  const params = fn.parameters;
  if (params.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)) return "";
  if (fn.body.statements.length !== 1 || !ts.isForStatement(fn.body.statements[0])) return "";
  const decls = fn.body.statements[0].initializer;
  if (
    !decls ||
    !ts.isVariableDeclarationList(decls) ||
    decls.declarations.length !== 1 ||
    !ts.isIdentifier(decls.declarations[0].name)
  )
    return "";
  const names = [...params.map((p) => p.name.text), decls.declarations[0].name.text];
  if (new Set(names).size !== names.length) return "";
  const emit = (node) => {
    if (ts.isIdentifier(node)) return ["name", names.indexOf(node.text)];
    if (ts.isNumericLiteral(node)) return ["number", node.text];
    // A single-statement loop with braces is equivalent to one without them.
    if (ts.isBlock(node) && ts.isForStatement(node.parent) && node.statements.length === 1)
      return emit(node.statements[0]);
    // Comments and trivia must not become part of the structural signature.
    return [
      node.kind,
      ...node
        .getChildren(file)
        .filter((n) => n.kind !== ts.SyntaxKind.JSDocComment)
        .map(emit),
    ];
  };
  return JSON.stringify(emit(fn.body));
}

const expected = Object.fromEntries(
  Object.entries(templates).map(([kind, text]) => {
    const file = ts.createSourceFile("template.js", text, ts.ScriptTarget.Latest, true);
    return [kind, shape(file.statements[0], file)];
  }),
);

export function kernelKind(fn, file) {
  const actual = shape(fn, file);
  return Object.keys(expected).find((kind) => expected[kind] === actual);
}
