// Takes the classes behind Object3D.updateMatrixWorld out of three.js and adds
// the types that TypeScript's checker finds in the plain JavaScript and its JSDoc.
//   node annotate.mjs <folder with node_modules> <output folder>
// Writes typed.js for `shermes -typed` and plain.js, the same code without types.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [folder, output] = process.argv.slice(2);
const ts = createRequire(join(folder, "package.json"))("typescript");
const source = join(folder, "node_modules/three/src");
const files = {
  Vector3: "math/Vector3.js",
  Euler: "math/Euler.js",
  Quaternion: "math/Quaternion.js",
  Matrix4: "math/Matrix4.js",
  Object3D: "core/Object3D.js",
};
const program = ts.createProgram(
  Object.values(files).map((file) => join(source, file)),
  {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  },
);
const checker = program.getTypeChecker();

// What updateMatrixWorld reaches. Everything else of the classes is left out.
const methods = {
  Vector3: ["set"],
  Euler: ["x", "y", "z", "set", "_onChange"],
  Quaternion: ["setFromEuler", "_onChange"],
  Matrix4: ["set", "copy", "compose", "multiplyMatrices"],
  Object3D: ["updateMatrix", "updateMatrixWorld"],
};
// Object3D's constructor also makes layers, a UUID and events.
const objectFields = [
  "parent",
  "children",
  "position",
  "rotation",
  "quaternion",
  "scale",
  "matrix",
  "matrixWorld",
  "matrixAutoUpdate",
  "matrixWorldAutoUpdate",
  "matrixWorldNeedsUpdate",
  "pivot",
];
const objectConstructor = `constructor() {
    this.parent = null; this.children = [];
    this.position = new Vector3(); this.rotation = new Euler();
    this.quaternion = new Quaternion(); this.scale = new Vector3( 1, 1, 1 );
    this.matrix = new Matrix4(); this.matrixWorld = new Matrix4();
    this.matrixAutoUpdate = true; this.matrixWorldAutoUpdate = true; this.matrixWorldNeedsUpdate = false;
    this.pivot = null;
    const rotation: Euler = this.rotation, quaternion: Quaternion = this.quaternion;
    rotation._onChange( () => { quaternion.setFromEuler( rotation, false ); } );
  }`;

const counts = { found: 0, any: 0, byHand: 0 };
/** The Static Hermes type of a TypeScript type, or "any". */
function print(type) {
  // By name, because Quaternion.js names Euler in its JSDoc without importing it.
  if (checker.typeToString(type) in files) return checker.typeToString(type);
  if (type.isUnion()) {
    const parts = [...new Set(type.types.map(print))].filter((part) => part !== "void");
    if (parts.length === 1) return parts[0];
    if (parts.length === 2 && parts.includes("null") && !parts.includes("any"))
      return `${parts.find((part) => part !== "null")} | null`;
    return "any";
  }
  const { flags } = type;
  if (flags & ts.TypeFlags.NumberLike) return "number";
  if (flags & ts.TypeFlags.BooleanLike) return "boolean";
  if (flags & ts.TypeFlags.StringLike) return "string";
  if (flags & ts.TypeFlags.Null) return "null";
  if (flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) return "void";
  if (checker.isArrayType(type)) {
    const element = print(checker.getTypeArguments(type)[0]);
    return element === "any" ? "any" : `${element}[]`;
  }
  return "any";
}
const byHand = {
  // The checker sees only `null` and `[]` in the constructor's assignments.
  "Object3D.parent": "Object3D | null",
  "Object3D.children": "Object3D[]",
  "Object3D.pivot": "Vector3 | null",
  "Object3D.updateMatrixWorld.force": "boolean",
  "Euler._onChange.callback": "() => void",
  "Quaternion._onChange.callback": "() => void",
  "Object3D.position": "Vector3",
  "Object3D.rotation": "Euler",
  "Object3D.quaternion": "Quaternion",
  "Object3D.scale": "Vector3",
};
function typeOf(key, type) {
  let text = print(type);
  if (text === "null" || text.startsWith("any")) text = "any";
  if (text !== "any") counts.found++;
  else if (byHand[key]) (counts.byHand++, (text = byHand[key]));
  else (counts.any++, console.log(`no type for ${key}: ${checker.typeToString(type)}`));
  return text;
}

