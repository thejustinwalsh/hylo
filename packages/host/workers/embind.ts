// Emscripten's embind writes a small JavaScript function for each C++ function and
// compiles it with `Function`, which an app without an interpreter cannot do. The
// text always has the same few statements. This reads them and gives a closure that
// does the same. web-script.ts puts it in the place of `Function`. Any other text
// is an error that says so.
type Values = Record<string, any>;
type Step = (values: Values) => void;

const wire = /^var (\w+) = (\w+)(?:\['toWireType'\]|\.toWireType)\((destructors|null), (\w+)\)$/;
const invoke = /^(?:var rv = )?invoker\(fn((?:, \w+)*)\)$/;
const drop = /^(\w+_dtor)\((\w+)\)$/;
const result = /^var ret = retType(?:\['fromWireType'\]|\.fromWireType)\(rv\)$/;
const read = /^var (\w+) = (\w+)\.readValueFromPointer\(args(?:\+(\d+))?\)$/;
const call = /^var rv = (new func|func\.call)\(([\w, ]*)\)$/;

function step(text: string): Step | undefined {
  let match: RegExpExecArray | null;
  if (text === "var destructors = []") return (values) => (values.destructors = []);
  if (text === "runDestructors(destructors)")
    return (values) => values.runDestructors(values.destructors);
  if (text === "return ret" || text === "}" || text === "") return () => {};
  if (text === "return emval_returnValue(retType, destructorsRef, rv)")
    return (values) =>
      (values.ret = values.emval_returnValue(values.retType, values.destructorsRef, values.rv));
  if (result.test(text)) return (values) => (values.ret = values.retType.fromWireType(values.rv));
  if ((match = wire.exec(text))) {
    const [, name, type, list, from] = match as unknown as string[];
    return (values) =>
      (values[name!] = values[type!].toWireType(
        list === "null" ? null : values.destructors,
        values[from!],
      ));
  }
  if ((match = invoke.exec(text))) {
    const names = match[1]!.split(", ").slice(1);
    return (values) => (values.rv = values.invoker(values.fn, ...names.map((name) => values[name])));
  }
  if ((match = drop.exec(text))) {
    const [, name, from] = match as unknown as string[];
    return (values) => values[name!](values[from!]);
  }
  if ((match = read.exec(text))) {
    const [, name, type, offset] = match as unknown as string[];
    return (values) =>
      (values[name!] = values[type!].readValueFromPointer(values.args + Number(offset ?? 0)));
  }
  if ((match = call.exec(text))) {
    const names = match[2]!.split(", ").filter(Boolean);
    const isNew = match[1] === "new func";
    return (values) => {
      const list = names.map((name) => values[name]);
      values.rv = isNew
        ? new values.func(...list)
        : values.func.call(...(list as [unknown, ...unknown[]]));
    };
  }
  return undefined;
}

const head =
  /^\s*return function \w*\s*\(([\w, ]*)\) \{\s*(?:if \(arguments\.length !== (\d+)\) \{\s*throwBindingError\([^\n]*\);\s*\}\s*)?/;

/** Takes what embind gives to `Function`: the parameters' names and then the body. */
export function embindFunction(...texts: string[]): (...given: unknown[]) => unknown {
  const body = texts.at(-1)!;
  const names = texts.slice(0, -1);
  const start = head.exec(body);
  const steps = start
    ? body
        .slice(start[0].length)
        .split(/;[ \t]*(?:\/\/[^\n]*)?(?:\n|$)|\n/)
        .map((line) => step(line.trim()))
    : [undefined];
  if (!steps.every((one) => one !== undefined))
    throw new EvalError("Hylo does not know this code from embind, and the app cannot compile text: " + body);
  const parameters = start![1]!.split(", ").filter(Boolean);
  const count = start![2] === undefined ? undefined : Number(start![2]);
  return (...given) => {
    const closure: Values = Object.fromEntries(names.map((name, index) => [name, given[index]]));
    return function (this: unknown, ...args: unknown[]) {
      if (count !== undefined && args.length !== count)
        closure.throwBindingError(
          `function ${closure.humanName ?? ""} called with ${args.length} arguments, expected ${count}`,
        );
      const values: Values = { ...closure, this: this };
      for (const [index, name] of parameters.entries()) values[name] = args[index];
      for (const run of steps) run(values);
      return values.ret;
    };
  };
}
Object.assign(globalThis, { hyloEmbind: embindFunction });
