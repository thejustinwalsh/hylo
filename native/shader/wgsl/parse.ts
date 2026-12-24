// Parses the WGSL that three.js generates into a syntax tree.
//
// This is not a whole WGSL parser. It refuses what it does not know with
// UnsupportedWgsl, and the caller then keeps the module on naga.
import { UnsupportedWgsl } from "./refuse.ts";

export interface Attribute {
  readonly name: string;
  readonly args: readonly string[];
}
export interface Type {
  readonly name: string;
  /** Template arguments: types, or a number or name for an array length. */
  readonly args: readonly (Type | string)[];
}
export type Expr =
  | { readonly kind: "int"; readonly text: string; readonly suffix: "" | "i" | "u" }
  | { readonly kind: "float"; readonly text: string; readonly suffix: "" | "f" | "h" }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "call"; readonly callee: Type; readonly args: readonly Expr[] }
  | { readonly kind: "member"; readonly object: Expr; readonly member: string }
  | { readonly kind: "index"; readonly object: Expr; readonly index: Expr }
  | { readonly kind: "unary"; readonly op: string; readonly operand: Expr }
  | { readonly kind: "binary"; readonly op: string; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "paren"; readonly inner: Expr };
export type Statement =
  | {
      readonly kind: "declare";
      readonly storage: "var" | "let" | "const";
      readonly name: string;
      readonly type?: Type;
      readonly init?: Expr;
    }
  | { readonly kind: "assign"; readonly op: string; readonly target: Expr; readonly value: Expr }
  | { readonly kind: "discardValue"; readonly value: Expr }
  | { readonly kind: "step"; readonly op: "++" | "--"; readonly target: Expr }
  | { readonly kind: "call"; readonly call: Expr }
  | {
      readonly kind: "if";
      readonly test: Expr;
      readonly accept: readonly Statement[];
      readonly otherwise?: readonly Statement[];
    }
  | {
      readonly kind: "for";
      readonly init?: Statement;
      readonly test?: Expr;
      readonly update?: Statement;
      readonly body: readonly Statement[];
    }
  | { readonly kind: "while"; readonly test: Expr; readonly body: readonly Statement[] }
  | {
      readonly kind: "loop";
      readonly body: readonly Statement[];
      readonly continuing?: readonly Statement[];
      readonly breakIf?: Expr;
    }
  | {
      readonly kind: "switch";
      readonly value: Expr;
      readonly cases: readonly {
        /** undefined is the default selector. */
        readonly selectors: readonly (Expr | undefined)[];
        readonly body: readonly Statement[];
      }[];
    }
  | { readonly kind: "block"; readonly body: readonly Statement[] }
  | { readonly kind: "break" }
  | { readonly kind: "continue" }
  | { readonly kind: "discard" }
  | { readonly kind: "return"; readonly value?: Expr };
export interface Member {
  readonly name: string;
  readonly type: Type;
  readonly attributes: readonly Attribute[];
}
export interface Struct {
  readonly name: string;
  readonly members: readonly Member[];
}
export interface Global {
  readonly storage: "var" | "const";
  readonly name: string;
  /** uniform, storage, private and so on. Empty for a texture or sampler. */
  readonly space: string;
  readonly access: string;
  readonly type?: Type;
  readonly init?: Expr;
  readonly attributes: readonly Attribute[];
}
export interface Parameter {
  readonly name: string;
  readonly type: Type;
  readonly attributes: readonly Attribute[];
}
export interface Fn {
  readonly name: string;
  readonly attributes: readonly Attribute[];
  readonly parameters: readonly Parameter[];
  readonly result?: Type;
  readonly resultAttributes: readonly Attribute[];
  readonly body: readonly Statement[];
}
export interface Module {
  readonly structs: readonly Struct[];
  readonly globals: readonly Global[];
  readonly functions: readonly Fn[];
  /** Declarations in source order, by name. */
  readonly order: readonly string[];
}

