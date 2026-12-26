// A loop that copies one typed array into another, as Emscripten's glue has for the bytes that go
// into WebAssembly, takes Hermes about 27 ns for each item. The engine's own copy takes 1,700
// times less. The loop stays, and starts after what hyloCopy could copy at once:
//   for (var g = 0; g < b.length; g++) c[d + g] = b[g];
//   for (var g = hyloCopy(c, d, b); g < b.length; g++) c[d + g] = b[g];
// hyloCopy is in packages/host/runtime/hermes/copy.ts. It copies all or nothing.
import type { Edit } from "./source-maps.ts";
import ts from "typescript";

const loop =
  /\bfor\s*\(\s*(?:(?:var|let)\s+)?([\w$]+)\s*=\s*0\s*;\s*\1\s*<\s*[\w$]+(?:\.[\w$]+)?\.length\s*;/g;

/** `name`, or `object.name`. Reading it twice does what reading it once does. */
const isPlace = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) ||
  (ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.name) &&
    ts.isIdentifier(node.expression));

function copyIn(node: ts.Node, source: ts.SourceFile): Edit | undefined {
  if (!ts.isForStatement(node) || !node.initializer || !node.condition || !node.incrementor) return;
  const text = (part: ts.Node) => part.getText(source);
  // The index starts at 0.
  let zero: ts.Expression | undefined;
  let index: ts.Node;
  if (ts.isVariableDeclarationList(node.initializer)) {
    const [first, ...others] = node.initializer.declarations;
    if (!first || others.length) return;
    [index, zero] = [first.name, first.initializer];
  } else {
    const first = node.initializer;
    if (!ts.isBinaryExpression(first) || first.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
      return;
    [index, zero] = [first.left, first.right];
  }
  if (!ts.isIdentifier(index) || !zero || text(zero) !== "0") return;
  const name = index.text;
  const isIndex = (part: ts.Node) => ts.isIdentifier(part) && part.text === name;
  // It goes up by 1.
  const up = node.incrementor;
  if (
    !(ts.isPrefixUnaryExpression(up) || ts.isPostfixUnaryExpression(up)) ||
    up.operator !== ts.SyntaxKind.PlusPlusToken ||
    !isIndex(up.operand)
  )
    return;
  // It ends at the length of what is read.
  const test = node.condition;
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !isIndex(test.left) ||
    !ts.isPropertyAccessExpression(test.right) ||
    test.right.name.text !== "length"
  )
    return;
  const from = test.right.expression;
  // Nothing else happens in it.
  let body = node.statement;
  if (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
  if (!ts.isExpressionStatement(body)) return;
  const set = body.expression;
  if (
    !ts.isBinaryExpression(set) ||
    set.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isElementAccessExpression(set.left) ||
    !ts.isElementAccessExpression(set.right) ||
    set.left.questionDotToken ||
    set.right.questionDotToken ||
    !isIndex(set.right.argumentExpression) ||
    text(set.right.expression) !== text(from)
  )
    return;
  const into = set.left.expression;
  const at = set.left.argumentExpression;
  let start = "0";
  if (!isIndex(at)) {
    if (!ts.isBinaryExpression(at) || at.operatorToken.kind !== ts.SyntaxKind.PlusToken) return;
    const offset = isIndex(at.right) ? at.left : isIndex(at.left) ? at.right : undefined;
    if (!offset || !ts.isIdentifier(offset) || offset.text === name) return;
    start = offset.text;
  }
  if (!isPlace(into) || !isPlace(from) || isIndex(into) || isIndex(from)) return;
  return {
    start: zero.getStart(source),
    end: zero.end,
    text: `hyloCopy(${text(into)},${start},${text(from)})`,
  };
}

/** The edits that give a script's copy loops the engine's copy, in their order. */
export function copyEdits(code: string): Edit[] {
  loop.lastIndex = 0;
  if (!loop.test(code)) return [];
  const source = ts.createSourceFile("a.js", code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const edits: Edit[] = [];
  // The parser knows a loop in a text or a comment from one in the code.
  const visit = (node: ts.Node): void => {
    const edit = copyIn(node, source);
    if (edit) edits.push(edit);
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return edits;
}
