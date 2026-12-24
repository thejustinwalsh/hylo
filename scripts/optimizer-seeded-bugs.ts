/**
 * Show that the differential fuzz notices a broken safety rule.
 *
 *   bun run test:seeded-bugs               every bug
 *   bun run test:seeded-bugs -- inline     bugs whose id contains "inline"
 *
 * Each entry below removes one rule from one pass. The script copies the
 * sources to a scratch tree, applies one edit, and runs the fuzz there for a
 * bounded number of seeds. A bug is "caught" when a seed fails. A bug that no
 * seed catches is a survivor and is listed at the end. The exit code is 1 if
 * an edit no longer applies, so this file cannot silently go stale.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface SeededBug {
  readonly id: string;
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  /** The rule the edit removes. */
  readonly removes: string;
}

const BUGS: readonly SeededBug[] = [
  {
    id: "purity-coercion",
    file: "packages/core/src/ast/purity.ts",
    find: "        facts.isPlainPrimitive(node.left) &&\n        facts.isPlainPrimitive(node.right)",
    replace: "        true",
    removes: "arithmetic is pure only on plain primitives",
  },
  {
    id: "purity-typed-property",
    file: "packages/core/src/ast/from-typescript.ts",
    find: "return origin !== undefined && isOwnDataRead(origin, checker);",
    replace: "return origin !== undefined;",
    removes: "a property read is pure only on a local literal's own field",
  },
  {
    id: "purity-tdz",
    file: "packages/core/src/ast/from-typescript.ts",
    find: "return ts.isIdentifier(origin) && (isGiven(origin) || isInitializedRead(origin, checker));",
    replace: "return ts.isIdentifier(origin);",
    removes: "a name is pure to read only once its declaration has run",
  },
  {
    id: "evidence-primitive-binding",
    file: "packages/core/src/analysis/evidence.ts",
    find: "  if (ts.isIdentifier(node)) return primitiveBinding(node, checker, assumed);",
    replace: "  if (ts.isIdentifier(node)) return true;",
    removes: "a variable is a plain primitive only if every store to it is",
  },
  {
    id: "inline-stable-written",
    file: "packages/core/src/passes/inline.ts",
    find: "return symbol !== undefined && !written.has(symbol) && isInitializedRead(value, checker);",
    replace: "return symbol !== undefined;",
    removes: "an argument may be copied only if its variable is never assigned and already set",
  },
  {
    id: "inline-argument-order",
    file: "packages/core/src/passes/inline.ts",
    find: "  return ok && ordered.every((marked, index) => !marked || seen[index] === 1);",
    replace: "  return true;",
    removes: "an argument written in place keeps its turn in the order of evaluation",
  },
  {
    id: "inline-const-prefix-plain",
    file: "packages/core/src/passes/inline.ts",
    find: "(a) => isProvablyPure(a, checker) && isPlainPrimitive(a, checker),",
    replace: "() => true,",
    removes: "a helper with locals is inlined only for plain primitive arguments",
  },
  {
    id: "inline-strict-mode",
    file: "packages/core/src/passes/inline.ts",
    find: "} else if (isStrictCode(node) !== isStrictCode(callTarget.declaration.body!)) {",
    replace: "} else if (false) {",
    removes: "a body moves only between code of the same strictness",
  },
  {
    id: "inline-void-body-temps",
    file: "packages/core/src/passes/inline.ts",
    find: "hoisted = node.arguments.map((a) => !isStableArgument(a, checker, written));",
    replace:
      "hoisted = node.arguments.map((a) => !isProvablyPure(a, checker) && !ts.isIdentifier(a));",
    removes: "a void helper's changing arguments are evaluated once, before its body",
  },
  {
    id: "inline-result-reference",
    file: "packages/core/src/passes/inline.ts",
    find: "} else if (resultIsUsedAsReference(node)) {",
    replace: "} else if (false) {",
    removes: "a call whose result is called, tagged or deleted is left alone",
  },
  {
    id: "dce-discard-implicit",
    file: "packages/core/src/passes/simplify.ts",
    find: "  return isProvablyPure(expression, checker);\n}",
    replace:
      "  return isProvablyPure(expression, checker) || ts.isPropertyAccessExpression(expression) || ts.isBinaryExpression(expression);\n}",
    removes: "a discarded value must be free of getters, conversions and throws",
  },
  {
    id: "dce-using",
    file: "packages/core/src/passes/simplify.ts",
    find: "  if (!isLexicalList(statement.declarationList)) return { ok: false };",
    replace:
      "  if ((statement.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) return { ok: false };",
    removes: "a `using` declaration is never removed",
  },
  {
    id: "scratch-inherited-field",
    file: "packages/core/src/passes/scratch-elision.ts",
    find: "        (!assumptions.builtinPrototypes || OBJECT_PROTOTYPE_KEYS.has(key)),",
    replace: "        OBJECT_PROTOTYPE_KEYS.has(key),",
    removes: "a field the literal does not define belongs to Object.prototype",
  },
  {
    id: "scratch-early-read",
    file: "packages/core/src/passes/scratch-elision.ts",
    find: "  if (initializers.every((initializer) => isProvablyPure(initializer, checker))) return false;",
    replace: "  if (initializers.length >= 0) return false;",
    removes: "a hoisted function may read the object before it exists",
  },
  {
    id: "scratch-using",
    file: "packages/core/src/passes/scratch-elision.ts",
    find: "  if (!isLexicalList(list)) return undefined;\n  if (list.declarations.length !== 1) return undefined;",
    replace:
      "  if (!ts.isVariableDeclarationList(list) || (list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)) === 0) return undefined;\n  if (list.declarations.length !== 1) return undefined;",
    removes: "an object held by `using` must exist to be disposed",
  },
  {
    id: "shape-prototype",
    file: "packages/core/src/passes/shape-stabilization.ts",
    find: "  if (!assumptions.builtinPrototypes) {",
    replace: "  if (false) {",
    removes: "an assignment consults Object.prototype, a definition does not",
  },
  {
    id: "command-buffer-push",
    file: "packages/core/src/passes/command-buffer-sroa.ts",
    find: "  if (!assumptions.builtinPrototypes)\n",
    replace: "  if (false)\n",
    removes: "the rewrite stands on Array.prototype.push being the built-in",
  },
  {
    id: "command-buffer-bounds",
    file: "packages/core/src/passes/command-buffer-sroa.ts",
    find: '    if (!loop) return "no loop bound shows the indexed command exists";\n    // A reset anywhere in the loop can empty the buffer after the bound was checked.\n    blocks.push(loop);',
    replace: "    if (loop) blocks.push(loop);",
    removes: "an indexed command is read only where a loop bound shows it exists",
  },
  {
    id: "command-buffer-reset",
    file: "packages/core/src/passes/command-buffer-sroa.ts",
    find: '          assignment.right.text === "0" &&',
    replace: "",
    removes: "the buffer length is only ever reset to zero",
  },
  {
    id: "loop-bound-prototype",
    file: "packages/core/src/passes/loop-bound-cache.ts",
    find: "    !assumptions.builtinPrototypes &&\n    !everyUseIsOwn(",
    replace: "    false &&\n    !everyUseIsOwn(",
    removes: "a use that Array.prototype answers may change the length",
  },
  {
    id: "loop-unroll-reassign",
    file: "packages/core/src/passes/loop-unroll.ts",
    find: 'else if (requiresReference(node)) blocked = "loop body reassigns the index";',
    replace: "",
    removes: "a loop that assigns its index is not unrolled",
  },
  {
    // The closure rule is not seeded: the index is a `let` that the body never
    // writes, so a closure sees the same number either way. Dropping the rule
    // changes nothing that a test could see.
    id: "loop-unroll-break",
    file: "packages/core/src/passes/loop-unroll.ts",
    find: "if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {",
    replace: "if (false) {",
    removes: "a loop that breaks or continues is not unrolled",
  },
  {
    id: "loop-unroll-count",
    file: "packages/core/src/passes/loop-unroll.ts",
    find: "let count = op === ts.SyntaxKind.LessThanToken ? bound - start : bound - start + 1;",
    replace: "let count = bound - start;",
    removes: "`<=` runs one more turn than `<`",
  },
  {
    id: "hoist-reuse-loose-equality",
    file: "packages/core/src/analysis/summaries.ts",
    find: "    if (isIdentityOperator(op)) return true;",
    replace:
      "    if (isIdentityOperator(op) || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) return true;",
    removes: "`==` converts an object, which can hand it to `valueOf`",
  },
  {
    id: "hoist-reuse-retained",
    file: "packages/core/src/passes/hoist-reuse.ts",
    find: 'return { ok: false, hasCall, reason: "passed to a call that may retain it" };',
    replace: "continue;",
    removes: "an object passed to a call that may keep it is not reused",
  },
  {
    id: "emit-dynamic-scope",
    file: "packages/core/src/emit.ts",
    find: "    hasDynamicScope(artifact.sourceFile, artifact.oracle.checker);",
    replace: "    false;",
    removes: "a file with direct eval or `with` is emitted as written",
  },
  {
    id: "constant-tdz",
    file: "packages/core/src/analysis/constant.ts",
    find: "    if (!isInitializedRead(expr, checker)) return undefined;",
    replace: "",
    removes: "a constant is folded only where its declaration has run",
  },
  {
    id: "oracle-forced-strict",
    file: "packages/oracle-strada/src/index.ts",
    find: "          alwaysStrict: false,",
    replace: "",
    removes: "sloppy JavaScript is not turned into strict code",
  },
  {
    id: "oracle-lowered-using",
    file: "packages/oracle-strada/src/index.ts",
    find: "          target: ts.ScriptTarget.ESNext,",
    replace: "",
    removes: "JavaScript keeps the syntax it came with",
  },
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = join(root, ".reports", "tmp", "seeded-bugs");
const COPIED = [
  "packages/core/src",
  "packages/core/test/fuzz",
  "packages/oracle-strada/src",
  "scripts/optimizer-fuzz.ts",
];

function prepare(bug: SeededBug): string | undefined {
  rmSync(scratch, { recursive: true, force: true });
  for (const path of COPIED) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    cpSync(join(root, path), join(scratch, path), { recursive: true });
  }
  symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"));
  const target = join(scratch, bug.file);
  const text = readFileSync(target, "utf8");
  if (!text.includes(bug.find)) return `the text to replace is no longer in ${bug.file}`;
  writeFileSync(target, text.replace(bug.find, bug.replace));
  return undefined;
}

