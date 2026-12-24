import {
  optimizationPassesAssuming,
  scratchElisionPass,
  inlinePass,
  loopUnrollPass,
  loopBoundCachePass,
  simplifyPass,
} from "../../packages/core/src/index.ts";

// Some rewrites are sound only when no code adds setters, getters or indexed
// properties to the built-in prototypes. The default list assumes nothing, so
// there they do not apply. The examples show them with that assumption made.
const assuming = optimizationPassesAssuming({ builtinPrototypes: true });
const named = (name) => assuming.find((pass) => pass.name === name);
export const shapeStabilizationPass = named("shape-stabilization");
export const commandBufferSroaPass = named("command-buffer-sroa");
// An object built field by field starts empty, so each field could come from the prototype.
const scratchElisionAssumingPass = named("scratch-elision");
export const needsIntactPrototypes = new Set([
  shapeStabilizationPass,
  commandBufferSroaPass,
  scratchElisionAssumingPass,
]);
export const intactPrototypesNote =
  "The default pipeline skips this: the caller must first state that built-in prototypes are left alone.";

// Additional checked patterns within the passes. These are distinct supported
// program shapes, not additional compiler passes or timing comparisons.
const feature = (id, title, pass, description, impact, source, inputs, condition, decisions) => ({
  id,
  title,
  pass,
  description,
  impact,
  source,
  inputs,
  condition,
  ...(decisions ? { decisions } : {}),
});

