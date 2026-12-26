// What a pass may take as proven about a value.
//
// A type is a hint. A declared `number` can hold an object with a `valueOf`,
// a declared data field can be a getter or a proxy trap, and a declared object
// can be null. Minified and untyped code declares nothing at all. So every
// answer here comes from the code of the file itself: a literal, a binding
// that is declared before the read, a variable whose every assignment is
// visible, an object literal that never leaves its binding.
//
// This file is the one place those rules live. A pass asks these questions,
// or `isProvablyPure`, which is built on them. A pass must not ask the checker
// for a type. `test/evidence-rules.test.ts` fails when one does.

import * as ts from "typescript";
import {
  enclosingScope,
  isAssignmentTarget,
  isDirectEval,
  isExportedBinding,
  outerReferenceExpression,
  valueSymbol,
} from "./references.ts";

/**
 * What a caller promises about the program beyond what its code shows.
 * Nothing is assumed unless the caller builds a pass with one of these.
 */
export interface Assumptions {
  /**
   * `Object.prototype` and `Array.prototype` hold what the language defines:
   * no added property, no accessor, no replaced method. Code cannot show this
   * about itself, because any other module can change them. Without it a pass
   * may rely only on an object's own properties.
   */
  readonly builtinPrototypes?: boolean;
}

export type DeclarationKind = "var" | "let" | "const" | "using" | "await using";

/**
 * How a declaration list binds. TypeScript sets the `Const` bit for
 * `await using` too, so a test of that bit alone takes a resource for a
 * constant and drops its disposal.
 */
export function declarationKind(list: ts.VariableDeclarationList): DeclarationKind {
  const flags = list.flags & ts.NodeFlags.BlockScoped;
  if (flags === ts.NodeFlags.AwaitUsing) return "await using";
  if (flags === ts.NodeFlags.Using) return "using";
  if (flags === ts.NodeFlags.Const) return "const";
  if (flags === ts.NodeFlags.Let) return "let";
  return "var";
}

export function isLetList(list: ts.Node | undefined): list is ts.VariableDeclarationList {
  return (
    list !== undefined && ts.isVariableDeclarationList(list) && declarationKind(list) === "let"
  );
}

/** A `const` that is not a resource. */
export function isConstList(list: ts.Node | undefined): list is ts.VariableDeclarationList {
  return (
    list !== undefined && ts.isVariableDeclarationList(list) && declarationKind(list) === "const"
  );
}

/** A `const` or `let`. Never `var`, `using` or `await using`. */
export function isLexicalList(list: ts.Node | undefined): list is ts.VariableDeclarationList {
  if (list === undefined || !ts.isVariableDeclarationList(list)) return false;
  const kind = declarationKind(list);
  return kind === "const" || kind === "let";
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}

/**
 * The fields an object literal defines, each with every value the code
 * stores in it. `undefined` stands for a store whose value is not written
 * out, such as a destructuring assignment.
 */
type OwnData = ReadonlyMap<string, readonly (ts.Expression | undefined)[]>;

/**
 * The file a node was parsed from. A node that a pass built has none, and
 * nothing is known about it: every question about it is answered "no".
 */
function originalFile(node: ts.Node): ts.SourceFile | undefined {
  return node.pos < 0 ? undefined : (node.getSourceFile() as ts.SourceFile | undefined);
}

interface FileFacts {
  /** Every place a binding is assigned after its declaration. */
  readonly writes: Map<ts.Symbol, ts.Identifier[]>;
  /** A direct `eval` or a `with` reaches bindings by name at run time. */
  readonly dynamicScope: boolean;
  readonly primitive: Map<ts.Symbol, boolean>;
  readonly ownData: Map<ts.Symbol, OwnData | null>;
  /** Fields whose stored values are being checked, and the answers found. */
  readonly fieldChecks: Set<string>;
  readonly primitiveField: Map<string, boolean>;
  /** Every use of each function declaration's name. Filled on first need. */
  functionUses: Map<ts.Symbol, ts.Identifier[]> | undefined;
}

const factsByFile = new WeakMap<ts.SourceFile, FileFacts>();

