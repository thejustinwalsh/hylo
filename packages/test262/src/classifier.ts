export const TEST262_VERDICTS = [
  "pass",
  "adapter-failed",
  "native-blocked",
  "native-incorrect",
  "native-crash",
  "skipped-by-policy",
  "skipped-unimplemented",
] as const;

export type Test262FrontierVerdict = (typeof TEST262_VERDICTS)[number];

export type Test262SubstratePriority = "P0" | "P1" | "P2" | "P3";

export type Test262SubstrateClusterId =
  | "p0-hard-correctness-failure"
  | "typed-lane-boundary-leak"
  | "exception-completion-substrate"
  | "abstract-conversion-substrate"
  | "bigint-substrate"
  | "symbol-substrate"
  | "property-model-substrate"
  | "array-iterator-destructuring-substrate"
  | "function-call-constructor-substrate"
  | "module-runner-substrate"
  | "async-generator-substrate"
  | "eval-policy-substrate"
  | "unsupported-p1-lowering"
  | "strict-draft-out-of-scope"
  | "unclassified-substrate";

export interface Test262SubstrateFrontierRow {
  readonly file: string;
  readonly verdict: Test262FrontierVerdict;
  readonly reason: string;
  readonly slice?: string;
  readonly area?: string;
}

export interface Test262SubstrateClusterDefinition {
  readonly id: Test262SubstrateClusterId;
  readonly label: string;
  readonly priority: Test262SubstratePriority;
  readonly implementationOwner: string;
  readonly description: string;
}

export interface Test262ClassifiedSubstrateRow extends Test262SubstrateFrontierRow {
  readonly clusterId: Test262SubstrateClusterId;
  readonly clusterLabel: string;
  readonly priority: Test262SubstratePriority;
  readonly implementationOwner: string;
}

export interface Test262SubstrateReasonGroup {
  readonly reason: string;
  readonly count: number;
  readonly files: readonly string[];
}

export interface Test262SubstrateCluster {
  readonly id: Test262SubstrateClusterId;
  readonly label: string;
  readonly priority: Test262SubstratePriority;
  readonly implementationOwner: string;
  readonly description: string;
  readonly rowCount: number;
  readonly verdictCounts: Readonly<Record<Test262FrontierVerdict, number>>;
  readonly reasonGroups: readonly Test262SubstrateReasonGroup[];
  readonly rows: readonly Test262ClassifiedSubstrateRow[];
}

export interface Test262SubstrateClusterSummary {
  readonly clusters: readonly Test262SubstrateCluster[];
  readonly classifiedRows: readonly Test262ClassifiedSubstrateRow[];
}

export interface Test262InventoryCluster {
  readonly id: string;
  readonly label: string;
  readonly rowCount: number;
  readonly examples: readonly string[];
}