interface Token {
  readonly kind: "name" | "number" | "symbol" | "end";
  readonly text: string;
  readonly at: number;
}

const symbols = [
  "<<=", ">>=", "->", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=",
  "%=", "&=", "|=", "^=", "<<", ">>",
]; // prettier-ignore

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const char = source[at]!;
    if (/\s/.test(char)) {
      at++;
    } else if (source.startsWith("//", at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end;
    } else if (source.startsWith("/*", at)) {
      let depth = 1;
      at += 2;
      while (depth > 0 && at < source.length) {
        if (source.startsWith("/*", at)) {
          depth++;
          at += 2;
        } else if (source.startsWith("*/", at)) {
          depth--;
          at += 2;
        } else at++;
      }
    } else if (/[A-Za-z_]/.test(char)) {
      const text = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(at))![0];
      tokens.push({ kind: "name", text, at });
      at += text.length;
    } else if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[at + 1] ?? ""))) {
      const text = (/^0[xX][0-9a-fA-F]+[iu]?/.exec(source.slice(at)) ??
        /^(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?:[eE][+-]?[0-9]+)?[iufh]?/.exec(
          source.slice(at),
        ))![0];
      tokens.push({ kind: "number", text, at });
      at += text.length;
    } else {
      const text = symbols.find((symbol) => source.startsWith(symbol, at)) ?? char;
      tokens.push({ kind: "symbol", text, at });
      at += text.length;
    }
  }
  tokens.push({ kind: "end", text: "", at });
  return tokens;
}

// A `<` after one of these names opens a template list, not a comparison.
const generic = /^(vec[234]|mat[234]x[234]|array|ptr|atomic|bitcast|texture_\w+|binding_array)$/;

const precedence: Readonly<Record<string, number>> = {
  "||": 1, "&&": 2, "|": 3, "^": 4, "&": 5, "==": 6, "!=": 6, "<": 7, ">": 7, "<=": 7, ">=": 7,
  "<<": 8, ">>": 8, "+": 9, "-": 9, "*": 10, "/": 10, "%": 10,
}; // prettier-ignore