function fileFacts(sourceFile: ts.SourceFile, checker: ts.TypeChecker): FileFacts {
  const cached = factsByFile.get(sourceFile);
  if (cached) return cached;
  const writes = new Map<ts.Symbol, ts.Identifier[]>();
  let dynamicScope = false;
  const visit = (node: ts.Node): void => {
    if (isDirectEval(node) || ts.isWithStatement(node)) dynamicScope = true;
    if (ts.isIdentifier(node) && isAssignmentTarget(node)) {
      const symbol = valueSymbol(node, checker);
      if (symbol) writes.set(symbol, [...(writes.get(symbol) ?? []), node]);
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  const facts: FileFacts = {
    writes,
    dynamicScope,
    primitive: new Map(),
    ownData: new Map(),
    fieldChecks: new Set(),
    primitiveField: new Map(),
    functionUses: undefined,
  };
  factsByFile.set(sourceFile, facts);
  return facts;
}

/**
 * Can code in this file reach a binding without naming it in the tree? A
 * direct `eval` reads and declares locals from a string, and `with` turns a
 * name into a property read. No rewrite of such a file is safe.
 */
export function hasDynamicScope(sourceFile: ts.SourceFile, checker: ts.TypeChecker): boolean {
  return fileFacts(sourceFile, checker).dynamicScope;
}

/** Is the nearest function around `node` a constructor of a class that extends another? */
function inDerivedConstructor(node: ts.Node): boolean {
  let current = node.parent;
  while (current) {
    if (ts.isArrowFunction(current)) {
      current = current.parent;
      continue;
    }
    if (ts.isConstructorDeclaration(current)) {
      return (
        current.parent.heritageClauses?.some(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        ) ?? false
      );
    }
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return false;
    // A field initializer runs after `super()` returns.
    if (ts.isPropertyDeclaration(current)) return false;
    current = current.parent;
  }
  return false;
}

/** `this` throws in a derived constructor until `super()` has returned. */
export function isReadableThis(node: ts.Node): boolean {
  return !inDerivedConstructor(node);
}

const FIXED_GLOBALS = new Set(["undefined", "NaN", "Infinity"]);

function functionUses(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): Map<ts.Symbol, ts.Identifier[]> {
  const facts = fileFacts(sourceFile, checker);
  if (facts.functionUses) return facts.functionUses;
  const uses = new Map<ts.Symbol, ts.Identifier[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const symbol = valueSymbol(node, checker);
      const declaration = symbol?.valueDeclaration;
      if (symbol && declaration && ts.isFunctionDeclaration(declaration)) {
        if (declaration.name !== node) uses.set(symbol, [...(uses.get(symbol) ?? []), node]);
      }
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  facts.functionUses = uses;
  return uses;
}

/**
 * A function declaration is hoisted, so it exists before the statements
 * around it run. Can `fn` only run after the binding declared at `declared`
 * in `block` has been set? Then every use of its name must come after that
 * declaration, or sit in another function declaration of which the same is
 * true. An exported function is never accepted. The file is taken to be
 * evaluated as a module, so no other file can name its top-level functions:
 * see the contract on `TransformInput`.
 */
function runsAfter(
  fn: ts.FunctionDeclaration,
  declared: ts.Node,
  block: ts.Node,
  checker: ts.TypeChecker,
  visiting: Set<ts.FunctionDeclaration>,
): boolean {
  if (visiting.has(fn)) return true;
  const sourceFile = fn.getSourceFile();
  const symbol = fn.name ? valueSymbol(fn.name, checker) : undefined;
  if (!symbol || symbol.declarations?.length !== 1) return false;
  if (isExportedBinding(fn as unknown as ts.VariableDeclaration, checker)) return false;
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return false;
  visiting.add(fn);
  try {
    for (const use of functionUses(sourceFile, checker).get(symbol) ?? []) {
      if (use.pos >= fn.pos && use.end <= fn.end) continue;
      if (use.pos < block.pos || use.end > block.end) return false;
      let holder: ts.FunctionDeclaration | undefined;
      for (let current = use.parent; current && current !== block; current = current.parent) {
        if (ts.isFunctionDeclaration(current)) {
          holder = current;
          break;
        }
      }
      if (holder) {
        if (!runsAfter(holder, declared, block, checker, visiting)) return false;
      } else if (use.pos < declared.end) {
        return false;
      }
    }
    return true;
  } finally {
    visiting.delete(fn);
  }
}

/**
 * Is reading this name certain not to throw? A `let`, `const` or class
 * binding throws until its declaration has run, an import can be read too
 * early in a cycle, and a global can be missing. This accepts a parameter, a
 * `var`, a function declaration, and a block binding that is declared earlier
 * in a block around the read. A function declaration is hoisted, so it can
 * run before a later declaration: a read inside one is accepted only when
 * every use of that function comes after the binding is set.
 */
export function isInitializedRead(node: ts.Identifier, checker: ts.TypeChecker): boolean {
  const symbol = valueSymbol(node, checker);
  if (!symbol) return false;
  const sourceFile = originalFile(node);
  if (!sourceFile) return false;
  const declarations = symbol.declarations ?? [];
  if (FIXED_GLOBALS.has(node.text)) {
    // These globals can be neither assigned nor redefined. A local of the same name can.
    if (declarations.every((declaration) => declaration.getSourceFile() !== sourceFile)) {
      return true;
    }
  }
  if (declarations.length !== 1) return false;
  const declaration = declarations[0]!;
  if (declaration.getSourceFile() !== sourceFile) return false;
  if (ts.isFunctionDeclaration(declaration)) return true;

  let binding: ts.Node = declaration;
  while (ts.isBindingElement(binding)) binding = binding.parent.parent;
  // In a CommonJS file, `module` and `exports` are declared by the file itself.
  // The loader binds them before any code runs, but nothing here shows that.
  if (!binding.parent) return false;
  if (ts.isParameter(binding)) {
    // A default value can read a parameter that is not bound yet.
    const owner = binding.parent;
    const insideParameters = owner.parameters.some(
      (parameter) => node.pos >= parameter.pos && node.end <= parameter.end,
    );
    return !insideParameters || binding.end <= node.pos;
  }
  if (ts.isCatchClause(binding.parent) && ts.isVariableDeclaration(binding)) {
    return node.pos >= binding.parent.block.pos && node.end <= binding.parent.block.end;
  }

  let block: ts.Node;
  let declared: ts.Node;
  if (ts.isClassDeclaration(binding)) {
    declared = binding;
    block = binding.parent;
  } else if (ts.isVariableDeclaration(binding) && ts.isVariableDeclarationList(binding.parent)) {
    const list = binding.parent;
    const kind = declarationKind(list);
    const owner = list.parent;
    if (kind === "var") {
      // Hoisted and undefined until assigned, wherever it is read in its function.
      return true;
    }
    if (ts.isForStatement(owner)) {
      return binding.end <= node.pos && node.end <= owner.end;
    }
    if (ts.isForInStatement(owner) || ts.isForOfStatement(owner)) {
      return node.pos >= owner.statement.pos && node.end <= owner.statement.end;
    }
    if (!ts.isVariableStatement(owner)) return false;
    declared = binding;
    block = owner.parent;
  } else {
    return false;
  }
  // A `case` clause can be entered past the declaration.
  if (!ts.isBlock(block) && !ts.isSourceFile(block) && !ts.isModuleBlock(block)) return false;
  if (declared.end > node.pos || node.end > block.end) return false;
  for (let current = node.parent; current && current !== block; current = current.parent) {
    if (ts.isFunctionDeclaration(current)) {
      return (
        !fileFacts(sourceFile, checker).dynamicScope &&
        runsAfter(current, declared, block, checker, new Set())
      );
    }
  }
  return true;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

const KEEPS_PRIMITIVE = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
]);

/** Does this write leave a plain primitive in the variable, given it held one before? */
function writeKeepsPrimitive(
  target: ts.Identifier,
  checker: ts.TypeChecker,
  assumed: Set<ts.Symbol>,
): boolean {
  let current: ts.Expression = target;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isNonNullExpression(current.parent) ||
    ts.isTypeAssertionExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent)
  )
    current = current.parent;
  const parent = current.parent;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return true;
  if (!ts.isBinaryExpression(parent) || parent.left !== current) return false;
  const operator = parent.operatorToken.kind;
  if (!isAssignmentOperator(operator)) return false;
  // A number or string combined with anything gives a number or a string, or throws.
  if (KEEPS_PRIMITIVE.has(operator)) return true;
  return plainPrimitive(parent.right, checker, assumed);
}

