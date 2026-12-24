// Emits Metal Shading Language for a parsed WGSL module.
//
// The output replaces the Metal library that naga makes for the same module
// in a native build, so its interface must be the one the pipeline was made
// for: the entry point's name, the buffer, texture and sampler slots, the
// layout of every buffer, and the same checks on indexes, loops and integer
// division. The slots come from the caller, who reads them from the recorded
// library. Everything this file does not know throws UnsupportedWgsl.
import { UnsupportedWgsl } from "./refuse.ts";
import type { Expr, Fn, Global, Module, Statement, Struct, Type as SourceType } from "./parse.ts";

export type Scalar = "f32" | "i32" | "u32" | "bool" | "int" | "float";
export type Type =
  | { readonly kind: "scalar"; readonly scalar: Scalar }
  | { readonly kind: "vector"; readonly size: number; readonly scalar: Scalar }
  | { readonly kind: "matrix"; readonly columns: number; readonly rows: number }
  | { readonly kind: "array"; readonly of: Type; readonly length: number }
  | { readonly kind: "struct"; readonly name: string }
  | { readonly kind: "texture"; readonly shape: string; readonly sampled: Scalar }
  | { readonly kind: "sampler" }
  | { readonly kind: "pointer"; readonly to: Type }
  | { readonly kind: "void" };

export interface Slots {
  /** The name naga gave the entry point, such as main_. */
  readonly entry: string;
  /** Slot of each buffer, texture and sampler, by its WGSL name. */
  readonly buffers: Readonly<Record<string, number>>;
  readonly textures: Readonly<Record<string, number>>;
  readonly samplers: Readonly<Record<string, number>>;
}

const refuse = (what: string): never => {
  throw new UnsupportedWgsl(what);
};
const scalar = (name: Scalar): Type => ({ kind: "scalar", scalar: name });
const vector = (size: number, name: Scalar): Type => ({ kind: "vector", size, scalar: name });
const F32 = scalar("f32");
const BOOL = scalar("bool");
const isAbstract = (name: Scalar | undefined) => name === "int" || name === "float";
const isInteger = (name: Scalar | undefined) => name === "i32" || name === "u32" || name === "int";

/** The component type of a scalar, vector or matrix. */
function component(type: Type): Scalar | undefined {
  if (type.kind === "scalar" || type.kind === "vector") return type.scalar;
  return type.kind === "matrix" ? "f32" : undefined;
}
function withScalar(type: Type, name: Scalar): Type {
  if (type.kind === "scalar") return scalar(name);
  if (type.kind === "vector") return vector(type.size, name);
  return type;
}
function same(a: Type, b: Type): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
/** The concrete scalar that two operands agree on, or the abstract one when both are literals. */
function unify(what: string, ...names: (Scalar | undefined)[]): Scalar {
  let found: Scalar | undefined;
  for (const name of names) {
    if (name === undefined) return refuse(`${what}: an operand is not a number`);
    if (found === undefined || (isAbstract(found) && !isAbstract(name))) found = name;
    else if (isAbstract(name)) {
      if (found === "int" && name === "float") found = "float";
    } else if (found !== name) return refuse(`${what}: ${found} and ${name} do not match`);
  }
  if (found === "float" && names.some((name) => name === "i32" || name === "u32"))
    return refuse(`${what}: a float literal with an integer`);
  return found ?? refuse(`${what}: no operands`);
}
const concrete = (name: Scalar, want?: Scalar): Scalar =>
  !isAbstract(name) ? name : want && !isAbstract(want) ? want : name === "int" ? "i32" : "f32";

const mslScalar: Readonly<Record<string, string>> = {
  f32: "float",
  i32: "int",
  u32: "uint",
  bool: "bool",
};

// Builtins whose result has the type of their arguments, with Metal's name.
const sameType: Readonly<Record<string, string>> = {
  abs: "abs", acos: "acos", asin: "asin", atan: "atan", atan2: "atan2", ceil: "ceil",
  clamp: "clamp", cos: "cos", cosh: "cosh", exp: "exp", exp2: "exp2", floor: "floor",
  fract: "fract", inverseSqrt: "rsqrt", log: "log", log2: "log2", max: "max", min: "min",
  normalize: "normalize", pow: "pow", reflect: "reflect", round: "rint", saturate: "saturate",
  sign: "sign", sin: "sin", sinh: "sinh", sqrt: "sqrt", tan: "tan", tanh: "tanh", trunc: "trunc",
  dpdx: "dfdx", dpdy: "dfdy", fwidth: "fwidth", dpdxFine: "dfdx", dpdyFine: "dfdy",
  dpdxCoarse: "dfdx", dpdyCoarse: "dfdy", cross: "cross", fma: "fma",
}; // prettier-ignore
const floatOnly = new Set(
  Object.keys(sameType).filter((name) => !/^(abs|clamp|max|min|sign)$/.test(name)),
);

interface Layout {
  readonly size: number;
  readonly align: number;
}

