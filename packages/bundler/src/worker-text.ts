// Works out the text of a worker that a page starts from a Blob, as three.js's
// DRACOLoader and KTX2Loader do: constants, functions' own source, and the text of
// a file that the page fetched. With that text the build can compile the worker.
// It follows the code's structure. What it does not understand has no answer, and
// the worker then runs as text.
import ts from "typescript";

/** A text with gaps, which are numbers, for values that only exist at run time. */
type Parts = (string | number)[];
class Text {
  readonly parts: Parts;
  constructor(parts: Parts) {
    this.parts = parts;
  }
}
/** A function, as its source. */
class Source {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}
const unknown = Symbol("unknown");

export interface WorkerText {
  /** Where `URL.createObjectURL(...)` is in the script. */
  readonly start: number;
  readonly end: number;
  readonly parts: Parts;
  /** The expressions for the gaps. */
  readonly gaps: readonly string[];
  /** The scripts that the function around it names, which can fill a gap. */
  readonly names: readonly string[];
}

const assignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? bare(node.expression) : node;

export class Script {
  readonly source: ts.SourceFile;
  readonly #checker: ts.TypeChecker;
  /** The values that the script gives to each property, by the property's name. */
  readonly #properties = new Map<string, { owner?: ts.Expression; value: ts.Expression }[]>();
  /** Variables that change after they are made. */
  readonly #changed = new Set<ts.Symbol>();
  /** The call that makes the address. */
  #place: ts.Node | undefined;