function primitiveBinding(
  node: ts.Identifier,
  checker: ts.TypeChecker,
  assumed: Set<ts.Symbol>,
): boolean {
  const symbol = valueSymbol(node, checker);
  if (!symbol) return false;
  const sourceFile = originalFile(node);
  if (!sourceFile) return false;
  const declarations = symbol.declarations ?? [];
  if (FIXED_GLOBALS.has(node.text)) {
    if (declarations.every((declaration) => declaration.getSourceFile() !== sourceFile)) {
      return true;
    }
  }
  // While a variable is being checked, a read of it inside one of its own
  // assignments is taken to be primitive. If every assignment then stores a
  // primitive, so does the first one to run, and each one after it.
  if (assumed.has(symbol)) return true;
  const facts = fileFacts(sourceFile, checker);
  const known = facts.primitive.get(symbol);
  if (known !== undefined) return known;
  const top = assumed.size === 0;

  const decide = (): boolean => {
    if (facts.dynamicScope || declarations.length !== 1) return false;
    const declaration = declarations[0]!;
    if (declaration.getSourceFile() !== sourceFile) return false;
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
    const list = declaration.parent;
    if (!ts.isVariableDeclarationList(list)) return false;
    const kind = declarationKind(list);
    if (kind === "using" || kind === "await using") return false;
    // A loop of `for (x in o)` or `for (x of o)` binds whatever the object yields.
    if (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) return false;
    assumed.add(symbol);
    try {
      if (declaration.initializer && !plainPrimitive(declaration.initializer, checker, assumed)) {
        return false;
      }
      return (facts.writes.get(symbol) ?? []).every((write) =>
        writeKeepsPrimitive(write, checker, assumed),
      );
    } finally {
      assumed.delete(symbol);
    }
  };
  const result = decide();
  // An answer found under an assumption holds only together with the outer check.
  if (top || !result) facts.primitive.set(symbol, result);
  return result;
}

