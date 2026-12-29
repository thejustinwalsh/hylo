// Lowers numeric methods of a bundle to C with guards.
//   node kernels.mjs mark  <bundle.js> <node_modules> <marked.js> <kernels.json>
//   shermes ... marked.js -o unit.c
//   node kernels.mjs patch <unit.c> <kernels.json> <patched.c>
//
// A kernel works on ordinary objects. It first loads every number it needs and
// checks each one, then computes, then checks every place it will write, and only
// then writes. When a check fails nothing has happened yet, and the method's
// normal code runs. So a wrong type costs time, never memory.
//
// A method qualifies if it only declares numbers and objects, computes with
// + - * / and unary minus, stores to properties and elements, and returns this.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [command, input, ...rest] = process.argv.slice(2);
if (command === "mark") mark(...rest);
else patch(...rest);

function mark(modules, output, list) {
  const ts = createRequire(join(resolve(modules), "x.js"))("typescript");
  const text = readFileSync(input, "utf8");
  const source = ts.createSourceFile(input, text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const { SyntaxKind: K } = ts;
  const kernels = [],
    inserts = [],
    refused = new Map();

  function lower(method) {
    const no = (reason) => {
      throw new Error(reason);
    };
    const lines = [],
      checks = [],
      stores = [],
      names = [];
    const variables = new Map([["this", { object: true, code: "frame[-8]" }]]);
    const loads = new Map();
    const written = { properties: false, arrays: new Set() },
      distinct = new Set();
    let next = 0;
    const objects = new Set();
    (function look(node) {
      if (
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        ts.isIdentifier(node.expression)
      )
        objects.add(node.expression.text);
      ts.forEachChild(node, look);
    })(method.body);
    method.parameters.forEach((parameter, i) => {
      if (!ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken)
        no("its parameters");
      const { text: name } = parameter.name,
        code = `frame[${-9 - i}]`;
      if (objects.has(name)) variables.set(name, { object: true, code });
      else {
        checks.push(`if (!_sh_ljs_is_double(${code})) return false;`);
        variables.set(name, { code: `${code}.f64` });
      }
    });
    const site = (name) => names.push(name) - 1;
    const index = (node) => {
      if (!ts.isNumericLiteral(node.argumentExpression)) no("a computed index");
      return Number(node.argumentExpression.text);
    };
    const object = (node) => {
      if (node.kind === K.ThisKeyword) return "frame[-8]";
      if (ts.isIdentifier(node)) {
        const variable = variables.get(node.text) ?? no("an outer variable");
        return variable.object ? variable.code : no("a number used as an object");
      }
      return ts.isPropertyAccessExpression(node) ? load(node) : no("the object of an access");
    };
    /** Loads run before everything else, so none may see a store of this method. */
    function load(node) {
      const from = object(node.expression);
      const element = ts.isElementAccessExpression(node);
      const what = element ? index(node) : node.name.text;
      const key = `${from}|${what}`;
      if (element)
        for (const array of written.arrays)
          array === from ? no("reads what it wrote") : distinct.add(`${array}.raw == ${from}.raw`);
      else if (written.properties) no("reads a property after it wrote one");
      if (!loads.has(key)) {
        const name = `v${next++}`;
        loads.set(key, name);
        checks.push(
          element
            ? `SHLegacyValue *p${name} = hylo_element(shr, ${from}, ${what}); if (!p${name}) return false; SHLegacyValue ${name} = *p${name};`
            : `SHLegacyValue *p${name} = hylo_own(shr, shUnit, ${from}, SITE(${site(what)}), false); if (!p${name}) return false; SHLegacyValue ${name} = *p${name};`,
        );
      }
      return loads.get(key);
    }
    const numbers = new Set();
    function number(node) {
      if (ts.isParenthesizedExpression(node)) return `(${number(node.expression)})`;
      if (ts.isNumericLiteral(node)) return `${Number(node.text)}`.replace(/^(\d+)$/, "$1.0");
      if (ts.isPrefixUnaryExpression(node) && node.operator === K.MinusToken)
        return `(-${number(node.operand)})`;
      if (
        ts.isBinaryExpression(node) &&
        [K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken].includes(node.operatorToken.kind)
      )
        return `(${number(node.left)} ${ts.tokenToString(node.operatorToken.kind)} ${number(node.right)})`;
      if (ts.isIdentifier(node)) {
        const variable = variables.get(node.text) ?? no("an outer variable");
        return variable.object ? no("an object used as a number") : variable.code;
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const name = load(node);
        if (!numbers.has(name)) {
          numbers.add(name);
          checks.push(`if (!_sh_ljs_is_double(${name})) return false;`);
        }
        return `${name}.f64`;
      }
      no(ts.isCallExpression(node) ? "a call" : K[node.kind]);
    }
    function store(target, value) {
      const from = object(target.expression),
        id = stores.length;
      if (ts.isElementAccessExpression(target)) {
        written.arrays.add(from);
        stores.push([
          `SHLegacyValue *s${id} = hylo_writable_element(shr, ${from}, ${index(target)}); if (!s${id}) return false;`,
          `*s${id} = _sh_ljs_double(${value});`,
        ]);
      } else {
        written.properties = true;
        stores.push([
          `SHLegacyValue *s${id} = hylo_own(shr, shUnit, ${from}, SITE(${site(target.name.text)}), true); if (!s${id} || _sh_ljs_is_pointer(*s${id})) return false;`,
          `*s${id} = _sh_ljs_double(${value});`,
        ]);
      }
    }
    const compute = (node) => {
      const name = `n${next++}`;
      lines.push(`double ${name} = ${number(node)};`);
      return name;
    };
    let ended = false;
    for (const statement of method.body.statements) {
      if (ended) no("code after its return");
      if (ts.isVariableStatement(statement)) {
        for (const { name, initializer } of statement.declarationList.declarations) {
          if (!ts.isIdentifier(name) || !initializer) no("a declaration");
          if (objects.has(name.text))
            variables.set(name.text, { object: true, code: object(initializer) });
          else variables.set(name.text, { code: compute(initializer) });
        }
      } else if (
        ts.isExpressionStatement(statement) &&
        ts.isBinaryExpression(statement.expression) &&
        statement.expression.operatorToken.kind === K.EqualsToken
      ) {
        // a = b = value stores from right to left.
        const targets = [];
        let value = statement.expression;
        for (
          ;
          ts.isBinaryExpression(value) && value.operatorToken.kind === K.EqualsToken;
          value = value.right
        )
          targets.push(value.left);
        const result = compute(value);
        for (const target of targets.reverse()) {
          if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))
            store(target, result);
          else no("an assignment to a variable");
        }
      } else if (ts.isReturnStatement(statement) && statement.expression?.kind === K.ThisKeyword)
        ended = true;
      else no(K[statement.kind]);
    }
    if (!ended || stores.length < 3)
      no("does not end with return this, or stores fewer than three numbers");
    return {
      names,
      checks,
      distinct: [...distinct],
      lines,
      stores,
      count: method.parameters.length,
    };
  }

  (function visit(node) {
    if (
      ts.isMethodDeclaration(node) &&
      ts.isClassLike(node.parent) &&
      node.body &&
      ts.isIdentifier(node.name) &&
      !node.asteriskToken &&
      !node.modifiers
    ) {
      const label = `${node.parent.name?.text}.${node.name.text}`;
      try {
        const kernel = lower(node);
        inserts.push([
          node.body.getStart(source) + 1,
          ` __hylo_kernel_${kernels.push({ label, method: node.name.text, ...kernel }) - 1}__;`,
        ]);
      } catch (error) {
        refused.set(error.message, (refused.get(error.message) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  let result = "",
    last = 0;
  for (const [at, insert] of inserts) {
    result += text.slice(last, at) + insert;
    last = at;
  }
  writeFileSync(output, result + text.slice(last));
  writeFileSync(list, JSON.stringify(kernels));
  console.log(`${kernels.length} kernels: ${kernels.map(({ label }) => label).join(", ")}`);
  console.log(
    `refused: ${[...refused]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([reason, count]) => `${count} for ${reason}`)
      .join(", ")}`,
  );
}

function patch(list, output) {
  const kernels = JSON.parse(readFileSync(list, "utf8"));
  const text = readFileSync(input, "utf8");
  const symbols = new Map(
    [...text.matchAll(/get_symbols\(shUnit\)\[(\d+)\] \/\*([\w$]+)\*\//g)].map(
      ([, index, name]) => [name, index],
    ),
  );
  const patched = new Set();
  const functions = text.split(/^(?=static SHLegacyValue _\d+_\w*\(SHRuntime \*shr\) \{)/m);
  for (let i = 1; i < functions.length; i++) {
    functions[i] = functions[i].replace(
      /^.*_sh_ljs_try_get_by_id_rjs\(.*\/\*__hylo_kernel_(\d+)__\*\/.*\n/gm,
      (line, id) => {
        const leave = /_sh_leave\(shr, &locals\.head, frame\);/.exec(functions[i])?.[0];
        const { method } = kernels[id];
        if (
          !leave ||
          !functions[i].startsWith(`static SHLegacyValue _`) ||
          !new RegExp(`^static SHLegacyValue _\\d+_${method}(_\\d+_)?\\(`).test(functions[i])
        )
          throw new Error(`kernel ${id} (${kernels[id].label}) is not where it was put`);
        patched.add(+id);
        return `  if (hylo_kernel_${id}(shr, shUnit, frame)) { SHLegacyValue self = frame[-8]; ${leave} return self; }\n`;
      },
    );
  }
  const missing = kernels.filter(
    (_, id) => !patched.has(id) && text.includes(`__hylo_kernel_${id}__`),
  );
  const left = functions.join("").match(/_sh_ljs_try_get_by_id_rjs\(.*__hylo_kernel_\d+__/g);
  if (left) throw new Error(`markers left: ${left.length}`);
  const code = kernels.map(({ label, names, checks, distinct, lines, stores, count }, id) => {
    if (!patched.has(id)) return "";
    return `// ${label}
static bool hylo_kernel_${id}(SHRuntime *shr, SHUnit *shUnit, SHLegacyValue *frame) {
#pragma STDC FP_CONTRACT OFF
  static _Thread_local HyloSite sites[${Math.max(names.length, 1)}] = {${names.map((name) => `{${symbols.get(name)}}`)}};
  static _Thread_local uint32_t failures;
  if (failures > 1000 || _sh_stackframe_get_argcount(frame) < ${count}) return false;
  ++failures;
${[...checks, ...distinct.map((test) => `if (${test}) return false;`), ...lines, ...stores.map(([check]) => check), "failures = 0;", ...stores.map(([, write]) => write)].map((line) => "  " + line).join("\n")}
  return true;
}
`;
  });
  const missingSymbols = kernels.flatMap(({ names }, id) =>
    patched.has(id) ? names.filter((name) => !symbols.has(name)) : [],
  );
  if (missingSymbols.length) throw new Error("no symbol for " + missingSymbols);
  // The kernels go before the first function, after the declarations they use.
  functions[1] = "#define SITE(i) (&sites[i])\n" + code.join("") + functions[1];
  writeFileSync(output, functions.join(""));
  console.log(`${patched.size} kernels in the C, ${missing.length} methods dropped by shermes`);
}