export const TEST262_SUBSTRATE_CLUSTER_DEFINITIONS: readonly Test262SubstrateClusterDefinition[] = [
  {
    id: "p0-hard-correctness-failure",
    label: "P0 hard correctness failures",
    priority: "P0",
    implementationOwner: "harness/native correctness",
    description:
      "Rows that ran far enough to be incorrect, crash, or fail in the adapter before a narrower substrate was identified.",
  },
  {
    id: "typed-lane-boundary-leak",
    label: "Typed-lane boundary leaks",
    priority: "P0",
    implementationOwner: "SBBV lane verifier",
    description:
      "HyloValue or dynamic handles reached numeric or native-handle operations without the required dominating unbox guard.",
  },
  {
    id: "exception-completion-substrate",
    label: "Exception and completion substrate",
    priority: "P1",
    implementationOwner: "abrupt completion runtime",
    description:
      "Throw, catch, finally, assert.throws, and abrupt-completion propagation semantics.",
  },
  {
    id: "abstract-conversion-substrate",
    label: "Abstract conversion substrate",
    priority: "P1",
    implementationOwner: "central ECMAScript abstract operations",
    description:
      "ToPrimitive, ToNumber, ToString, ToPropertyKey, and completion-producing coercions.",
  },
  {
    id: "bigint-substrate",
    label: "BigInt substrate",
    priority: "P1",
    implementationOwner: "BigInt value representation and operators",
    description: "BigInt representation, coercion rejection, and operator dispatch.",
  },
  {
    id: "symbol-substrate",
    label: "Symbol substrate",
    priority: "P1",
    implementationOwner: "Symbol representation and property keys",
    description: "Symbol representation, conversion errors, and property-key semantics.",
  },
  {
    id: "property-model-substrate",
    label: "Property model substrate",
    priority: "P1",
    implementationOwner: "property descriptors and prototypes",
    description:
      "Descriptors, prototype lookup, own keys, delete, computed keys, and reflective property operations.",
  },
  {
    id: "array-iterator-destructuring-substrate",
    label: "Array, iterator, and destructuring substrate",
    priority: "P1",
    implementationOwner: "iterator and binding-pattern runtime",
    description: "Arrays, iterators, destructuring, spread, rest, and for-of semantics.",
  },
  {
    id: "function-call-constructor-substrate",
    label: "Function, call, and constructor substrate",
    priority: "P1",
    implementationOwner: "callable object runtime",
    description:
      "Function calls, this binding, classes, constructors, bound functions, and captured functions.",
  },
  {
    id: "module-runner-substrate",
    label: "Module runner substrate",
    priority: "P2",
    implementationOwner: "script/module runner coverage",
    description: "Module, import, export, and module-mode runner support.",
  },
  {
    id: "async-generator-substrate",
    label: "Async and generator substrate",
    priority: "P1",
    implementationOwner: "async/generator runtime",
    description: "Async functions, Promise jobs, generators, yield, and await semantics.",
  },
  {
    id: "eval-policy-substrate",
    label: "Eval policy substrate",
    priority: "P3",
    implementationOwner: "dynamic code policy",
    description: "eval and Function-constructor fallback or explicit exclusion policy.",
  },
  {
    id: "unsupported-p1-lowering",
    label: "Unsupported P1 lowering",
    priority: "P1",
    implementationOwner: "frontend/native lowering",
    description:
      "Executable forms blocked because the frontend or native lowering has no central implementation yet.",
  },
  {
    id: "strict-draft-out-of-scope",
    label: "Strict/draft out of scope",
    priority: "P3",
    implementationOwner: "coverage policy",
    description:
      "Rows excluded by strict-only policy, draft/pending status, or a deliberate standard-target boundary.",
  },
  {
    id: "unclassified-substrate",
    label: "Unclassified substrate",
    priority: "P2",
    implementationOwner: "classification debt",
    description: "Rows with no matching runtime or language category.",
  },
];

const CLUSTER_BY_ID = new Map(
  TEST262_SUBSTRATE_CLUSTER_DEFINITIONS.map((definition) => [definition.id, definition]),
);

const PRIORITY_RANK: Readonly<Record<Test262SubstratePriority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function normalizedHaystack(row: Test262SubstrateFrontierRow): string {
  return `${row.file}\n${row.slice ?? ""}\n${row.area ?? ""}\n${row.reason}`.toLowerCase();
}