function plainPrimitive(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  assumed: Set<ts.Symbol>,
): boolean {
  const node = unwrap(expression);
  if (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isIdentifier(node)) return primitiveBinding(node, checker, assumed);
  if (ts.isPropertyAccessExpression(node)) return primitiveField(node, checker, assumed);
  // These give a string, undefined or a boolean whatever they are applied to.
  if (
    ts.isTypeOfExpression(node) ||
    ts.isVoidExpression(node) ||
    ts.isDeleteExpression(node) ||
    ts.isTemplateExpression(node)
  ) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === ts.SyntaxKind.ExclamationToken) return true;
    if (
      node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken
    ) {
      return false;
    }
    return plainPrimitive(node.operand, checker, assumed);
  }
  if (ts.isConditionalExpression(node)) {
    return (
      plainPrimitive(node.whenTrue, checker, assumed) &&
      plainPrimitive(node.whenFalse, checker, assumed)
    );
  }
  if (ts.isBinaryExpression(node)) {
    switch (node.operatorToken.kind) {
      // A comparison gives a boolean whatever it compares.
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.EqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken:
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InKeyword:
      case ts.SyntaxKind.InstanceOfKeyword:
        return true;
      case ts.SyntaxKind.CommaToken:
        return plainPrimitive(node.right, checker, assumed);
      default:
        if (isAssignmentOperator(node.operatorToken.kind)) return false;
        // Arithmetic gives a number or a string made from plain operands, and
        // a bigint from others. A logical operator gives one of its operands.
        return (
          plainPrimitive(node.left, checker, assumed) &&
          plainPrimitive(node.right, checker, assumed)
        );
    }
  }
  return false;
}