export function emitMsl(
  source: Module,
  stage: "fragment",
  slots: Slots,
  entryPoint?: string,
): string {
  // The other entry points of the module are not part of this library.
  const isEntry = (fn: Fn) =>
    fn.attributes.some((attribute) => /^(vertex|fragment|compute)$/.test(attribute.name));
  const chosen = source.functions.filter(
    (fn) =>
      fn.attributes.some((attribute) => attribute.name === stage) &&
      (entryPoint === undefined || fn.name === entryPoint),
  );
  const module: Module = {
    ...source,
    functions: source.functions.filter((fn) => !isEntry(fn) || fn === chosen[0]),
  };
  const structs = new Map<string, Struct>(module.structs.map((struct) => [struct.name, struct]));
  const globals = new Map<string, Global>(module.globals.map((global) => [global.name, global]));
  const functions = new Map<string, Fn>(module.functions.map((fn) => [fn.name, fn]));
  const id = (name: string) => name + "_";
  const helpers = new Set<string>();
  const arrays = new Map<string, string>();
  let counter = 0;

  // --- types ---------------------------------------------------------------------------------
  const resolve = (source: SourceType): Type => {
    const { name, args } = source;
    const short = /^vec([234])([fiu])$/.exec(name);
    if (short)
      return vector(+short[1]!, ({ f: "f32", i: "i32", u: "u32" } as const)[short[2] as "f"]);
    const matrixShort = /^mat([234])x([234])f$/.exec(name);
    if (matrixShort) return { kind: "matrix", columns: +matrixShort[1]!, rows: +matrixShort[2]! };
    if (name === "f32" || name === "i32" || name === "u32" || name === "bool") return scalar(name);
    const inner = (index: number): Type => {
      const arg = args[index];
      return arg === undefined || typeof arg === "string"
        ? refuse(`type ${name} needs a type argument`)
        : resolve(arg);
    };
    const vec = /^vec([234])$/.exec(name);
    if (vec) {
      const of = inner(0);
      return of.kind === "scalar" ? vector(+vec[1]!, of.scalar) : refuse(`a vector of ${of.kind}`);
    }
    const matrix = /^mat([234])x([234])$/.exec(name);
    if (matrix) {
      if (!same(inner(0), F32)) refuse("a matrix that is not f32");
      return { kind: "matrix", columns: +matrix[1]!, rows: +matrix[2]! };
    }
    if (name === "array") {
      const length = args[1];
      if (typeof length !== "string" || !/^\d+$/.test(length))
        return refuse("an array without a fixed length");
      return { kind: "array", of: inner(0), length: +length };
    }
    if (name === "ptr") {
      if (typeof args[0] === "string" || args[0]?.name !== "function")
        refuse("a pointer outside a function");
      return { kind: "pointer", to: inner(1) };
    }
    if (name === "sampler") return { kind: "sampler" };
    if (name === "texture_2d" || name === "texture_cube") {
      if (!same(inner(0), F32)) refuse(`${name} that is not f32`);
      return { kind: "texture", shape: name.slice(8), sampled: "f32" };
    }
    if (structs.has(name) && !args.length) return { kind: "struct", name };
    return refuse(`type ${name}`);
  };
  const mslType = (type: Type): string => {
    switch (type.kind) {
      case "scalar":
        return mslScalar[concrete(type.scalar)]!;
      case "vector":
        return `metal::${mslScalar[concrete(type.scalar)]}${type.size}`;
      case "matrix":
        return `metal::float${type.columns}x${type.rows}`;
      case "struct":
        return id(type.name);
      case "array": {
        const key = JSON.stringify(type);
        let name = arrays.get(key);
        if (!name) {
          const element = mslType(type.of);
          name = `hylo_array${arrays.size}`;
          arrays.set(key, name);
          arrayDeclarations.push(`struct ${name} {\n    ${element} inner[${type.length}];\n};`);
        }
        return name;
      }
      case "texture":
        return `metal::texture${type.shape === "cube" ? "cube" : "2d"}<float, metal::access::sample>`;
      case "sampler":
        return "metal::sampler";
      case "pointer":
        return mslType(type.to) + "&";
      case "void":
        return "void";
    }
  };
  const arrayDeclarations: string[] = [];

  // WGSL's layout of a value inside a buffer.
  const layout = (type: Type): Layout => {
    switch (type.kind) {
      case "scalar":
        return type.scalar === "bool" ? refuse("a bool in a buffer") : { size: 4, align: 4 };
      case "vector":
        return { size: 4 * type.size, align: type.size === 2 ? 8 : 16 };
      case "matrix": {
        const column = layout(vector(type.rows, "f32"));
        const stride = Math.ceil(column.size / column.align) * column.align;
        return { size: stride * type.columns, align: column.align };
      }
      case "array": {
        const element = layout(type.of);
        const stride = Math.ceil(element.size / element.align) * element.align;
        return { size: stride * type.length, align: element.align };
      }
      case "struct": {
        let offset = 0;
        let align = 1;
        for (const member of structs.get(type.name)!.members) {
          if (
            member.attributes.some(
              (attribute) => attribute.name === "size" || attribute.name === "align",
            )
          )
            refuse("a struct member with @size or @align");
          const inner = layout(resolve(member.type));
          offset = Math.ceil(offset / inner.align) * inner.align + inner.size;
          align = Math.max(align, inner.align);
        }
        return { size: Math.ceil(offset / align) * align, align };
      }
      default:
        return refuse(`a ${type.kind} in a buffer`);
    }
  };
  // Members that are stored as three packed floats: struct name, then member name.
  const packed = new Set<string>();
  const usedInBuffer = new Set<string>();
  const markBuffer = (type: Type): void => {
    if (type.kind === "array") markBuffer(type.of);
    if (type.kind !== "struct" || usedInBuffer.has(type.name)) return;
    usedInBuffer.add(type.name);
    for (const member of structs.get(type.name)!.members) markBuffer(resolve(member.type));
  };
  for (const global of module.globals)
    if (global.space === "uniform" || global.space === "storage") markBuffer(resolve(global.type!));

  const declareStruct = (struct: Struct): string => {
    const lines: string[] = [];
    const inBuffer = usedInBuffer.has(struct.name);
    let offset = 0;
    let pads = 0;
    const whole = inBuffer ? layout({ kind: "struct", name: struct.name }).size : 0;
    struct.members.forEach((member, index) => {
      const type = resolve(member.type);
      let text = mslType(type);
      if (inBuffer) {
        const { size, align } = layout(type);
        const start = Math.ceil(offset / align) * align;
        if (start > offset) lines.push(`    char hylo_pad${pads++}[${start - offset}];`);
        offset = start + size;
        const following = struct.members[index + 1];
        const next = following
          ? Math.ceil(offset / layout(resolve(following.type)).align) *
            layout(resolve(following.type)).align
          : whole;
        if (type.kind === "vector" && type.size === 3) {
          // Metal's float3 takes 16 bytes and WGSL's takes 12. Use the packed
          // one only when the next member sits in the last four bytes, so the
          // shader loads the value the same way as naga's does.
          if (next - start >= 16) offset = start + 16;
          else {
            text = `metal::packed_${mslScalar[type.scalar]}3`;
            packed.add(`${struct.name}.${member.name}`);
          }
        } else if (type.kind === "array" && type.of.kind === "vector" && type.of.size === 3) {
          // Elements are 16 bytes apart in both languages.
        } else if (type.kind === "matrix" && type.rows === 3) {
          // Columns are 16 bytes apart in both languages.
        } else if (type.kind === "array" && layout(type.of).size % layout(type.of).align !== 0) {
          refuse("an array whose elements need padding");
        }
      }
      lines.push(`    ${text} ${id(member.name)};`);
    });
    if (whole > offset) lines.push(`    char hylo_pad${pads++}[${whole - offset}];`);
    return `struct ${id(struct.name)} {\n${lines.join("\n")}\n};`;
  };

  // --- which globals each function needs ------------------------------------------------------
  // Metal has no module variables, so the entry point owns them and passes them down.
  const needs = new Map<string, Set<string>>();
  const direct = (fn: Fn): { globals: Set<string>; calls: Set<string> } => {
    const used = new Set<string>();
    const calls = new Set<string>();
    const scopes: Set<string>[] = [new Set(fn.parameters.map((parameter) => parameter.name))];
    const local = (name: string) => scopes.some((scope) => scope.has(name));
    const expr = (node: Expr | undefined): void => {
      if (!node) return;
      switch (node.kind) {
        case "name":
          if (!local(node.name) && globals.has(node.name)) used.add(node.name);
          break;
        case "call":
          if (functions.has(node.callee.name)) calls.add(node.callee.name);
          node.args.forEach(expr);
          break;
        case "member":
          expr(node.object);
          break;
        case "index":
          expr(node.object);
          expr(node.index);
          break;
        case "unary":
          expr(node.operand);
          break;
        case "binary":
          expr(node.left);
          expr(node.right);
          break;
        case "paren":
          expr(node.inner);
          break;
        default:
      }
    };
    const body = (list: readonly Statement[] | undefined): void => {
      if (!list) return;
      scopes.push(new Set());
      list.forEach(statement);
      scopes.pop();
    };
    const statement = (node: Statement | undefined): void => {
      if (!node) return;
      switch (node.kind) {
        case "declare":
          expr(node.init);
          scopes.at(-1)!.add(node.name);
          break;
        case "assign":
          expr(node.target);
          expr(node.value);
          break;
        case "discardValue":
          expr(node.value);
          break;
        case "step":
          expr(node.target);
          break;
        case "call":
          expr(node.call);
          break;
        case "if":
          expr(node.test);
          body(node.accept);
          body(node.otherwise);
          break;
        case "for":
          scopes.push(new Set());
          statement(node.init);
          expr(node.test);
          statement(node.update);
          body(node.body);
          scopes.pop();
          break;
        case "while":
          expr(node.test);
          body(node.body);
          break;
        case "loop":
          scopes.push(new Set());
          node.body.forEach(statement);
          node.continuing?.forEach(statement);
          expr(node.breakIf);
          scopes.pop();
          break;
        case "switch":
          expr(node.value);
          for (const item of node.cases) {
            item.selectors.forEach(expr);
            body(item.body);
          }
          break;
        case "block":
          body(node.body);
          break;
        case "return":
          expr(node.value);
          break;
        default:
      }
    };
    body(fn.body);
    return { globals: used, calls };
  };
  const directs = new Map(module.functions.map((fn) => [fn.name, direct(fn)]));
  const need = (name: string, path: readonly string[] = []): Set<string> => {
    const known = needs.get(name);
    if (known) return known;
    if (path.includes(name)) return refuse("a recursive function");
    const { globals: used, calls } = directs.get(name)!;
    const all = new Set(used);
    for (const call of calls) for (const global of need(call, [...path, name])) all.add(global);
    // Keep the module's order, so every signature lists them the same way.
    const ordered = new Set(
      module.globals.map((global) => global.name).filter((global) => all.has(global)),
    );
    needs.set(name, ordered);
    return ordered;
  };
  const passed = (name: string) =>
    [...need(name)].filter((global) => globals.get(global)!.storage === "var");

  const globalType = (global: Global): Type =>
    global.type ? resolve(global.type) : refuse(`global ${global.name} without a type`);

  // --- expressions ----------------------------------------------------------------------------
  let scopes: Map<string, Type>[] = [];
  // Names declared with `var` in each scope. The others are values.
  const variables = new WeakMap<Map<string, Type>, Set<string>>();
  let returns: Type = { kind: "void" };
  // Lines to put before the statement being emitted, while inside a function.
  let pending: string[] | undefined;
  const isVariable = (name: string): boolean => {
    for (let index = scopes.length - 1; index >= 0; index--)
      if (scopes[index]!.has(name))
        return (
          !!variables.get(scopes[index]!)?.has(name) || scopes[index]!.get(name)!.kind === "pointer"
        );
    return globals.get(name)?.storage === "var";
  };
  // An expression that names memory: a variable, or a member, element or
  // single component of one. naga loads each into a value before the statement
  // that reads it, and Metal's results depend on that shape under fast math,
  // so this compiler loads them the same way.
  const isReference = (node: Expr): boolean => {
    switch (node.kind) {
      case "name": {
        const kind = typeOf(node).kind;
        return isVariable(node.name) && kind !== "texture" && kind !== "sampler";
      }
      case "member": {
        const object = typeOf(node.object);
        return isReference(node.object) && (object.kind === "struct" || node.member.length === 1);
      }
      case "index":
        return isReference(node.object);
      case "paren":
        return isReference(node.inner);
      case "unary":
        return node.op === "*" && isReference(node.operand);
      default:
        return false;
    }
  };
  const reference = (node: Expr): string => {
    switch (node.kind) {
      case "name":
        return id(node.name);
      case "member": {
        const object = typeOf(node.object);
        return `${reference(node.object)}.${object.kind === "struct" ? id(node.member) : node.member}`;
      }
      case "index":
        return indexed(reference(node.object), typeOf(node.object), node.index);
      case "paren":
        return reference(node.inner);
      case "unary":
        if (node.op === "*" || node.op === "&") return reference(node.operand);
        return refuse("an assignment to a value");
      default:
        return refuse("an assignment to a value");
    }
  };
  const indexed = (text: string, object: Type, index: Expr): string => {
    const base = text + (object.kind === "array" ? ".inner" : "");
    const length =
      object.kind === "array"
        ? object.length
        : object.kind === "vector"
          ? object.size
          : (object as { columns: number }).columns;
    if (index.kind === "int") {
      if (Number(index.text) >= length) refuse("an index past the end");
      return `${base}[${index.text}]`;
    }
    // A computed index is held inside the value, as naga does for wgpu.
    return `${base}[metal::min(unsigned(${emit(index, "i32")}), ${length - 1}u)]`;
  };
  const hoist = (type: Type, text: string): string => {
    if (!pending) return text;
    const name = `hylo_e${counter++}`;
    pending.push(`${mslType(type)} ${name} = ${text};`);
    return name;
  };
  const types = new WeakMap<Expr, Type>();
  const lookup = (name: string): Type => {
    for (let index = scopes.length - 1; index >= 0; index--) {
      const found = scopes[index]!.get(name);
      if (found) return found;
    }
    const global = globals.get(name);
    if (!global) return refuse(`unknown name ${name}`);
    if (global.storage === "const" && !global.type) return typeOf(global.init!);
    return globalType(global);
  };
  const value = (type: Type): Type => (type.kind === "pointer" ? type.to : type);

  const constructed = (callee: SourceType, args: readonly Expr[]): Type | undefined => {
    const { name } = callee;
    const bare = callee.args.length === 0;
    if (bare && /^vec[234]$/.test(name)) {
      const found = unify(name, ...args.map((arg) => component(typeOf(arg))));
      return vector(+name[3]!, found);
    }
    if (bare && /^mat[234]x[234]$/.test(name))
      return { kind: "matrix", columns: +name[3]!, rows: +name[5]! };
    if (bare && name === "array") {
      // The element type is that of the elements, which must agree.
      const first = typeOf(args[0] ?? refuse("an empty array"));
      const found = component(first);
      const of = found
        ? withScalar(first, concrete(unify("array", ...args.map((arg) => component(typeOf(arg))))))
        : first;
      if (args.some((arg) => typeOf(arg).kind !== first.kind)) refuse("an array of mixed elements");
      return { kind: "array", of, length: args.length };
    }
    if (
      /^(f32|i32|u32|bool|vec[234][fiu]?|mat[234]x[234]f?|array)$/.test(name) ||
      structs.has(name)
    )
      return resolve(callee);
    return undefined;
  };

  function typeOf(node: Expr): Type {
    const known = types.get(node);
    if (known) return known;
    const found = computeType(node);
    types.set(node, found);
    return found;
  }
  function computeType(node: Expr): Type {
    switch (node.kind) {
      case "int":
        return scalar(node.suffix === "u" ? "u32" : node.suffix === "i" ? "i32" : "int");
      case "float":
        return node.suffix === "h"
          ? refuse("an f16 literal")
          : scalar(node.suffix === "f" ? "f32" : "float");
      case "bool":
        return BOOL;
      case "name":
        return value(lookup(node.name));
      case "paren":
        return typeOf(node.inner);
      case "unary": {
        const operand = typeOf(node.operand);
        if (node.op === "&") return { kind: "pointer", to: operand };
        if (node.op === "*") return operand;
        return operand;
      }
      case "member": {
        const object = typeOf(node.object);
        if (object.kind === "struct") {
          const member = structs
            .get(object.name)!
            .members.find((item) => item.name === node.member);
          return member
            ? resolve(member.type)
            : refuse(`no member ${node.member} in ${object.name}`);
        }
        if (object.kind === "vector" && /^([xyzw]{1,4}|[rgba]{1,4})$/.test(node.member)) {
          if ([...node.member].some((letter) => "xyzwrgba".indexOf(letter) % 4 >= object.size))
            refuse(`swizzle ${node.member} of a vec${object.size}`);
          return node.member.length === 1
            ? scalar(object.scalar)
            : vector(node.member.length, object.scalar);
        }
        return refuse(`member ${node.member} of a ${object.kind}`);
      }
      case "index": {
        const object = typeOf(node.object);
        if (!isInteger(component(typeOf(node.index)))) refuse("an index that is not an integer");
        if (object.kind === "vector") return scalar(object.scalar);
        if (object.kind === "matrix") return vector(object.rows, "f32");
        if (object.kind === "array") return object.of;
        return refuse(`an index into a ${object.kind}`);
      }
      case "binary": {
        const left = typeOf(node.left);
        const right = typeOf(node.right);
        const { op } = node;
        if (op === "&&" || op === "||") {
          if (!same(left, BOOL) || !same(right, BOOL)) refuse(`${op} on values that are not bool`);
          return BOOL;
        }
        if (op === "<<" || op === ">>") {
          if (!isInteger(component(left)) || !isInteger(component(right)))
            refuse("a shift of a non-integer");
          return left;
        }
        if (left.kind === "matrix" || right.kind === "matrix") {
          if (left.kind === "matrix" && right.kind === "matrix") {
            if (op === "*")
              return left.columns === right.rows
                ? { kind: "matrix", columns: right.columns, rows: left.rows }
                : refuse("matrix sizes");
            return (op === "+" || op === "-") && same(left, right) ? left : refuse(`matrix ${op}`);
          }
          if (op !== "*") return refuse(`matrix ${op}`);
          const other = left.kind === "matrix" ? right : left;
          const matrix =
            left.kind === "matrix" ? left : (right as Extract<Type, { kind: "matrix" }>);
          unify("matrix product", component(other), "f32");
          if (other.kind === "scalar") return matrix;
          if (other.kind !== "vector") return refuse("matrix product");
          if (left.kind === "matrix")
            return other.size === matrix.columns
              ? vector(matrix.rows, "f32")
              : refuse("matrix sizes");
          return other.size === matrix.rows
            ? vector(matrix.columns, "f32")
            : refuse("matrix sizes");
        }
        const found = unify(op, component(left), component(right));
        if (left.kind === "vector" && right.kind === "vector" && left.size !== right.size)
          refuse("vector sizes");
        const shape = left.kind === "vector" ? left : right;
        if (shape.kind !== "vector" && shape.kind !== "scalar")
          return refuse(`${op} on a ${shape.kind}`);
        if (/^(==|!=|<|>|<=|>=)$/.test(op)) return withScalar(shape, "bool");
        if (found === "bool" && !/^[&|]$/.test(op)) refuse(`${op} on bool`);
        if (/^[&|^]$/.test(op) && !isInteger(found) && found !== "bool") refuse(`${op} on floats`);
        return withScalar(shape, found);
      }
      case "call":
        return callType(node);
    }
  }
  function callType(node: Extract<Expr, { kind: "call" }>): Type {
    const { name } = node.callee;
    const args = node.args.map(typeOf);
    const made = constructed(node.callee, node.args);
    if (made) return made;
    const fn = functions.get(name);
    if (fn) {
      if (fn.parameters.length !== args.length) refuse(`${name}: wrong number of arguments`);
      return fn.result ? resolve(fn.result) : { kind: "void" };
    }
    const first = args[0] ?? refuse(`${name} without arguments`);
    const numbers = () => unify(name, ...args.map(component));
    const widest = () => args.find((arg) => arg.kind === "vector") ?? first;
    if (name in sameType) {
      const found = numbers();
      if (floatOnly.has(name) && ((isInteger(found) && found !== "int") || found === "bool"))
        refuse(`${name} of integers`);
      if (found === "u32" || found === "i32") {
        if (name === "sign" || name === "abs") refuse(`${name} of integers`);
      }
      return withScalar(widest(), floatOnly.has(name) && found === "int" ? "float" : found);
    }
    switch (name) {
      case "mix":
      case "smoothstep":
      case "step":
      case "faceForward":
      case "refract":
        unify(name, ...args.map(component), "f32");
        return withScalar(widest(), "f32");
      case "dot":
      case "length":
      case "distance":
        unify(name, ...args.map(component), "f32");
        return F32;
      case "all":
      case "any":
        return BOOL;
      case "select":
        return withScalar(
          args[2]!.kind === "vector" ? args[2]! : widest(),
          unify(name, component(args[0]!), component(args[1]!)),
        );
      case "transpose":
        return first.kind === "matrix"
          ? { kind: "matrix", columns: first.rows, rows: first.columns }
          : refuse("transpose of a non-matrix");
      case "determinant":
        return F32;
      case "textureSample":
      case "textureSampleGrad":
      case "textureSampleLevel":
      case "textureSampleBias":
        if (first.kind !== "texture" || args[1]?.kind !== "sampler") refuse(`${name} arguments`);
        return vector(4, "f32");
      case "textureDimensions":
        if (first.kind !== "texture" || args.length !== 1) refuse(`${name} with a level`);
        return vector(2, "u32");
      case "textureNumLevels":
        if (first.kind !== "texture") refuse(`${name} arguments`);
        return scalar("u32");
      default:
        return refuse(`function ${name}`);
    }
  }

  const literal = (node: Extract<Expr, { kind: "int" | "float" }>, want: Scalar): string => {
    if (want === "f32") {
      // The nearest f32, written with the fewest digits that give it back.
      const exact = Math.fround(Number(node.text));
      if (!Number.isFinite(exact)) return refuse(`the literal ${node.text}`);
      let text = String(exact);
      for (let digits = 1; digits <= 9; digits++) {
        text = exact.toPrecision(digits);
        if (Math.fround(Number(text)) === exact) break;
      }
      text = String(Number(text));
      if (/e/.test(text)) return text.replace(/^(-?\d+)e/, "$1.0e").replace("e+", "e");
      return /\./.test(text) ? text : `${text}.0`;
    }
    if (node.kind === "float") return refuse("a float literal used as an integer");
    if (want === "u32") return `${node.text}u`;
    return want === "i32" ? node.text : refuse(`a literal used as ${want}`);
  };
  // Signed overflow is undefined in Metal and wraps in WGSL.
  const wrapping = (type: Type, text: string) => `as_type<${mslType(type)}>(${text})`;
  const unsigned = (type: Type, text: string) =>
    `as_type<${mslType(withScalar(type, "u32"))}>(${text})`;
  // The limits naga uses, so a replaced library behaves the same.
  const convert = (to: Type, from: Type, text: string): string => {
    const target = component(to)!;
    const source = concrete(component(from)!);
    if (target === source) return text;
    if (source === "f32" && (target === "i32" || target === "u32")) {
      const limits = target === "i32" ? "-2147483600.0, 2147483500.0" : "0.0, 4294967000.0";
      return `static_cast<${mslType(to)}>(metal::clamp(${text}, ${limits}))`;
    }
    return `static_cast<${mslType(to)}>(${text})`;
  };

  /** Emit an expression. A literal with no type of its own takes `want`. */
  function emit(node: Expr, want?: Scalar): string {
    const type = typeOf(node);
    if (pending && node.kind !== "paren" && isReference(node)) return hoist(type, reference(node));
    switch (node.kind) {
      case "int":
      case "float":
        return literal(node, concrete(component(type)!, want));
      case "bool":
        return String(node.value);
      case "name": {
        const global = !scopes.some((scope) => scope.has(node.name)) && globals.get(node.name);
        if (global && global.storage === "const" && isAbstract(component(type)))
          return emit(global.init!, want);
        return id(node.name);
      }
      case "paren":
        return `(${emit(node.inner, want)})`;
      case "unary": {
        if (node.op === "&") return reference(node.operand);
        if (node.op === "*") return emit(node.operand, want);
        const operand = emit(node.operand, want);
        if (node.op === "-" && concrete(component(type)!, want) === "i32")
          return wrapping(type, `-${unsigned(type, operand)}`);
        return `${node.op}${/^[-!~]/.test(operand) ? `(${operand})` : operand}`;
      }
      case "member": {
        const object = typeOf(node.object);
        const text = emit(node.object);
        if (object.kind === "struct") {
          const access = `${text}.${id(node.member)}`;
          return packed.has(`${object.name}.${node.member}`)
            ? `${mslType(type)}(${access})`
            : access;
        }
        return `${text}.${node.member}`;
      }
      case "index":
        return indexed(emit(node.object), typeOf(node.object), node.index);
      case "binary":
        return binary(node, type, want);
      case "call":
        return call(node, type, want);
    }
  }
  function binary(node: Extract<Expr, { kind: "binary" }>, type: Type, want?: Scalar): string {
    const { op } = node;
    const left = typeOf(node.left);
    const right = typeOf(node.right);
    if (op === "&&" || op === "||") {
      const first = emit(node.left);
      if (!pending) return `${first} ${op} ${emit(node.right)}`;
      // The right side runs only when it decides the result, loads and calls included.
      const outer = pending;
      pending = [];
      const second = emit(node.right);
      const inner = pending;
      pending = outer;
      if (!inner.length) return `${first} ${op} ${second}`;
      const name = `hylo_e${counter++}`;
      pending.push(
        `bool ${name} = ${first};`,
        `if (${op === "&&" ? "" : "!"}${name}) {`,
        ...inner.map((line) => "    " + line),
        `    ${name} = ${second};`,
        "}",
      );
      return name;
    }
    if (op === "<<" || op === ">>")
      return `${emit(node.left, want)} ${op} ${emit(node.right, "u32")}`;
    const found =
      left.kind === "matrix" || right.kind === "matrix"
        ? "f32"
        : concrete(unify(op, component(left), component(right)), want);
    const a = emit(node.left, found);
    const b = emit(node.right, found);
    if (left.kind === "matrix" || right.kind === "matrix") return `${a} ${op} ${b}`;
    const result = withScalar(
      type,
      /^(==|!=|<|>|<=|>=)$/.test(op) ? found : concrete(component(type)!, want),
    );
    if (found === "f32" && op === "%") return `metal::fmod(${a}, ${b})`;
    if ((found === "i32" || found === "u32") && (op === "/" || op === "%")) {
      const operands = withScalar(left.kind === "vector" ? left : right, found);
      const name = `hylo_${op === "/" ? "div" : "mod"}_${found}_${operands.kind === "vector" ? operands.size : 1}`;
      const T = mslType(operands);
      if (!helpers.has(name)) {
        helpers.add(name);
        const one = found === "u32" ? "1u" : "1";
        // Division by zero, and the one signed overflow, give the dividend back.
        const guard =
          found === "u32" ? "rhs == 0u" : "(rhs == 0) | ((lhs == (-2147483647 - 1)) & (rhs == -1))";
        const divisor = `metal::select(rhs, ${T}(${one}), ${guard})`;
        helperDeclarations.push(
          op === "/"
            ? `${T} ${name}(${T} lhs, ${T} rhs) {\n    return lhs / ${divisor};\n}`
            : found === "u32"
              ? `${T} ${name}(${T} lhs, ${T} rhs) {\n    return lhs % ${divisor};\n}`
              : `${T} ${name}(${T} lhs, ${T} rhs) {\n    ${T} divisor = ${divisor};\n    return lhs - (lhs / divisor) * divisor;\n}`,
        );
      }
      return `${name}(${T}(${a}), ${T}(${b}))`;
    }
    if (found === "i32" && /^[-+*]$/.test(op)) {
      const wide = (side: Type, text: string) =>
        unsigned(result, side.kind === result.kind ? text : `${mslType(result)}(${text})`);
      return wrapping(result, `${wide(left, a)} ${op} ${wide(right, b)}`);
    }
    return `${a} ${op} ${b}`;
  }
  const helperDeclarations: string[] = [];

  function call(node: Extract<Expr, { kind: "call" }>, type: Type, want?: Scalar): string {
    const { name } = node.callee;
    const args = node.args;
    const made = constructed(node.callee, args);
    if (made) return construct(made, args, want);
    const fn = functions.get(name);
    if (fn) {
      const values = args.map((arg, index) => {
        const parameter = resolve(fn.parameters[index]!.type);
        const given = typeOf(arg);
        if (
          !same(withScalar(value(parameter), "f32"), withScalar(value(given), "f32")) &&
          value(parameter).kind !== given.kind
        )
          refuse(`${name}: argument ${index} has the wrong type`);
        return emit(arg, component(value(parameter)));
      });
      const text = `${id(name)}(${[...values, ...passed(name).map(id)].join(", ")})`;
      // A call is a statement of its own, in evaluation order, as in naga's output.
      return type.kind === "void" ? text : hoist(type, text);
    }
    const types = args.map(typeOf);
    if (name in sameType) {
      const found = concrete(
        unify(name, ...types.map(component)),
        floatOnly.has(name) ? "f32" : want,
      );
      return `metal::${sameType[name]}(${args.map((arg) => emit(arg, found)).join(", ")})`;
    }
    const floats = () => args.map((arg) => emit(arg, "f32"));
    switch (name) {
      case "mix":
      case "smoothstep":
      case "step":
      case "refract":
      case "dot":
      case "length":
      case "distance":
        return `metal::${name}(${floats().join(", ")})`;
      case "faceForward":
        return `metal::faceforward(${floats().join(", ")})`;
      case "transpose":
      case "determinant":
        return `metal::${name}(${emit(args[0]!)})`;
      case "all":
      case "any":
        return types[0]!.kind === "vector" ? `metal::${name}(${emit(args[0]!)})` : emit(args[0]!);
      case "select": {
        const found = concrete(component(type)!, want);
        const [no, yes] = [emit(args[0]!, found), emit(args[1]!, found)];
        const test = emit(args[2]!);
        if (types[2]!.kind === "vector") {
          const T = mslType(withScalar(type, found));
          return `metal::select(${T}(${no}), ${T}(${yes}), ${test})`;
        }
        return `(${test} ? ${yes} : ${no})`;
      }
      case "textureDimensions": {
        const texture = emit(args[0]!);
        return `metal::uint2(${texture}.get_width(), ${texture}.get_height())`;
      }
      case "textureNumLevels":
        return `${emit(args[0]!)}.get_num_mip_levels()`;
      case "textureSample":
      case "textureSampleGrad":
      case "textureSampleLevel":
      case "textureSampleBias": {
        const texture = types[0] as Extract<Type, { kind: "texture" }>;
        const size = texture.shape === "cube" ? 3 : 2;
        const coordinate = types[2]!;
        if (coordinate.kind !== "vector" || coordinate.size !== size) refuse(`${name} coordinates`);
        const extra = args.length - 3;
        const head = `${emit(args[0]!)}.sample(${emit(args[1]!)}, ${emit(args[2]!, "f32")}`;
        if (name === "textureSample")
          return extra === 0 ? hoist(type, `${head})`) : refuse("textureSample with an offset");
        if (name === "textureSampleGrad") {
          if (extra !== 2) refuse("textureSampleGrad with an offset");
          const gradient = texture.shape === "cube" ? "gradientcube" : "gradient2d";
          return hoist(
            type,
            `${head}, metal::${gradient}(${emit(args[3]!, "f32")}, ${emit(args[4]!, "f32")}))`,
          );
        }
        if (extra !== 1) refuse(`${name} with an offset`);
        return hoist(
          type,
          `${head}, metal::${name === "textureSampleLevel" ? "level" : "bias"}(${emit(args[3]!, "f32")}))`,
        );
      }
      default:
        return refuse(`function ${name}`);
    }
  }
  function construct(type: Type, args: readonly Expr[], want?: Scalar): string {
    const T = mslType(
      type.kind === "vector" || type.kind === "scalar"
        ? withScalar(type, concrete(component(type)!, want))
        : type,
    );
    if (args.length === 0) return `${T} {}`;
    if (type.kind === "struct") {
      const members = structs.get(type.name)!.members;
      if (members.length !== args.length) refuse(`${type.name}: wrong number of members`);
      return `${T} { ${args.map((arg, index) => emit(arg, component(resolve(members[index]!.type)))).join(", ")} }`;
    }
    if (type.kind === "array") {
      if (args.length !== type.length) refuse("an array constructor of the wrong length");
      return `${T} { { ${args.map((arg) => emit(arg, component(type.of))).join(", ")} } }`;
    }
    const target = concrete(component(type)!, want);
    const values = args.map((arg) => {
      const given = typeOf(arg);
      const from = component(given) ?? refuse("a constructor argument that is not a number");
      if (isAbstract(from)) return emit(arg, target);
      const text = emit(arg);
      return from === target ? text : convert(withScalar(given, target), given, text);
    });
    if (type.kind === "scalar") {
      if (typeOf(args[0]!).kind !== "scalar") refuse("a scalar made from a vector");
      const from = component(typeOf(args[0]!))!;
      return isAbstract(from) || from === target ? values[0]! : values[0]!;
    }
    if (type.kind === "matrix") {
      const given = args.map(typeOf);
      if (given.length === 1 && given[0]!.kind === "matrix")
        return refuse("a matrix made from a matrix");
      if (
        given.every((arg) => arg.kind === "vector" && arg.size === type.rows) &&
        given.length === type.columns
      )
        return `${T}(${values.join(", ")})`;
      if (
        given.every((arg) => arg.kind === "scalar") &&
        given.length === type.columns * type.rows
      ) {
        const columns: string[] = [];
        for (let column = 0; column < type.columns; column++)
          columns.push(
            `metal::float${type.rows}(${values.slice(column * type.rows, (column + 1) * type.rows).join(", ")})`,
          );
        return `${T}(${columns.join(", ")})`;
      }
      return refuse("a matrix constructor");
    }
    if (type.kind !== "vector") return refuse(`a ${type.kind} constructor`);
    const parts = args
      .map(typeOf)
      .reduce(
        (sum, arg) => sum + (arg.kind === "vector" ? arg.size : arg.kind === "scalar" ? 1 : NaN),
        0,
      );
    if (!(parts === type.size || (args.length === 1 && parts === 1)))
      refuse("a vector constructor of the wrong size");
    return `${T}(${values.join(", ")})`;
  }

  // --- statements -----------------------------------------------------------------------------
  // What a `return` writes: set by the entry point, which returns a Metal struct.
  let finish: ((text: string | undefined) => string) | undefined;
  const pad = (depth: number) => "    ".repeat(depth);
  const declareLocal = (name: string, type: Type, variable = false) => {
    const scope = scopes.at(-1)!;
    scope.set(name, type);
    if (variable) variables.set(scope, (variables.get(scope) ?? new Set()).add(name));
  };
  /** The loads and calls that the expression just emitted needs first. */
  const flush = (depth: number): string[] =>
    pending ? pending.splice(0).map((line) => pad(depth) + line) : [];
  const block = (list: readonly Statement[], depth: number): string[] => {
    scopes.push(new Map());
    const lines = list.flatMap((item) => statement(item, depth));
    scopes.pop();
    return lines;
  };
  // naga bounds every loop, because Metal may assume that a loop ends.
  const loop = (
    depth: number,
    head: (inner: number) => string[],
    body: readonly Statement[],
    between: (inner: number) => string[],
  ): string[] => {
    const n = counter++;
    const inner = depth + 1;
    const again = between(inner + 1);
    return [
      `${pad(depth)}metal::uint2 hylo_bound${n} = metal::uint2(4294967295u);`,
      ...(again.length ? [`${pad(depth)}bool hylo_first${n} = true;`] : []),
      `${pad(depth)}while(true) {`,
      `${pad(inner)}if (metal::all(hylo_bound${n} == metal::uint2(0u))) { break; }`,
      `${pad(inner)}hylo_bound${n} -= metal::uint2(hylo_bound${n}.y == 0u, 1u);`,
      ...(again.length
        ? [
            `${pad(inner)}if (!hylo_first${n}) {`,
            ...again,
            `${pad(inner)}}`,
            `${pad(inner)}hylo_first${n} = false;`,
          ]
        : []),
      ...head(inner),
      ...block(body, inner),
      `${pad(depth)}}`,
    ];
  };
  function statement(node: Statement, depth: number): string[] {
    const lines = statementLines(node, depth);
    if (pending?.length) throw new Error("a load was emitted outside its statement");
    return lines;
  }
  function statementLines(node: Statement, depth: number): string[] {
    const p = pad(depth);
    switch (node.kind) {
      case "declare": {
        const declared = node.type && resolve(node.type);
        const given = node.init && typeOf(node.init);
        let type = declared ?? given ?? refuse(`${node.name} has no type`);
        if (type.kind === "scalar" || type.kind === "vector")
          type = withScalar(type, concrete(type.scalar));
        if (declared && given && value(declared).kind !== given.kind)
          refuse(`${node.name}: initializer of another type`);
        if (type.kind === "pointer") {
          const line = `${p}${mslType(type)} ${id(node.name)} = ${reference(node.init!)};`;
          declareLocal(node.name, type);
          return [...flush(depth), line];
        }
        if (type.kind === "texture" || type.kind === "sampler" || type.kind === "void")
          refuse(`a local ${type.kind}`);
        const init = node.init ? emit(node.init, component(type)) : "{}";
        declareLocal(node.name, type, node.storage === "var");
        return [...flush(depth), `${p}${mslType(type)} ${id(node.name)} = ${init};`];
      }
      case "assign": {
        const target = typeOf(node.target);
        const given = typeOf(node.value);
        if (node.op === "=") {
          if (target.kind !== given.kind && !(target.kind === "pointer"))
            refuse("an assignment of another type");
          const text = emit(node.value, component(target));
          const line = `${p}${reference(node.target)} = ${text};`;
          return [...flush(depth), line];
        }
        // a op= b is a = a op b, with the same integer rules.
        const combined: Expr = {
          kind: "binary",
          op: node.op.slice(0, -1),
          left: node.target,
          right: { kind: "paren", inner: node.value },
        };
        const text = emit(combined, component(target));
        const line = `${p}${reference(node.target)} = ${text};`;
        return [...flush(depth), line];
      }
      case "step": {
        const target = typeOf(node.target);
        const one: Expr = { kind: "int", text: "1", suffix: "" };
        const combined: Expr = { kind: "binary", op: node.op[0]!, left: node.target, right: one };
        const text = emit(combined, component(target));
        const line = `${p}${reference(node.target)} = ${text};`;
        return [...flush(depth), line];
      }
      case "discardValue": {
        const text = emit(node.value);
        return [...flush(depth), `${p}(void)(${text});`];
      }
      case "call": {
        const text = emit(node.call);
        return [...flush(depth), `${p}${text};`];
      }
      case "if": {
        const test = emit(node.test);
        const lines = [...flush(depth), `${p}if (${test}) {`, ...block(node.accept, depth + 1)];
        if (node.otherwise) lines.push(`${p}} else {`, ...block(node.otherwise, depth + 1));
        return [...lines, `${p}}`];
      }
      case "for": {
        scopes.push(new Map());
        const lines = [`${p}{`, ...(node.init ? statement(node.init, depth + 1) : [])];
        lines.push(
          ...loop(
            depth + 1,
            (inner) => {
              if (!node.test) return [];
              const test = emit(node.test);
              return [...flush(inner), `${pad(inner)}if (!(${test})) { break; }`];
            },
            node.body,
            (inner) => (node.update ? statement(node.update, inner) : []),
          ),
          `${p}}`,
        );
        scopes.pop();
        return lines;
      }
      case "while":
        return loop(
          depth,
          (inner) => {
            const test = emit(node.test);
            return [...flush(inner), `${pad(inner)}if (!(${test})) { break; }`];
          },
          node.body,
          () => [],
        );
      case "loop":
        if (node.continuing?.some((item) => item.kind === "declare"))
          refuse("a declaration in a continuing block");
        return loop(
          depth,
          () => [],
          node.body,
          (inner) => {
            const lines = (node.continuing ?? []).flatMap((item) => statement(item, inner));
            if (!node.breakIf) return lines;
            const test = emit(node.breakIf);
            return [...lines, ...flush(inner), `${pad(inner)}if (${test}) { break; }`];
          },
        );
      case "switch": {
        const selector = typeOf(node.value);
        const found = concrete(component(selector)!);
        const value = emit(node.value, found);
        const lines = [...flush(depth), `${p}switch(${value}) {`];
        for (const item of node.cases) {
          for (const choice of item.selectors)
            lines.push(
              choice
                ? `${pad(depth + 1)}case ${emit(choice, found)}:`
                : `${pad(depth + 1)}default:`,
            );
          lines.push(
            `${pad(depth + 1)}{`,
            ...block(item.body, depth + 2),
            `${pad(depth + 2)}break;`,
            `${pad(depth + 1)}}`,
          );
        }
        return [...lines, `${p}}`];
      }
      case "block":
        return [`${p}{`, ...block(node.body, depth + 1), `${p}}`];
      case "break":
        return [`${p}break;`];
      case "continue":
        return [`${p}continue;`];
      case "discard":
        return stage === "fragment"
          ? [`${p}metal::discard_fragment();`]
          : refuse("discard outside a fragment");
      case "return": {
        const text = node.value && emit(node.value, component(returns));
        const before = flush(depth);
        return finish
          ? [...before, `${p}{`, finish(text), `${p}}`]
          : [...before, `${p}return${text ? " " + text : ""};`];
      }
    }
  }
  // A continue inside a switch inside a loop would skip the switch's break, which is fine in Metal.

  // --- declarations ---------------------------------------------------------------------------
  const out: string[] = [];
  const declareFunction = (fn: Fn): string => {
    scopes = [new Map()];
    const parameters = fn.parameters.map((parameter) => {
      if (parameter.attributes.length) refuse(`${fn.name}: an attribute on a parameter`);
      const type = resolve(parameter.type);
      declareLocal(parameter.name, type);
      return `${mslType(type)} ${id(parameter.name)}`;
    });
    for (const name of passed(fn.name)) {
      const global = globals.get(name)!;
      parameters.push(`${received(global)} ${id(name)}`);
    }
    returns = fn.result ? resolve(fn.result) : { kind: "void" };
    finish = undefined;
    pending = [];
    const body = block(fn.body, 1);
    pending = undefined;
    return `${mslType(returns)} ${id(fn.name)}(${parameters.length ? "\n    " + parameters.join(",\n    ") + "\n" : ""}) {\n${body.join("\n")}\n}`;
  };
  // How a function receives a global from the entry point.
  const received = (global: Global): string => {
    const type = globalType(global);
    if (type.kind === "texture" || type.kind === "sampler") return mslType(type);
    if (global.space === "uniform") return `constant ${mslType(type)}&`;
    if (global.space === "private") return `${mslType(type)}&`;
    return refuse(`a ${global.space || "plain"} variable`);
  };

  if (chosen.length !== 1)
    refuse(`${chosen.length} ${stage} entry points${entryPoint ? ` named ${entryPoint}` : ""}`);
  const entry = chosen[0]!;

  // An array type is declared before the first struct that holds one.
  const structText = module.structs.flatMap((struct) => {
    const text = declareStruct(struct);
    return [...arrayDeclarations.splice(0), text];
  });
  const constants = module.globals
    .filter((global) => global.storage === "const")
    .map((global) => {
      const type = typeOf(global.init ?? refuse(`const ${global.name} without a value`));
      const declared = global.type
        ? resolve(global.type)
        : withScalar(type, concrete(component(type) ?? "f32"));
      if (declared.kind !== "scalar" && declared.kind !== "vector")
        return refuse("a const that is not a number or vector");
      scopes = [];
      return `constant ${mslType(declared)} ${id(global.name)} = ${emit(global.init!, component(declared))};`;
    });
  const helperFunctions = module.functions.filter((fn) => fn !== entry).map(declareFunction);

  // The entry point.
  const location = (attributes: readonly { name: string; args: readonly string[] }[]) =>
    attributes.find((attribute) => attribute.name === "location")?.args[0];
  const builtin = (attributes: readonly { name: string; args: readonly string[] }[]) =>
    attributes.find((attribute) => attribute.name === "builtin")?.args[0];
  const inputs: string[] = [];
  const signature: string[] = [];
  const prologue: string[] = [];
  scopes = [new Map()];
  for (const parameter of entry.parameters) {
    const type = resolve(parameter.type);
    const at = location(parameter.attributes);
    const built = builtin(parameter.attributes);
    declareLocal(parameter.name, type);
    if (at !== undefined) {
      const interpolate = parameter.attributes.find(
        (attribute) => attribute.name === "interpolate",
      );
      const whole = isInteger(component(type));
      if (interpolate ? interpolate.args[0] !== "flat" || !whole : whole)
        refuse("an interpolation that is not the default");
      if (type.kind !== "scalar" && type.kind !== "vector")
        refuse("a varying that is not a number or vector");
      inputs.push(
        `    ${mslType(type)} ${id(parameter.name)} [[user(loc${at}), ${whole ? "flat" : "center_perspective"}]];`,
      );
      prologue.push(`    const auto ${id(parameter.name)} = varyings.${id(parameter.name)};`);
    } else if (built === "position" && same(type, vector(4, "f32"))) {
      signature.push(`metal::float4 ${id(parameter.name)} [[position]]`);
    } else if (built === "front_facing" && same(type, BOOL)) {
      signature.push(`bool ${id(parameter.name)} [[front_facing]]`);
    } else refuse(`entry parameter ${parameter.name}`);
  }
  if (inputs.length) signature.unshift("hylo_Input varyings [[stage_in]]");
  // naga adds an underscore to a name that ends in a digit.
  const recorded = (name: string) => (/\d$/.test(name) ? name + "_" : name);
  const slot = (kind: "buffers" | "textures" | "samplers", name: string): number =>
    slots[kind][recorded(name)] ??
    refuse(`the recorded library has no ${kind.slice(0, -1)} slot for ${name}`);
  const used = need(entry.name);
  for (const global of module.globals) {
    if (global.storage !== "var" || !used.has(global.name)) continue;
    const type = globalType(global);
    if (type.kind === "sampler")
      signature.push(
        `metal::sampler ${id(global.name)} [[sampler(${slot("samplers", global.name)})]]`,
      );
    else if (type.kind === "texture")
      signature.push(
        `${mslType(type)} ${id(global.name)} [[texture(${slot("textures", global.name)})]]`,
      );
    else if (global.space === "uniform")
      signature.push(
        `constant ${mslType(type)}& ${id(global.name)} [[buffer(${slot("buffers", global.name)})]]`,
      );
    else if (global.space === "private") {
      scopes = [new Map()];
      prologue.push(
        `    ${mslType(type)} ${id(global.name)} = ${global.init ? emit(global.init, component(type)) : "{}"};`,
      );
    } else refuse(`a ${global.space || "plain"} variable`);
  }
  // Every slot of the recorded library must be one of this module's variables.
  const mine = new Set([...used].map(recorded));
  for (const names of [slots.buffers, slots.textures, slots.samplers])
    for (const name of Object.keys(names))
      if (!mine.has(name))
        refuse(`the recorded library binds ${name}, which the module does not read`);

  // The result: a struct of colours, or one colour.
  const outputs: string[] = [];
  const result = entry.result
    ? resolve(entry.result)
    : refuse("a fragment entry point without a result");
  let copy: (from: string) => string;
  const target = (
    type: Type,
    attributes: readonly { name: string; args: readonly string[] }[],
    name: string,
  ) => {
    const at = location(attributes);
    if (at !== undefined && type.kind === "vector" && type.size === 4 && type.scalar === "f32")
      return `    metal::float4 ${name} [[color(${at})]];`;
    if (builtin(attributes) === "frag_depth" && same(type, F32))
      return `    float ${name} [[depth(any)]];`;
    return refuse(`fragment output ${name}`);
  };
  if (result.kind === "struct") {
    const members = structs.get(result.name)!.members;
    for (const member of members)
      outputs.push(target(resolve(member.type), member.attributes, id(member.name)));
    copy = (from) =>
      `hylo_Output { ${members.map((member) => `${from}.${id(member.name)}`).join(", ")} }`;
  } else {
    outputs.push(target(result, entry.resultAttributes, "hylo_value"));
    copy = (from) => `hylo_Output { ${from} }`;
  }
  scopes = [
    new Map(entry.parameters.map((parameter) => [parameter.name, resolve(parameter.type)])),
  ];
  returns = result;
  finish = (text) =>
    `        const auto hylo_result = ${text ?? refuse("an empty return")};\n        return ${copy("hylo_result")};`;
  pending = [];
  const body = block(entry.body, 1);
  pending = undefined;
  finish = undefined;

  out.push(
    "// language: metal",
    "// Compiled from WGSL by the Hylo shader compiler.",
    "#include <metal_stdlib>",
    "#include <simd/simd.h>",
    "",
    "using metal::uint;",
    "",
  );
  out.push(
    ...structText,
    ...arrayDeclarations,
    ...constants,
    ...helperDeclarations,
    ...helperFunctions,
    "",
  );
  if (inputs.length) out.push(`struct hylo_Input {\n${inputs.join("\n")}\n};`);
  out.push(`struct hylo_Output {\n${outputs.join("\n")}\n};`);
  out.push(
    `${stage} hylo_Output ${slots.entry}(\n  ${signature.join("\n, ")}\n) {`,
    ...prologue,
    ...body,
    "}",
    "",
  );
  return out.join("\n");
}

/** Read the entry point's name and resource slots from a library that naga wrote. */
export function readSlots(msl: string, stage: "fragment" | "vertex"): Slots {
  const signature = new RegExp(`^${stage} \\w+ (\\w+)\\(\\n([\\s\\S]*?)\\n\\) \\{`, "m").exec(msl);
  if (!signature) return refuse(`the recorded library has no ${stage} function`);
  const buffers: Record<string, number> = {};
  const textures: Record<string, number> = {};
  const samplers: Record<string, number> = {};
  for (const line of signature[2]!.split("\n")) {
    const found = /(\w+) \[\[(buffer|texture|sampler)\((\d+)\)\]\]\s*$/.exec(line);
    if (!found) continue;
    (found[2] === "buffer" ? buffers : found[2] === "texture" ? textures : samplers)[found[1]!] =
      +found[3]!;
  }
  return { entry: signature[1]!, buffers, textures, samplers };
}
