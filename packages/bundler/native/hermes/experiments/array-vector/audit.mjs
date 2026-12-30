// Read-only: pass source directories to count exact loop shapes and candidate
// statement syntax. Candidate syntax alone says nothing about runtime type.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { kernelKind, ts } from "./shapes.mjs";

const floatKinds = new Set(["Float32Array", "Float64Array"]);
function* sources(path) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const item = join(path, entry.name);
    if (entry.isDirectory()) yield* sources(item);
    else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
      yield item;
  }
}
function loopAssignment(node) {
  if (!ts.isForStatement(node)) return undefined;
  let statement = node.statement;
  if (ts.isBlock(statement) && statement.statements.length === 1)
    statement = statement.statements[0];
  if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression))
    return undefined;
  const assignment = statement.expression;
  if (
    assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isElementAccessExpression(assignment.left)
  )
    return undefined;
  return assignment;
}

for (const root of process.argv.slice(2)) {
  const exact = [];
  const indexedAssignments = [];
  let files = 0,
    functions = 0,
    loops = 0,
    hasTypedArrays = 0;
  const isFile = statSync(root).isFile();
  const base = isFile ? dirname(root) : root;
  for (const path of isFile ? [root] : sources(root)) {
    files++;
    const file = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    let typedArrayInFile = false;
    ts.forEachChild(file, function visit(node) {
      const location = () => {
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
        return relative(base, path) + ":" + line;
      };
      if (ts.isIdentifier(node) && floatKinds.has(node.text)) typedArrayInFile = true;
      if (ts.isFunctionLike(node) && node.body) {
        functions++;
        const kind = kernelKind(node, file);
        if (kind) exact.push({ kind, location: location() });
      }
      if (ts.isForStatement(node)) {
        loops++;
        const assignment = loopAssignment(node);
        if (assignment)
          indexedAssignments.push({ location: location(), expression: assignment.getText(file) });
      }
      ts.forEachChild(node, visit);
    });
    if (typedArrayInFile) hasTypedArrays++;
  }
  console.log(
    JSON.stringify(
      { root, files, functions, loops, hasTypedArrays, exact, indexedAssignments },
      null,
      2,
    ),
  );
}
