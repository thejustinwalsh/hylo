import ts from "typescript";

/**
 * A classic script as a CommonJS module, which Bun compiles without strict mode, as
 * a browser runs it. Its own top-level names stay inside, so handlers that it
 * declares as functions go on the global object.
 */
export function classicScript(code: string): string {
  const source = ts.createSourceFile("script.js", code, ts.ScriptTarget.ESNext, true);
  const handlers = new Set<string>();
  const note = (name: ts.Node | undefined) => {
    if (name && ts.isIdentifier(name) && /^on(?:message|messageerror|error)$/.test(name.text))
      handlers.add(name.text);
  };
  const edits: number[] = [];
  // `this` at the top is the global object.
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.ThisKeyword) edits.push(node.getStart(source));
    if (ts.isClassLike(node) || (ts.isFunctionLike(node) && !ts.isArrowFunction(node))) return;
    ts.forEachChild(node, visit);
  };
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement)) note(statement.name);
    if (ts.isVariableStatement(statement))
      for (const { name } of statement.declarationList.declarations) note(name);
    visit(statement);
  }
  let text = code;
  for (const start of edits.reverse()) text = `${text.slice(0, start)}self${text.slice(start + 4)}`;
  // A library asks for these to find out whether it is on Node.
  const lines = ["module = exports = require = undefined;", text];
  for (const name of handlers) lines.push(`globalThis.${name} = ${name};`);
  return lines.join("\n");
}