function matchesAny(value: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

function isHardFailure(verdict: Test262FrontierVerdict): boolean {
  return (
    verdict === "adapter-failed" || verdict === "native-crash" || verdict === "native-incorrect"
  );
}

function definitionFor(id: Test262SubstrateClusterId): Test262SubstrateClusterDefinition {
  const definition = CLUSTER_BY_ID.get(id);
  if (definition === undefined) {
    throw new Error(`unknown test262 substrate cluster: ${id}`);
  }
  return definition;
}

export function classifyTest262SubstrateRow(
  row: Test262SubstrateFrontierRow,
): Test262ClassifiedSubstrateRow | undefined {
  if (row.verdict === "pass") return undefined;

  const haystack = normalizedHaystack(row);
  const clusterId = classifyClusterId(row, haystack);
  const definition = definitionFor(clusterId);
  return {
    ...row,
    clusterId,
    clusterLabel: definition.label,
    priority: definition.priority,
    implementationOwner: definition.implementationOwner,
  };
}

function classifyClusterId(
  row: Test262SubstrateFrontierRow,
  haystack: string,
): Test262SubstrateClusterId {
  if (
    matchesAny(haystack, [
      /\bhylovalue\b/,
      /\btyped[- ]lane\b/,
      /\bunbox(?:ed|ing)? guard\b/,
      /\bwithout (?:a )?dominating unbox\b/,
      /\bdyn(?:amic)? value\b.*\b(?:numeric|handle|pointer)\b/,
      /\bexpected (?:native )?(?:object|array|string)?\s*(?:handle|pointer)\b/,
    ])
  ) {
    return "typed-lane-boundary-leak";
  }

  if (isHardFailure(row.verdict)) {
    return "p0-hard-correctness-failure";
  }

  if (
    row.verdict === "skipped-by-policy" &&
    matchesAny(haystack, [
      /\bnon[- ]strict\b/,
      /\bnostrict\b/,
      /\bdraft\b/,
      /\bpending\b/,
      /\bproposal\b/,
      /\bout[- ]of[- ]scope\b/,
    ])
  ) {
    return "strict-draft-out-of-scope";
  }

  if (
    matchesAny(haystack, [
      /\bassert\.throws\b/,
      /\btest262error\b/,
      /\babrupt(?: completion)?\b/,
      /\bcompletion propagation\b/,
      /\bfinally\b/,
      /\bthrow statement\b/,
    ])
  ) {
    return "exception-completion-substrate";
  }

  if (matchesAny(haystack, [/\bsymbol\b/, /\bto symbol\b/, /\bwell-known symbol\b/])) {
    return "symbol-substrate";
  }

  if (
    matchesAny(haystack, [
      /\bto primitive\b/,
      /\btoprimitive\b/,
      /\bordinarytoprimitive\b/,
      /\bto number\b/,
      /\btonumber\b/,
      /\bto string\b/,
      /\btostring\b/,
      /\bto property key\b/,
      /\btopropertykey\b/,
      /\bvalueof\b/,
      /\bcoerc(?:e|ion)\b/,
      /\babstract (?:operation|conversion)\b/,
    ])
  ) {
    return "abstract-conversion-substrate";
  }

  if (matchesAny(haystack, [/\bbigint\b/, /\bto bigint\b/, /\bbigint64array\b/])) {
    return "bigint-substrate";
  }

  if (
    matchesAny(haystack, [
      /\barray\b/,
      /\biterator\b/,
      /\bgetiterator\b/,
      /\biterable\b/,
      /\bdestructur/,
      /\bspread\b/,
      /\brest\b/,
      /\bfor[- ]of\b/,
      /\/dstr\//,
    ])
  ) {
    return "array-iterator-destructuring-substrate";
  }

  if (
    matchesAny(haystack, [
      /\bdescriptor\b/,
      /\bprototype\b/,
      /\bown(?:property| keys?)\b/,
      /\bdefineproperty\b/,
      /\bgetownproperty\b/,
      /\bproperty\b/,
      /\bcomputed key\b/,
      /\bdelete\b/,
      /\breflect\./,
      /\bobject\./,
    ])
  ) {
    return "property-model-substrate";
  }

  if (
    matchesAny(haystack, [/\basync\b/, /\bpromise\b/, /\bgenerator\b/, /\byield\b/, /\bawait\b/])
  ) {
    return "async-generator-substrate";
  }

  if (
    matchesAny(haystack, [
      /\bmodule\b/,
      /\bimport\b/,
      /\bexport\b/,
      /test\/language\/module-code\//,
      /test\/language\/import\//,
      /test\/language\/export\//,
    ])
  ) {
    return "module-runner-substrate";
  }

  if (matchesAny(haystack, [/\beval\b/, /\bfunction constructor\b/, /\bnew function\b/])) {
    return "eval-policy-substrate";
  }

  if (
    matchesAny(haystack, [
      /\bunsupported\b/,
      /\bnot supported\b/,
      /\bnot implemented\b/,
      /\bno lowering\b/,
      /\blowering\b/,
      /\bunsupported .* form\b/,
    ])
  ) {
    return "unsupported-p1-lowering";
  }

  if (
    matchesAny(haystack, [
      /\bconstructor\b/,
      /\bclass\b/,
      /\bcall\b/,
      /\bthis\b/,
      /\bbound function\b/,
      /\bcaptured function\b/,
      /\bnew expression\b/,
    ])
  ) {
    return "function-call-constructor-substrate";
  }

  return "unclassified-substrate";
}

export function clusterTest262SubstrateFrontiers(
  rows: readonly Test262SubstrateFrontierRow[],
): Test262SubstrateClusterSummary {
  const classifiedRows = rows.flatMap((row) => {
    const classified = classifyTest262SubstrateRow(row);
    return classified === undefined ? [] : [classified];
  });
  const grouped = new Map<Test262SubstrateClusterId, Test262ClassifiedSubstrateRow[]>();
  for (const row of classifiedRows) {
    const rowsForCluster = grouped.get(row.clusterId) ?? [];
    rowsForCluster.push(row);
    grouped.set(row.clusterId, rowsForCluster);
  }

  const clusters = [...grouped.entries()]
    .map(([id, rowsForCluster]) => {
      const definition = definitionFor(id);
      return {
        ...definition,
        rowCount: rowsForCluster.length,
        verdictCounts: countVerdicts(rowsForCluster),
        reasonGroups: reasonGroups(rowsForCluster),
        rows: rowsForCluster.toSorted(compareClassifiedRows),
      };
    })
    .toSorted(compareClusters);

  return {
    classifiedRows: classifiedRows.toSorted(compareClassifiedRows),
    clusters,
  };
}

export function countVerdicts(
  rows: readonly Test262SubstrateFrontierRow[],
): Readonly<Record<Test262FrontierVerdict, number>> {
  const counts: Record<Test262FrontierVerdict, number> = {
    pass: 0,
    "adapter-failed": 0,
    "native-blocked": 0,
    "native-incorrect": 0,
    "native-crash": 0,
    "skipped-by-policy": 0,
    "skipped-unimplemented": 0,
  };
  for (const row of rows) {
    counts[row.verdict] += 1;
  }
  return counts;
}

function reasonGroups(
  rows: readonly Test262ClassifiedSubstrateRow[],
): readonly Test262SubstrateReasonGroup[] {
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const files = groups.get(row.reason) ?? [];
    files.push(row.file);
    groups.set(row.reason, files);
  }
  return [...groups.entries()]
    .map(([reason, files]) => ({
      reason,
      count: files.length,
      files: files.toSorted(),
    }))
    .toSorted((left, right) => right.count - left.count || left.reason.localeCompare(right.reason));
}