export function parse(source: string): Module {
  const tokens = tokenize(source);
  let position = 0;
  const peek = (offset = 0) => tokens[Math.min(position + offset, tokens.length - 1)]!;
  const fail = (what: string): never => {
    const token = peek();
    const line = source.slice(0, token.at).split("\n").length;
    throw new UnsupportedWgsl(`WGSL line ${line}: ${what}, found "${token.text}"`);
  };
  const is = (text: string) => peek().kind !== "number" && peek().text === text;
  const take = (text: string) => (is(text) ? (position++, true) : false);
  const expect = (text: string) => void (take(text) || fail(`expected "${text}"`));
  const name = () => {
    const token = peek();
    if (token.kind !== "name") fail("expected a name");
    position++;
    return token.text;
  };

  const attributes = (): Attribute[] => {
    const list: Attribute[] = [];
    while (take("@")) {
      const attribute = name();
      const args: string[] = [];
      if (take("(")) {
        while (!take(")")) {
          args.push(peek().text);
          position++;
          take(",");
        }
      }
      list.push({ name: attribute, args });
    }
    return list;
  };

  const templateArgs = (): (Type | string)[] => {
    const args: (Type | string)[] = [];
    expect("<");
    while (!take(">")) {
      if (peek().kind === "number") args.push(tokens[position++]!.text.replace(/[iu]$/, ""));
      else args.push(type());
      take(",");
    }
    return args;
  };
  const type = (): Type => {
    const typeName = name();
    return { name: typeName, args: is("<") ? templateArgs() : [] };
  };

  const primary = (): Expr => {
    const token = peek();
    if (token.kind === "number") {
      position++;
      const hex = /^0[xX]/.test(token.text);
      const suffix =
        /[iufh]$/.test(token.text) && !(hex && /f$/i.test(token.text)) ? token.text.at(-1)! : "";
      const text = suffix ? token.text.slice(0, -1) : token.text;
      if (suffix === "f" || suffix === "h" || (!hex && /[.eE]/.test(text)))
        return { kind: "float", text, suffix: suffix as "" | "f" | "h" };
      return { kind: "int", text, suffix: suffix as "" | "i" | "u" };
    }
    if (take("(")) {
      const inner = expression();
      expect(")");
      return { kind: "paren", inner };
    }
    if (token.kind !== "name") fail("expected an expression");
    if (take("true")) return { kind: "bool", value: true };
    if (take("false")) return { kind: "bool", value: false };
    position++;
    const args = generic.test(token.text) && is("<") ? templateArgs() : [];
    if (take("(")) {
      const values: Expr[] = [];
      while (!take(")")) {
        values.push(expression());
        if (!is(")")) expect(",");
      }
      return { kind: "call", callee: { name: token.text, args }, args: values };
    }
    if (args.length) fail("expected a call after a template");
    return { kind: "name", name: token.text };
  };
  const postfix = (): Expr => {
    let value = primary();
    for (;;) {
      if (take(".")) value = { kind: "member", object: value, member: name() };
      else if (take("[")) {
        value = { kind: "index", object: value, index: expression() };
        expect("]");
      } else return value;
    }
  };
  const unary = (): Expr => {
    for (const op of ["-", "!", "~", "*", "&"])
      if (is(op)) {
        position++;
        return { kind: "unary", op, operand: unary() };
      }
    return postfix();
  };
  const binary = (minimum: number): Expr => {
    let left = unary();
    for (;;) {
      const op = peek();
      const level = op.kind === "symbol" ? precedence[op.text] : undefined;
      if (level === undefined || level < minimum) return left;
      position++;
      left = { kind: "binary", op: op.text, left, right: binary(level + 1) };
    }
  };
  function expression(): Expr {
    return binary(1);
  }

  const block = (): Statement[] => {
    expect("{");
    const body: Statement[] = [];
    while (!take("}")) {
      const next = statement();
      if (next) body.push(next);
    }
    return body;
  };
  const declaration = (): Statement => {
    const storage = name() as "var" | "let" | "const";
    if (is("<")) fail("a local variable with an address space");
    const declared = name();
    const declaredType = take(":") ? type() : undefined;
    const init = take("=") ? expression() : undefined;
    return {
      kind: "declare",
      storage,
      name: declared,
      ...(declaredType && { type: declaredType }),
      ...(init && { init }),
    };
  };
  // A statement without its semicolon: also the init and update of a for loop.
  const simple = (): Statement => {
    if (is("var") || is("let") || is("const")) return declaration();
    if (is("_") && peek(1).text === "=") {
      position += 2;
      return { kind: "discardValue", value: expression() };
    }
    const target = unary();
    if (take("++")) return { kind: "step", op: "++", target };
    if (take("--")) return { kind: "step", op: "--", target };
    const op = peek().text;
    if (/^(=|[-+*/%&|^]=|<<=|>>=)$/.test(op) && peek().kind === "symbol") {
      position++;
      return { kind: "assign", op, target, value: expression() };
    }
    if (target.kind !== "call") fail("expected a statement");
    return { kind: "call", call: target };
  };
  function statement(): Statement | undefined {
    if (take(";")) return undefined;
    const attrs = attributes();
    if (attrs.length) fail(`statement attribute @${attrs[0]!.name}`);
    if (is("{")) return { kind: "block", body: block() };
    if (take("if")) {
      const test = expression();
      const accept = block();
      if (!take("else")) return { kind: "if", test, accept };
      const otherwise = is("if") ? [statement()!] : block();
      return { kind: "if", test, accept, otherwise };
    }
    if (take("for")) {
      expect("(");
      const init = is(";") ? undefined : simple();
      expect(";");
      const test = is(";") ? undefined : expression();
      expect(";");
      const update = is(")") ? undefined : simple();
      expect(")");
      const body = block();
      return {
        kind: "for",
        ...(init && { init }),
        ...(test && { test }),
        ...(update && { update }),
        body,
      };
    }
    if (take("while")) return { kind: "while", test: expression(), body: block() };
    if (take("loop")) {
      expect("{");
      const body: Statement[] = [];
      let continuing: Statement[] | undefined;
      let breakIf: Expr | undefined;
      while (!take("}")) {
        if (take("continuing")) {
          expect("{");
          continuing = [];
          while (!take("}")) {
            if (is("break") && peek(1).text === "if") {
              position += 2;
              breakIf = expression();
              expect(";");
            } else {
              const next = statement();
              if (next) continuing.push(next);
            }
          }
        } else {
          const next = statement();
          if (next) body.push(next);
        }
      }
      return { kind: "loop", body, ...(continuing && { continuing }), ...(breakIf && { breakIf }) };
    }
    if (take("switch")) {
      const value = expression();
      expect("{");
      const cases: { selectors: (Expr | undefined)[]; body: Statement[] }[] = [];
      while (!take("}")) {
        const selectors: (Expr | undefined)[] = [];
        if (take("default")) selectors.push(undefined);
        else {
          expect("case");
          do selectors.push(take("default") ? undefined : expression());
          while (take(","));
        }
        take(":");
        cases.push({ selectors, body: block() });
      }
      return { kind: "switch", value, cases };
    }
    let result: Statement;
    if (take("break")) result = { kind: "break" };
    else if (take("continue")) result = { kind: "continue" };
    else if (take("discard")) result = { kind: "discard" };
    else if (take("return"))
      result = is(";") ? { kind: "return" } : { kind: "return", value: expression() };
    else result = simple();
    expect(";");
    return result;
  }

  const structs: Struct[] = [];
  const globals: Global[] = [];
  const functions: Fn[] = [];
  const order: string[] = [];
  while (peek().kind !== "end") {
    if (take(";")) continue;
    if (is("diagnostic") || is("enable") || is("requires")) {
      const directive = name();
      const text: string[] = [];
      while (!take(";")) text.push(tokens[position++]!.text);
      // three.js turns this warning off. It does not change what a shader computes.
      if (directive !== "diagnostic" || text.join("") !== "(off,derivative_uniformity)")
        fail(`directive ${directive} ${text.join(" ")}`);
      continue;
    }
    const attrs = attributes();
    if (take("struct")) {
      const structName = name();
      expect("{");
      const members: Member[] = [];
      while (!take("}")) {
        const memberAttributes = attributes();
        const member = name();
        expect(":");
        members.push({ name: member, type: type(), attributes: memberAttributes });
        take(",");
      }
      structs.push({ name: structName, members });
      order.push(structName);
    } else if (is("var") || is("const")) {
      const storage = name() as "var" | "const";
      let space = "";
      let access = "";
      if (storage === "var" && take("<")) {
        space = name();
        if (take(",")) access = name();
        expect(">");
      }
      const globalName = name();
      const globalType = take(":") ? type() : undefined;
      const init = take("=") ? expression() : undefined;
      expect(";");
      globals.push({
        storage,
        name: globalName,
        space,
        access,
        ...(globalType && { type: globalType }),
        ...(init && { init }),
        attributes: attrs,
      });
      order.push(globalName);
    } else if (take("fn")) {
      const fnName = name();
      expect("(");
      const parameters: Parameter[] = [];
      while (!take(")")) {
        const parameterAttributes = attributes();
        const parameter = name();
        expect(":");
        parameters.push({ name: parameter, type: type(), attributes: parameterAttributes });
        take(",");
      }
      let result: Type | undefined;
      let resultAttributes: Attribute[] = [];
      if (take("->")) {
        resultAttributes = attributes();
        result = type();
      }
      functions.push({
        name: fnName,
        attributes: attrs,
        parameters,
        ...(result && { result }),
        resultAttributes,
        body: block(),
      });
      order.push(fnName);
    } else fail("expected a declaration");
  }
  return { structs, globals, functions, order };
}