/**
 * Does `node` always evaluate to a number, string, boolean, null or
 * undefined? An operator on such values calls no `valueOf` or `toString` and
 * cannot throw. A bigint or a symbol is not accepted: arithmetic on them can
 * throw. The evidence is a literal, an operator over such values, or a
 * variable of this file whose every assignment stores one.
 */
export function isPlainPrimitive(
  node: ts.Expression,
  checker: ts.TypeChecker,
  given?: ReadonlySet<ts.Symbol>,
): boolean {
  // `given` names variables the caller has shown to hold such a value by
  // other means, such as a parameter whose every argument was checked.
  return plainPrimitive(node, checker, new Set(given));
}

function staticKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

/**
 * The own data properties of the object bound to `symbol`, when the code
 * shows the binding always holds one object literal that nothing else can
 * reach. Every use must read or assign a named property. A call, an alias or
 * a method call could hand the object to code that redefines a property as a
 * getter.
 */
function ownDataKeys(
  symbol: ts.Symbol,
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
): OwnData | undefined {
  const facts = fileFacts(sourceFile, checker);
  const cached = facts.ownData.get(symbol);
  if (cached !== undefined) return cached ?? undefined;
  const decide = (): OwnData | undefined => {
    if (facts.dynamicScope || symbol.declarations?.length !== 1) return undefined;
    const declaration = symbol.declarations[0]!;
    if (declaration.getSourceFile() !== sourceFile) return undefined;
    if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) {
      return undefined;
    }
    if (!isLexicalList(declaration.parent) || facts.writes.has(symbol)) return undefined;
    const statement = declaration.parent.parent;
    if (!ts.isVariableStatement(statement)) return undefined;
    if (isExportedBinding(declaration, checker)) return undefined;
    const literal = declaration.initializer ? unwrap(declaration.initializer) : undefined;
    if (!literal || !ts.isObjectLiteralExpression(literal)) return undefined;
    const keys = new Map<string, (ts.Expression | undefined)[]>();
    for (const property of literal.properties) {
      const key = ts.isPropertyAssignment(property)
        ? staticKey(property.name)
        : ts.isShorthandPropertyAssignment(property)
          ? property.name.text
          : undefined;
      // A spread, method, accessor or computed key. `__proto__` sets the prototype.
      if (key === undefined || key === "__proto__") return undefined;
      // A later definition of the same key replaces the earlier one.
      keys.set(key, [
        ts.isPropertyAssignment(property)
          ? property.initializer
          : (property as ts.ShorthandPropertyAssignment).name,
      ]);
    }
    let private_ = true;
    const visit = (node: ts.Node): void => {
      if (!private_) return;
      if (
        ts.isIdentifier(node) &&
        node !== declaration.name &&
        node.text === declaration.name.getText() &&
        valueSymbol(node, checker) === symbol
      ) {
        const access = node.parent;
        if (!ts.isPropertyAccessExpression(access) || access.expression !== node) {
          private_ = false;
          return;
        }
        const reference = outerReferenceExpression(access);
        const use = reference.parent;
        if (
          ts.isDeleteExpression(use) ||
          ((ts.isCallExpression(use) || ts.isNewExpression(use)) && use.expression === reference) ||
          (ts.isTaggedTemplateExpression(use) && use.tag === reference)
        ) {
          private_ = false;
        } else if (isAssignmentTarget(reference)) {
          const stored = keys.get(access.name.text);
          const plainStore =
            ts.isBinaryExpression(use) &&
            use.left === reference &&
            use.operatorToken.kind === ts.SyntaxKind.EqualsToken;
          // `o.x += v` and `o.x++` keep a primitive primitive. Any other
          // store, such as a destructuring target, has no value to inspect.
          const keeps =
            ts.isPrefixUnaryExpression(use) ||
            ts.isPostfixUnaryExpression(use) ||
            (ts.isBinaryExpression(use) &&
              use.left === reference &&
              KEEPS_PRIMITIVE.has(use.operatorToken.kind));
          if (stored && !keeps) stored.push(plainStore ? use.right : undefined);
        }
        return;
      }
      // An export list or a default export hands the binding to other modules.
      node.forEachChild(visit);
    };
    visit(sourceFile);
    return private_ ? keys : undefined;
  };
  const result = decide();
  facts.ownData.set(symbol, result ?? null);
  return result;
}

