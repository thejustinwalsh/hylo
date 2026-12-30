// AST-shape prototype. Every admitted Node kind, binding and operator is fixed by
// the templates below. Formatting and local parameter names are immaterial.
import { readFileSync } from "node:fs";
import { kernelKind, ts } from "./shapes.mjs";

const source = readFileSync(process.argv[2], "utf8");
const file = ts.createSourceFile("input.js", source, ts.ScriptTarget.Latest, true);
const sink = readFileSync(process.argv[3], "utf8");
if (file.parseDiagnostics.length || file.statements.length !== 2)
  throw new Error("Expected exactly two standalone kernel declarations");
const accepted = new Map();
for (const statement of file.statements) {
  if (
    !ts.isFunctionDeclaration(statement) ||
    !statement.name ||
    statement.modifiers?.length ||
    statement.typeParameters?.length
  )
    throw new Error("Expected a plain function declaration");
  const found = kernelKind(statement, file);
  if (!found || accepted.has(found)) throw new Error("Unsupported kernel AST");
  accepted.set(found, statement.name.text);
}

const mask = accepted.get("mask");
process.stdout.write(`'use strict';
${source}
// Scratch-only captured entrypoints. Production code would use an internal IR op.
const maskEntries = [nativeMaskScalar, nativeMaskVector];
const affineEntries = [nativeAffineScalar, nativeAffineVector];
function loweredMask(out, input, count, cutoff, high, low, variant) {
  if (!maskEntries[variant](out, input, count, cutoff, high, low))
    ${mask}(out, input, count, cutoff, high, low);
}
function loweredAffine(out, input, add, count, scale, variant) {
  const completed = affineEntries[variant](out, input, add, count, scale);
  for (let i = completed; i < count; i++) out[i] = input[i] * scale + add[i];
}
${sink}`);