  constructor(code: string) {
    const name = "/script.js";
    this.source = ts.createSourceFile(name, code, ts.ScriptTarget.ESNext, true);
    const host: ts.CompilerHost = {
      getSourceFile: (path) => (path === name ? this.source : undefined),
      getDefaultLibFileName: () => "",
      writeFile() {},
      getCurrentDirectory: () => "/",
      getCanonicalFileName: (path) => path,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
      fileExists: (path) => path === name,
      readFile: () => undefined,
    };
    const options = { allowJs: true, noLib: true, noResolve: true, types: [] };
    // Only its scopes are used, so nothing is checked.
    this.#checker = ts.createProgram([name], options, host).getTypeChecker();
    const visit = (node: ts.Node): void => {
      if (assignment(node)) {
        const target = bare(node.left);
        if (ts.isPropertyAccessExpression(target))
          this.#give(target.name.text, { owner: target.expression, value: node.right });
        for (const symbol of this.#symbolsIn(node.left)) this.#changed.add(symbol);
      } else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        ts.isIdentifier(node.operand) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)
      )
        for (const symbol of this.#symbolsIn(node.operand)) this.#changed.add(symbol);
      else if (ts.isPropertyDeclaration(node) && node.initializer && ts.isIdentifier(node.name))
        this.#give(node.name.text, { value: node.initializer });
      ts.forEachChild(node, visit);
    };
    visit(this.source);
  }
  #give(name: string, given: { owner?: ts.Expression; value: ts.Expression }): void {
    const list = this.#properties.get(name);
    if (list) list.push(given);
    else this.#properties.set(name, [given]);
  }
  /** The variables that an assignment to this target sets. */
  #symbolsIn(target: ts.Node): ts.Symbol[] {
    if (ts.isIdentifier(target)) {
      const symbol = this.#checker.getSymbolAtLocation(target);
      return symbol ? [symbol] : [];
    }
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) return [];
    const found: ts.Symbol[] = [];
    ts.forEachChild(target, (child) => void found.push(...this.#symbolsIn(child)));
    return found;
  }
  /** The one value of a variable that never changes. */
  #initializer(name: ts.Identifier): ts.Node | undefined {
    const symbol = this.#checker.getSymbolAtLocation(name);
    if (!symbol || symbol.declarations?.length !== 1) return undefined;
    const [declaration] = symbol.declarations;
    if (ts.isFunctionDeclaration(declaration!) && !this.#changed.has(symbol)) return declaration;
    if (!ts.isVariableDeclaration(declaration!) || !ts.isIdentifier(declaration.name))
      return undefined;
    // `var a = class { ... }` can also be `var a; a = class { ... }` in a bundle.
    return this.#changed.has(symbol) ? undefined : declaration.initializer;
  }

  #evaluate(node: ts.Node, gaps: string[], depth = 0): unknown {
    if (depth > 60) return unknown;
    const value = (next: ts.Node) => this.#evaluate(next, gaps, depth + 1);
    if (ts.isParenthesizedExpression(node)) return value(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isFunctionLike(node)) return new Source(node.getText(this.source));
    if (ts.isPrefixUnaryExpression(node)) {
      const operand = value(node.operand);
      if (operand === unknown) return unknown;
      if (node.operator === ts.SyntaxKind.MinusToken) return -(operand as number);
      if (node.operator === ts.SyntaxKind.ExclamationToken && typeof operand === "number")
        return !operand;
      return unknown;
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(value);
    if (ts.isObjectLiteralExpression(node)) {
      const object: Record<string, unknown> = {};
      for (const property of node.properties) {
        let given: unknown = unknown;
        if (ts.isPropertyAssignment(property)) given = value(property.initializer);
        else if (ts.isShorthandPropertyAssignment(property)) {
          const symbol = this.#checker.getShorthandAssignmentValueSymbol(property);
          const declaration = symbol?.declarations?.[0];
          if (
            symbol &&
            !this.#changed.has(symbol) &&
            declaration &&
            ts.isVariableDeclaration(declaration)
          )
            given = declaration.initializer ? value(declaration.initializer) : unknown;
        }
        const name = property.name;
        if (given === unknown || !name || ts.isComputedPropertyName(name)) return unknown;
        object[(name as ts.Identifier | ts.StringLiteral | ts.NumericLiteral).text] = given;
      }
      return object;
    }
    if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text];
      const all: unknown[] = parts;
      for (const span of node.templateSpans)
        all.push(this.#piece(span.expression, gaps, depth), span.literal.text);
      return join(all, "");
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = value(node.left);
      const right = value(node.right);
      if (typeof left === "number" && typeof right === "number") return left + right;
      if (![left, right].some((side) => typeof side === "string" || side instanceof Text))
        return unknown;
      return join(
        [left, right].map((side, index) =>
          side === unknown ? this.#gap(index ? node.right : node.left, gaps) : side,
        ),
        "",
      );
    }
    if (ts.isIdentifier(node)) {
      const initializer = this.#initializer(node);
      return initializer ? value(initializer) : unknown;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const given = (this.#properties.get(node.name.text) ?? []).filter(
        ({ owner }) =>
          !owner || owner.getText(this.source) === node.expression.getText(this.source),
      );
      if (given.length === 1) return value(given[0]!.value);
      if (given.length) return unknown;
      const object = value(node.expression);
      return isData(object) && Object.hasOwn(object, node.name.text)
        ? (object as Record<string, unknown>)[node.name.text]
        : unknown;
    }
    if (ts.isCallExpression(node)) return this.#call(node, gaps, depth);
    return unknown;
  }
  #call(node: ts.CallExpression, gaps: string[], depth: number): unknown {
    const callee = bare(node.expression);
    const [first] = node.arguments;
    const value = (next: ts.Node) => this.#evaluate(next, gaps, depth + 1);
    if (ts.isIdentifier(callee)) {
      const given = callee.text === "String" && first ? value(first) : unknown;
      return given instanceof Source ? given.text : unknown;
    }
    if (!ts.isPropertyAccessExpression(callee)) return unknown;
    const name = callee.name.text;
    if (name === "stringify" && callee.expression.getText(this.source) === "JSON") {
      const data = first && node.arguments.length === 1 ? value(first) : unknown;
      return isData(data) && plain(data) ? JSON.stringify(data) : unknown;
    }
    if (name === "join" && ts.isArrayLiteralExpression(bare(callee.expression))) {
      const separator = first ? value(first) : ",";
      if (typeof separator !== "string") return unknown;
      const { elements } = bare(callee.expression) as ts.ArrayLiteralExpression;
      return join(
        elements.map((element) => this.#piece(element, gaps, depth)),
        separator,
      );
    }
    const subject = value(callee.expression);
    if (name === "toString" && subject instanceof Source) return subject.text;
    if (typeof subject !== "string") return unknown;
    const values = node.arguments.map(value);
    const numbers = values.every((item) => typeof item === "number");
    if (numbers && (name === "substring" || name === "slice"))
      return subject[name](...(values as [number, number]));
    if (values.length === 1 && typeof values[0] === "string")
      if (name === "indexOf" || name === "lastIndexOf") return subject[name](values[0]);
    if (!values.length && name === "trim") return subject.trim();
    return unknown;
  }
  /** One piece of a text, or a gap. */
  #piece(node: ts.Expression, gaps: string[], depth: number): unknown {
    const value = this.#evaluate(node, gaps, depth + 1);
    return value === unknown ? this.#gap(node, gaps) : value;
  }
  /** Only a plain variable or property can be read once more without an effect. */
  #gap(node: ts.Expression, gaps: string[]): unknown {
    let base = bare(node);
    while (
      ts.isPropertyAccessExpression(base) ||
      (ts.isElementAccessExpression(base) && ts.isNumericLiteral(base.argumentExpression))
    )
      base = bare(base.expression);
    if (!ts.isIdentifier(base)) return unknown;
    const symbol = this.#checker.getSymbolAtLocation(base);
    const declaration = symbol?.declarations?.[0];
    if (!symbol || !declaration || this.#changed.has(symbol)) return unknown;
    // A value that the script makes itself is no gap. The build failed to work it out.
    let from = ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
    while (from && (ts.isAwaitExpression(from) || ts.isElementAccessExpression(from)))
      from = bare(from.expression);
    if (from && !ts.isIdentifier(from)) return unknown;
    // The place of the Blob must see the same variable.
    const seen = this.#checker.resolveName(base.text, this.#place, ts.SymbolFlags.Value, false);
    if (seen !== symbol) return unknown;
    gaps.push(node.getText(this.source));
    return new Text([gaps.length - 1]);
  }

  /** The texts that this address of a worker can stand for, or undefined if they are not all known. */
  texts(address: ts.Expression): WorkerText[] | undefined {
    const node = bare(address);
    if (ts.isIdentifier(node)) {
      const initializer = this.#initializer(node);
      return initializer && ts.isExpression(initializer) ? this.texts(initializer) : undefined;
    }
    if (ts.isPropertyAccessExpression(node)) {
      // Objects of a class share the name. All of its values must be known.
      const given = (this.#properties.get(node.name.text) ?? [])
        .map(({ value }) => bare(value))
        .filter((value) => !empty(value));
      const texts = given.map((value) => this.texts(value));
      return texts.length && texts.every((list) => list !== undefined) ? texts.flat() : undefined;
    }
    if (
      !ts.isCallExpression(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== "createObjectURL" ||
      !node.arguments[0]
    )
      return undefined;
    let blob: ts.Node | undefined = bare(node.arguments[0]);
    if (ts.isIdentifier(blob)) blob = this.#initializer(blob);
    if (!blob || !ts.isNewExpression(blob) || blob.expression.getText(this.source) !== "Blob")
      return undefined;
    const list = blob.arguments?.[0] && bare(blob.arguments[0]);
    if (!list || !ts.isArrayLiteralExpression(list)) return undefined;
    const gaps: string[] = [];
    this.#place = node;
    const text = join(
      list.elements.map((element) => this.#piece(element, gaps, 0)),
      "",
    );
    if (text === unknown) return undefined;
    const parts = typeof text === "string" ? [text] : (text as Text).parts;
    // A text that only exists at run time says nothing about the worker.
    if (parts.every((part) => typeof part === "number")) return undefined;
    return [
      {
        start: node.getStart(this.source),
        end: node.end,
        parts,
        gaps,
        names: gaps.length ? this.#names(node) : [],
      },
    ];
  }
  /** The scripts that the whole function around a node names. */
  #names(node: ts.Node): string[] {
    let around: ts.Node = node;
    for (let next = node; next.parent; next = next.parent)
      if (ts.isMethodDeclaration(next) || ts.isFunctionLike(next)) {
        around = next;
        if (ts.isClassElement(next)) break;
      }
    const names = new Set<string>();
    const visit = (child: ts.Node): void => {
      if (ts.isStringLiteralLike(child) && /\.m?js$/.test(child.text)) names.add(child.text);
      ts.forEachChild(child, visit);
    };
    visit(around);
    return [...names];
  }
}

const empty = (node: ts.Expression): boolean =>
  node.kind === ts.SyntaxKind.NullKeyword ||
  ts.isVoidExpression(node) ||
  (ts.isStringLiteralLike(node) && !node.text) ||
  (ts.isIdentifier(node) && node.text === "undefined");
const isData = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !(value instanceof Text || value instanceof Source);
/** Data that JSON has the same text for as at run time. */
const plain = (value: unknown): boolean =>
  value === null ||
  ["string", "number", "boolean"].includes(typeof value) ||
  (isData(value) && Object.values(value).every(plain));

function join(pieces: unknown[], separator: string): unknown {
  const parts: Parts = [];
  const add = (part: string | number) => {
    if (typeof part === "string" && typeof parts.at(-1) === "string")
      parts.push(parts.pop() + part);
    else parts.push(part);
  };
  for (const [index, piece] of pieces.entries()) {
    if (index && separator) add(separator);
    if (piece instanceof Text) piece.parts.forEach(add);
    else if (piece instanceof Source) add(piece.text);
    else if (["string", "number", "boolean"].includes(typeof piece)) add(String(piece));
    else return unknown;
  }
  return parts.every((part) => typeof part === "string") ? parts.join("") : new Text(parts);
}