export const additionalCases = [
  feature(
    "mutable-fields",
    "Replace local object field writes",
    scratchElisionPass,
    "Writes to a field of a private temporary become assignments to a variable.",
    "One record allocation and all accesses to its two fields removed.",
    `function run(x: number) {
  const velocity = { x, y: 2 };
  velocity.x += velocity.y;
  velocity.y *= 3;
  return velocity.x + velocity.y;
}`,
    [[0], [-3], [6]],
    "The object is never returned or passed to a retaining call.",
  ),
  feature(
    "let-local-record",
    "Eliminate a non-reassigned let-bound record",
    scratchElisionPass,
    "Scratch elision also handles a let binding when its reference remains stable.",
    "One record allocation removed; updates operate on the scalar fields.",
    `function run(x: number) {
  let vector = { x, y: 2 };
  vector.x = vector.x + 5;
  return vector.x * vector.y;
}`,
    [[0], [-3], [6]],
    "The binding itself is never reassigned.",
  ),
  feature(
    "computed-keys",
    "Replace static bracket property accesses",
    scratchElisionPass,
    "A literal computed name and numeric property index can be resolved during compilation.",
    "One record allocation and bracket property accesses removed.",
    `function run(x: number) {
  const vector = { ["x"]: x, 0: 2 };
  vector["x"] = vector["x"] + vector[0];
  return vector["x"] + vector[0];
}`,
    [[0], [-3], [6]],
    "All keys are statically known.",
  ),
  feature(
    "incremental-record",
    "Eliminate incrementally constructed records",
    scratchElisionAssumingPass,
    "The compiler follows field assignments that build a local object over several statements.",
    "The empty object and subsequent property writes become scalar initialization.",
    `function run(x: number) {
  const v = {} as { a: number; b: number };
  v.a = x;
  v.b = v.a + 2;
  return v.a + v.b;
}`,
    [[0], [-3], [6]],
    "Each field is initialized before use.",
  ),
  feature(
    "split-record",
    "Eliminate records assigned after declaration",
    scratchElisionPass,
    "A record need not be initialized at the same statement as its variable declaration.",
    "One object literal and its field operations removed.",
    `function run(x: number) {
  let v: { a: number; b: number };
  v = { a: x, b: 2 };
  v.b = v.b + v.a;
  return v.a + v.b;
}`,
    [[0], [-3], [6]],
    "The assigned record remains private.",
  ),
  feature(
    "split-incremental",
    "Eliminate split field-by-field construction",
    scratchElisionAssumingPass,
    "Scratch analysis follows the separate assignment of an empty record and its subsequent field initialization.",
    "The object construction and property reads/writes become scalar assignments.",
    `function run(x: number) {
  let v: { a: number; b: number };
  v = {} as { a: number; b: number };
  v.a = x;
  v.b = v.a + 2;
  return v.a + v.b;
}`,
    [[0], [-3], [6]],
    "The object reference never leaves the function.",
  ),
  feature(
    "initializer-order",
    "Eliminate a record with effectful field initializers",
    scratchElisionPass,
    "The compiler retains calls in their original order and stores each result directly in a local variable.",
    "One object allocation removed while both initializer calls remain.",
    `function run(seed: number) {
  let n = seed;
  function next() { n++; return n; }
  const d = { x: next(), y: next() };
  return d.y * 10 + d.x;
}`,
    [[0], [4], [10]],
    "The original evaluation order and frequency are preserved.",
  ),
  feature(
    "tuple-initializers",
    "Replace tuples with effectful initializers",
    scratchElisionPass,
    "Tuple replacement preserves the order of initializer calls while removing the tuple itself.",
    "One array allocation removed; both calls remain.",
    `function run(seed: number) {
  let n = seed;
  function next() { n++; return n; }
  const values = [next(), next()];
  return values[1]! * 10 + values[0]! + n;
}`,
    [[0], [4], [10]],
    "Elements use fixed indices.",
    ["tuple-sroa"],
  ),
  feature(
    "branch-shapes",
    "Unify matching branch shapes",
    shapeStabilizationPass,
    "When both branches initialize the same fields, Hylo can construct the common shape once with conditional values.",
    "Separate branch field assignments replaced by a single initialized record.",
    `function run(flag: boolean) {
  const p = {} as { x: number; y: number };
  if (flag) { p.x = 1; p.y = 2; }
  else { p.x = 3; p.y = 4; }
  return p.x * 10 + p.y;
}`,
    [[false], [true]],
    "The two branches create the same fields in compatible order.",
  ),
  feature(
    "enumerated-shape",
    "Stabilize records with subsequent enumeration",
    shapeStabilizationPass,
    "A matching branch shape allows the compiler to preserve enumeration order and field values while initializing the whole record together.",
    "Branch-specific writes replaced by a single literal; enumeration remains.",
    `function run(flag: boolean) {
  const p = {} as { x: number; y: number };
  if (flag) { p.x = 1; p.y = 2; }
  else { p.x = 3; p.y = 4; }
  return Object.keys(p).join(",") + ":" + (p.x + p.y);
}`,
    [[false], [true]],
    "The before and after field names and order match.",
  ),
  feature(
    "borrowed-shape",
    "Stabilize a record read by a helper in a loop",
    shapeStabilizationPass,
    "Read-only callees can receive the completed shape, including repeated reads during a loop.",
    "Two field additions combined into a single construction.",
    `function read(p: { x: number; y: number }, scale: number) {
  return p.x * scale + p.y;
}
function run() {
  const p = {} as { x: number; y: number };
  p.x = 2;
  p.y = 3;
  let sum = 0;
  for (let i = 0; i < 4; i++) sum += read(p, i + 1);
  return sum;
}`,
    [[]],
    "The helper does not mutate or retain the record.",
  ),
  feature(
    "static-key-shape",
    "Initialize static numeric and string properties together",
    shapeStabilizationPass,
    "Static bracket writes can be turned into initial object properties.",
    "Three separate property writes replaced by literal initialization.",
    `function run() {
  const p = {} as { x: number; y: number; 0: number };
  p["x"] = 1;
  p[0] = 2;
  p.y = 3;
  return p["x"] + p[0] + p.y;
}`,
    [[]],
    "All property names are fixed.",
  ),
  feature(
    "split-shape",
    "Stabilize fields following a separate assignment",
    shapeStabilizationPass,
    "The compiler recognizes construction that begins with a later assignment to a local variable.",
    "Two separate field additions replaced by literal initialization.",
    `function read(p: { x: number; y: number }) { return p.x * 10 + p.y; }
function run() {
  let p: { x: number; y: number };
  p = {} as { x: number; y: number };
  p.x = 4;
  p.y = 5;
  return read(p);
}`,
    [[]],
    "The reference is completed before it reaches the helper.",
  ),
  feature(
    "effectful-shape",
    "Sequence effects during shape stabilization",
    shapeStabilizationPass,
    "The compiler can combine fields across unrelated operations when it can preserve their effect order.",
    "Three separate property writes combined; the seed updates retain their order.",
    `function run() {
  let seed = 1;
  function next() { seed = seed * 3 + 1; return seed; }
  const p = {} as { x: number; y: number; z: number };
  p.x = seed;
  seed = next();
  p.y = seed;
  seed = next();
  p.z = seed;
  return p.x + p.y * 10 + p.z * 100 + seed * 1000;
}`,
    [[]],
    "Neither interleaved operation observes the partial object.",
  ),
  feature(
    "returned-shape",
    "Initialize a returned record in one step",
    shapeStabilizationPass,
    "Unconditional field writes can be folded before a completed object leaves its constructor or factory.",
    "Two separate field additions replaced by an initialized literal.",
    `function run(x: number) {
  const p = {} as { x: number; y: number };
  p.x = x;
  p.y = x * 2;
  return p;
}`,
    [[0], [5], [7]],
    "The returned object's property names and ordering are preserved.",
  ),
  feature(
    "inline-const-prefix",
    "Inline helpers with local calculations",
    inlinePass,
    "Inlining can substitute a small helper whose body introduces pure constants before its return expression.",
    "One helper call expanded into its arithmetic.",
    `function affine(x: number, scale: number) {
  const doubled = x * scale;
  const shifted = doubled + 3;
  return shifted * shifted;
}
function run() { return affine(2, 5); }`,
    [[]],
    "The intermediate expressions are pure.",
  ),
  feature(
    "inline-local-object",
    "Inline a helper that reads a local record",
    inlinePass,
    "The inliner handles simple local object-literal fields used only inside the helper.",
    "Two helper calls and two local record constructions become direct arithmetic at the call sites.",
    `function weighted(x: number, y: number) {
  const v = { x, y };
  return v.x * 2 + v.y;
}
function run() {
  return weighted(3, 4) + weighted(1, 2);
}`,
    [[]],
    "The field expressions are simple local values.",
  ),
  feature(
    "inline-single-use-effect",
    "Inline a single-use effectful argument",
    inlinePass,
    "A call with an effectful argument can inline when the argument is consumed once.",
    "The outer helper call is removed while the argument call remains once.",
    `function run() {
  let count = 0;
  function next() { count++; return count; }
  function plusOne(x: number) { return x + 1; }
  return plusOne(next()) + count;
}`,
    [[]],
    "The compiler must not duplicate the argument evaluation.",
  ),
  feature(
    "inline-condition-temps",
    "Inline a conditional call with effectful arguments",
    inlinePass,
    "Temporary variables hold arguments before the expanded condition so the compiler preserves the original left-to-right calls.",
    "One comparison-helper call replaced with its field comparison.",
    `function run() {
  let hits = 0;
  function next() { hits++; return { v: hits }; }
  function less(a: { v: number }, b: { v: number }) { return a.v < b.v; }
  let out = 0;
  if (less(next(), next())) out = hits;
  return out + hits;
}`,
    [[]],
    "Each argument is evaluated exactly once.",
  ),
  feature(
    "inline-initializer-temps",
    "Inline variable initialization with argument temporaries",
    inlinePass,
    "The compiler prefixes a declaration with argument temporaries and substitutes the helper's return expression.",
    "One sum-helper call replaced with direct addition.",
    `function run() {
  let hits = 0;
  function next() { hits++; return { v: hits }; }
  function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }
  const value = sum(next(), next());
  return value + hits;
}`,
    [[]],
    "Argument effects are preserved.",
  ),
  feature(
    "inline-return-temps",
    "Inline a direct return call with argument temporaries",
    inlinePass,
    "A direct return can use the same statement-prefix temporary strategy.",
    "One helper call eliminated; both argument evaluations remain.",
    `function run() {
  let hits = 0;
  function next() { hits++; return { v: hits }; }
  function sum(a: { v: number }, b: { v: number }) { return a.v + b.v; }
  return sum(next(), next());
}`,
    [[]],
    "The call is the direct return value.",
  ),
  feature(
    "constant-bound-unroll",
    "Unroll local constant bounds",
    loopUnrollPass,
    "The fixed iteration count can come from an immutable local constant.",
    "Four iterations expanded without loop-control operations.",
    `function run(x: number) {
  const N = 4;
  let sum = 0;
  for (let i = 0; i < N; i++) sum += i * x;
  return sum;
}`,
    [[0], [3], [9]],
    "The bound remains constant.",
  ),
  feature(
    "expression-bound-unroll",
    "Unroll an arithmetic trip count",
    loopUnrollPass,
    "Compile-time integer arithmetic can determine a loop's trip count.",
    "Six iterations expanded with constant indices.",
    `function run(x: number) {
  let sum = 0;
  for (let i = 0; i < 2 * 3; i++) sum += (i + x);
  return sum;
}`,
    [[0], [3], [9]],
    "The trip count expression is pure, integral and small.",
  ),
  feature(
    "dominating-bound",
    "Cache a private array bound inside a conditional",
    loopBoundCachePass,
    "The length cache can use an array from a surrounding scope if its declaration dominates the loop and it remains private.",
    "Repeated length reads replaced with one cached value in the conditional.",
    `function run(flag: boolean) {
  const weights = [1, 2, 3];
  let sum = 0;
  if (flag) {
    for (let i = 0; i < weights.length; i++) sum += weights[i]!;
  }
  return sum;
}`,
    [[false], [true]],
    "The array is never aliased or resized.",
  ),
  feature(
    "dead-pure-record",
    "Remove unused pure local objects",
    simplifyPass,
    "A declaration used nowhere in a function can disappear if evaluating its initializer has no observable effects.",
    "An unused record construction and its binding removed.",
    `function run(x: number) {
  const unused = { x: 1, y: 2 };
  let dead = 2 * 3;
  const scaled = x * 4;
  return scaled + 1;
}`,
    [[0], [4], [10]],
    "The unused initializers are pure.",
    ["dead-code-elimination"],
  ),
  feature(
    "return-local-read",
    "Avoid creating a record for an immediate read",
    simplifyPass,
    "If the rest of an immediate object literal is pure, the desired field can be read directly.",
    "One record construction and one property access removed.",
    `function run(x: number) {
  return ({ x: x + 2, y: 4 }).x;
}`,
    [[0], [4], [10]],
    "All other field expressions are safe to discard.",
    ["return-local-scalarization"],
  ),
];