function annotate(name) {
  const file = program.getSourceFile(join(source, files[name]));
  const text = file.text;
  const node = file.statements.find((s) => ts.isClassDeclaration(s) && s.name.text === name);
  const fields = new Map();
  const out = [];

  const method = (member) => {
    const key = `${name}.${member.name?.text ?? "constructor"}`;
    const from = member.getStart(file);
    const edits = [];
    for (const parameter of member.parameters) {
      const type = typeOf(`${key}.${parameter.name.text}`, checker.getTypeAtLocation(parameter));
      // The JSDoc of Vector3.set says that z is a number, but the code tests it.
      const tested = text.slice(from, member.end).includes(`${parameter.name.text} === undefined`);
      const optional =
        !parameter.initializer &&
        (tested || ts.isConstructorDeclaration(member) || parameter.name.text === "force")
          ? "?"
          : "";
      edits.push([parameter.name.end, `${optional}: ${type}`]);
    }
    if (ts.isMethodDeclaration(member) || ts.isGetAccessor(member)) {
      const signature = checker.getSignatureFromDeclaration(member);
      const result = signature.getReturnType();
      const self = result.flags & ts.TypeFlags.TypeParameter || result.isThisType;
      edits.push([
        text.indexOf(")", member.parameters.end) + 1,
        `: ${self ? name : typeOf(`${key}()`, result)}`,
      ]);
    }
    let body = text.slice(from, member.end);
    for (const [at, insert] of edits.sort((a, b) => b[0] - a[0]))
      body = body.slice(0, at - from) + insert + body.slice(at - from);
    // The static is added after the class, which typed code does not allow.
    return body.replace("= Euler.DEFAULT_ORDER", "= 'XYZ'").replace(/\/\*\*[\s\S]*?\*\//g, "");
  };

  const constructor = node.members.find(ts.isConstructorDeclaration);
  const scan = (child) => {
    if (
      ts.isBinaryExpression(child) &&
      ts.isPropertyAccessExpression(child.left) &&
      child.left.expression.kind === ts.SyntaxKind.ThisKeyword
    )
      // `this._x = x` has no type of its own, but x has.
      fields.set(
        child.left.name.text,
        print(checker.getTypeAtLocation(child.left)) === "any"
          ? checker.getTypeAtLocation(child.right)
          : checker.getTypeAtLocation(child.left),
      );
    ts.forEachChild(child, scan);
  };
  const isObject = name === "Object3D";
  scan(constructor);
  const names = isObject ? objectFields : [...fields.keys()];
  for (const field of names) {
    const type = fields.get(field) ?? checker.getAnyType();
    out.push(`  ${field}: ${typeOf(`${name}.${field}`, type)};`);
  }
  // A method that instances replace has to be a field.
  const callback = node.members.some((m) => m.name?.text === "_onChangeCallback");
  if (callback) out.push("  _onChangeCallback: () => void;");
  let first = isObject ? objectConstructor : method(constructor);
  if (callback) first = first.replace("{", "{ this._onChangeCallback = () => {};");
  out.push("  " + first);
  for (const member of node.members)
    if (methods[name].includes(member.name?.text)) {
      const accessor = ts.isGetAccessor(member) || ts.isSetAccessor(member);
      out.push(`  ${accessor ? "@Hermes.final " : ""}${method(member)}`);
    }
  return `class ${name} {\n${out.join("\n")}\n}`;
}

const driver = readFileSync(new URL("driver.ts", import.meta.url), "utf8");
const classes = Object.keys(files).map(annotate).join("\n");
const typed = `"use strict";
(function () {
const warn = function (message: string): void {};
${classes}
${driver}
})();
`;
writeFileSync(join(output, "typed.js"), typed);
// Math.sin and Math.cos are property reads from untyped objects. Hermes calls
// the C library's functions for them, so typed code can call those directly.
writeFileSync(
  join(output, "typed-libm.js"),
  typed
    .replaceAll("Math.sin", "c_sin")
    .replaceAll("Math.cos", "c_cos")
    .replace(
      '"use strict";',
      `"use strict";
const c_sin = $SHBuiltin.extern_c({ include: "math.h" }, function sin(x: c_f64): c_f64 { throw 0; });
const c_cos = $SHBuiltin.extern_c({ include: "math.h" }, function cos(x: c_f64): c_f64 { throw 0; });`,
    )
    .replaceAll("const cos = c_cos;", "")
    .replaceAll("const sin = c_sin;", "")
    .replace(/\b(cos|sin)\( /g, "c_$1( "),
);
writeFileSync(
  join(output, "plain.js"),
  ts.transpileModule(typed.replaceAll("@Hermes.final ", ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, useDefineForClassFields: false },
  }).outputText,
);
console.log(`types: ${counts.found} from the checker, ${counts.byHand} by hand, ${counts.any} any`);