const filter = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const minutes = Number(process.env.SEEDED_BUG_MINUTES ?? "1.5");
const selected = BUGS.filter(
  (bug) => filter.length === 0 || filter.some((f) => bug.id.includes(f)),
);
const survivors: SeededBug[] = [];
let broken = 0;
const checked = new Map<string, boolean>();

/** Does this seed pass on the sources as they are? */
function passesUnchanged(seed: string): boolean {
  let passes = checked.get(seed);
  if (passes === undefined) {
    const run = spawnSync(
      process.execPath,
      [
        join(root, "scripts/optimizer-fuzz.ts"),
        "--seed",
        seed,
        "--count",
        "1",
        "--workers",
        "1",
        "--no-shrink",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    passes = run.status === 0;
    checked.set(seed, passes);
  }
  return passes;
}
let stale = 0;
for (const bug of selected) {
  const problem = prepare(bug);
  if (problem) {
    console.log(`STALE    ${bug.id}: ${problem}`);
    stale++;
    continue;
  }
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [
      join(scratch, "scripts/optimizer-fuzz.ts"),
      "--seed",
      "1",
      "--minutes",
      String(minutes),
      "--no-shrink",
    ],
    { cwd: scratch, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  const failed = /FAILED seed (\d+) under "([^"]+)"/.exec(result.stdout);
  if (failed) {
    // A seed that also fails without the bug has caught something else.
    if (!passesUnchanged(failed[1]!)) {
      console.log(`BROKEN   ${bug.id}: seed ${failed[1]} fails without the seeded bug too`);
      broken++;
      continue;
    }
    console.log(`caught   ${bug.id}: seed ${failed[1]} under "${failed[2]}" after ${seconds}s`);
  } else if (result.status !== 0) {
    console.log(`caught   ${bug.id}: the fuzz run crashed after ${seconds}s`);
    console.log(result.stderr.split("\n").slice(0, 6).join("\n"));
  } else {
    const seeds = /"seeds": (\d+)/.exec(result.stdout)?.[1] ?? "?";
    console.log(`SURVIVED ${bug.id}: ${seeds} seeds in ${seconds}s. Removes: ${bug.removes}`);
    survivors.push(bug);
  }
}
rmSync(scratch, { recursive: true, force: true });
console.log(
  `\n${selected.length - survivors.length - stale - broken} of ${selected.length} seeded bugs caught.`,
);
if (survivors.length > 0) {
  console.log(`survivors: ${survivors.map((bug) => bug.id).join(", ")}`);
}
process.exitCode = stale > 0 || broken > 0 || survivors.length > 0 ? 1 : 0;