/**
 * Does `node` read a data property that cannot be a getter, a proxy trap or
 * a read of null? Only a property that a local object literal defines, on an
 * object that never leaves its binding.
 */
export function isOwnDataRead(node: ts.PropertyAccessExpression, checker: ts.TypeChecker): boolean {
  const object = unwrap(node.expression);
  if (!ts.isIdentifier(object) || !ts.isIdentifier(node.name)) return false;
  const symbol = valueSymbol(object, checker);
  if (!symbol) return false;
  const sourceFile = originalFile(node);
  if (!sourceFile) return false;
  return ownDataKeys(symbol, sourceFile, checker)?.has(node.name.text) ?? false;
}

const symbolNumbers = new WeakMap<ts.Symbol, number>();
let nextSymbolNumber = 0;

/** Does this read of a local literal's own field always give a plain primitive? */
function primitiveField(
  node: ts.PropertyAccessExpression,
  checker: ts.TypeChecker,
  assumed: Set<ts.Symbol>,
): boolean {
  const object = unwrap(node.expression);
  if (!ts.isIdentifier(object) || !ts.isIdentifier(node.name)) return false;
  const symbol = valueSymbol(object, checker);
  if (!symbol) return false;
  const sourceFile = originalFile(node);
  if (!sourceFile) return false;
  const stored = ownDataKeys(symbol, sourceFile, checker)?.get(node.name.text);
  if (!stored) return false;
  const facts = fileFacts(sourceFile, checker);
  let number = symbolNumbers.get(symbol);
  if (number === undefined) {
    number = nextSymbolNumber++;
    symbolNumbers.set(symbol, number);
  }
  const id = `${number}.${node.name.text}`;
  const known = facts.primitiveField.get(id);
  if (known !== undefined) return known;
  // As for a variable: a read of the field inside one of its own stores is
  // taken to be primitive while the stores are checked.
  if (facts.fieldChecks.has(id)) return true;
  const top = facts.fieldChecks.size === 0 && assumed.size === 0;
  facts.fieldChecks.add(id);
  let result: boolean;
  try {
    result = stored.every(
      (value) =>
        value !== undefined &&
        (ts.isIdentifier(value) && ts.isShorthandPropertyAssignment(value.parent)
          ? shorthandIsPrimitive(value, checker, assumed)
          : plainPrimitive(value, checker, assumed)),
    );
  } finally {
    facts.fieldChecks.delete(id);
  }
  if (top || !result) facts.primitiveField.set(id, result);
  return result;
}

function shorthandIsPrimitive(
  name: ts.Identifier,
  checker: ts.TypeChecker,
  assumed: Set<ts.Symbol>,
): boolean {
  const symbol = checker.getShorthandAssignmentValueSymbol(name.parent);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration) return false;
  if (assumed.has(symbol)) return true;
  // Ask about the variable through any plain read of it: its declared name.
  const declared = (declaration as ts.VariableDeclaration).name;
  return declared !== undefined && ts.isIdentifier(declared)
    ? primitiveBinding(declared, checker, assumed)
    : false;
}

/**
 * Is the name declared more than once in the function around `declaration`?
 * Removing or renaming one of two bindings of a name can change which one a
 * nested function declaration is hoisted past.
 */
export function nameIsDeclaredTwice(declaration: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(declaration.name)) return true;
  const name = declaration.name.text;
  const scope = enclosingScope(declaration);
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (count > 1) return;
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      (ts.isVariableDeclaration(node.parent) ||
        ts.isFunctionDeclaration(node.parent) ||
        ts.isClassDeclaration(node.parent) ||
        ts.isParameter(node.parent) ||
        ts.isBindingElement(node.parent)) &&
      (node.parent as ts.NamedDeclaration).name === node
    ) {
      count++;
    }
    node.forEachChild(visit);
  };
  visit(scope);
  return count > 1;
}