function compareClusters(left: Test262SubstrateCluster, right: Test262SubstrateCluster): number {
  return (
    PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] ||
    right.rowCount - left.rowCount ||
    left.label.localeCompare(right.label)
  );
}

function compareClassifiedRows(
  left: Test262ClassifiedSubstrateRow,
  right: Test262ClassifiedSubstrateRow,
): number {
  return (
    PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] ||
    left.clusterLabel.localeCompare(right.clusterLabel) ||
    left.file.localeCompare(right.file) ||
    left.reason.localeCompare(right.reason)
  );
}

interface Test262InventoryClusterDefinition {
  readonly id: string;
  readonly label: string;
}

function inventoryDefinition(id: string, label: string): Test262InventoryClusterDefinition {
  return { id, label };
}

function isBuiltInFamily(path: string, family: string): boolean {
  return path.includes(`test/built-ins/${family.toLowerCase()}/`);
}

function isAnyBuiltInFamily(path: string, families: readonly string[]): boolean {
  return families.some((family) => isBuiltInFamily(path, family));
}

function hasBuiltInFamilySuffix(path: string, suffix: string): boolean {
  return path.split("/").some((part) => part.toLowerCase().endsWith(suffix.toLowerCase()));
}

export function classifyTest262InventoryFile(file: string): Test262InventoryClusterDefinition {
  const path = file.toLowerCase();
  if (path.includes("bigint")) {
    return inventoryDefinition("bigint-inventory", "BigInt inventory");
  }
  if (path.includes("symbol")) {
    return inventoryDefinition("symbol-inventory", "Symbol inventory");
  }
  if (
    path.includes("/promise") ||
    path.includes("/async") ||
    path.includes("async-") ||
    path.includes("generator")
  ) {
    return inventoryDefinition(
      "async-generator-inventory",
      "Async, Promise, and generator inventory",
    );
  }
  if (path.includes("/iterator") || hasBuiltInFamilySuffix(path, "IteratorPrototype")) {
    return inventoryDefinition(
      "iterator-protocol-inventory",
      "Iterator protocol and iterator built-ins",
    );
  }
  if (isAnyBuiltInFamily(path, ["ArrayBuffer", "DataView", "SharedArrayBuffer", "Atomics"])) {
    return inventoryDefinition(
      "binary-buffer-concurrency-inventory",
      "Binary buffer and Atomics inventory",
    );
  }
  if (
    isBuiltInFamily(path, "Array") ||
    path.includes("typedarray") ||
    isAnyBuiltInFamily(path, [
      "Float16Array",
      "Float32Array",
      "Float64Array",
      "Int8Array",
      "Int16Array",
      "Int32Array",
      "Uint8Array",
      "Uint8ClampedArray",
      "Uint16Array",
      "Uint32Array",
    ])
  ) {
    return inventoryDefinition("array-builtins-inventory", "Array and typed-array built-ins");
  }
  if (
    path.includes("/destructuring/") ||
    path.includes("/dstr/") ||
    path.includes("/for-of/") ||
    path.includes("/spread/") ||
    path.includes("/rest/")
  ) {
    return inventoryDefinition(
      "iteration-destructuring-inventory",
      "Iteration, spread, rest, and destructuring",
    );
  }
  if (isAnyBuiltInFamily(path, ["Proxy", "Reflect"])) {
    return inventoryDefinition("proxy-reflect-inventory", "Proxy and Reflect inventory");
  }
  if (
    isBuiltInFamily(path, "Object") ||
    (!path.includes("test/built-ins/") && (path.includes("property") || path.includes("prototype")))
  ) {
    return inventoryDefinition(
      "property-object-inventory",
      "Object, property, and prototype inventory",
    );
  }
  if (
    path.includes("/function") ||
    path.includes("/class") ||
    path.includes("built-ins/function")
  ) {
    return inventoryDefinition(
      "function-class-inventory",
      "Function, this, constructor, and class inventory",
    );
  }
  if (
    isAnyBuiltInFamily(path, [
      "AggregateError",
      "Error",
      "EvalError",
      "RangeError",
      "ReferenceError",
      "SyntaxError",
      "TypeError",
      "URIError",
      "NativeErrors",
      "SuppressedError",
      "DisposableStack",
    ])
  ) {
    return inventoryDefinition(
      "error-completion-inventory",
      "Error object and completion inventory",
    );
  }
  if (isAnyBuiltInFamily(path, ["String", "RegExp"])) {
    return inventoryDefinition("string-regexp-inventory", "String and RegExp inventory");
  }
  if (
    isAnyBuiltInFamily(path, [
      "Map",
      "Set",
      "WeakMap",
      "WeakSet",
      "WeakRef",
      "FinalizationRegistry",
    ])
  ) {
    return inventoryDefinition(
      "collections-inventory",
      "Map, Set, WeakRef, and collection inventory",
    );
  }
  if (isAnyBuiltInFamily(path, ["Number", "Math", "parseFloat", "parseInt", "isFinite", "isNaN"])) {
    return inventoryDefinition("numeric-builtins-inventory", "Number and Math built-ins");
  }
  if (isAnyBuiltInFamily(path, ["Date", "Intl", "Temporal"])) {
    return inventoryDefinition(
      "date-temporal-intl-inventory",
      "Date, Temporal, and Intl inventory",
    );
  }
  if (isAnyBuiltInFamily(path, ["JSON", "structuredClone"])) {
    return inventoryDefinition("serialization-inventory", "JSON and structured data inventory");
  }
  if (
    isAnyBuiltInFamily(path, [
      "Boolean",
      "global",
      "decodeURI",
      "decodeURIComponent",
      "encodeURI",
      "encodeURIComponent",
      "Infinity",
      "NaN",
      "undefined",
    ])
  ) {
    return inventoryDefinition(
      "primitive-global-inventory",
      "Primitive wrapper and global intrinsic inventory",
    );
  }
  if (path.includes("/expressions/")) {
    return inventoryDefinition(
      "expression-operators-inventory",
      "Expression operators and abstract conversions",
    );
  }
  if (path.includes("/statements/try") || path.includes("throw")) {
    return inventoryDefinition("exception-inventory", "Exception and completion inventory");
  }
  if (isAnyBuiltInFamily(path, ["ShadowRealm", "eval"])) {
    return inventoryDefinition("eval-realm-policy-inventory", "Eval and realm policy inventory");
  }
  if (path.includes("built-ins/")) {
    return inventoryDefinition("builtins-inventory", "Remaining built-ins inventory");
  }
  return inventoryDefinition("language-surface-inventory", "Remaining language surface inventory");
}

export function clusterTest262InventoryFiles(
  files: readonly string[],
): readonly Test262InventoryCluster[] {
  const grouped = new Map<
    string,
    { definition: Test262InventoryClusterDefinition; files: string[] }
  >();
  for (const file of files) {
    const definition = classifyTest262InventoryFile(file);
    const group = grouped.get(definition.id) ?? { definition, files: [] };
    group.files.push(file);
    grouped.set(definition.id, group);
  }
  return [...grouped.values()]
    .map(({ definition, files: groupFiles }) => ({
      id: definition.id,
      label: definition.label,
      rowCount: groupFiles.length,
      examples: groupFiles.toSorted().slice(0, 8),
    }))
    .toSorted((left, right) => right.rowCount - left.rowCount || left.id.localeCompare(right.id));
}
