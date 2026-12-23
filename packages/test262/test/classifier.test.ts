import { describe, expect, it } from "vitest";
import {
  TEST262_SUBSTRATE_CLUSTER_DEFINITIONS,
  classifyTest262SubstrateRow,
  classifyTest262InventoryFile,
  clusterTest262InventoryFiles,
  clusterTest262SubstrateFrontiers,
} from "../src/classifier.ts";

describe("test262 substrate classifier", () => {
  it("keeps one explicit definition for every required substrate family", () => {
    expect(TEST262_SUBSTRATE_CLUSTER_DEFINITIONS.map((cluster) => cluster.id)).toEqual([
      "p0-hard-correctness-failure",
      "typed-lane-boundary-leak",
      "exception-completion-substrate",
      "abstract-conversion-substrate",
      "bigint-substrate",
      "symbol-substrate",
      "property-model-substrate",
      "array-iterator-destructuring-substrate",
      "function-call-constructor-substrate",
      "module-runner-substrate",
      "async-generator-substrate",
      "eval-policy-substrate",
      "unsupported-p1-lowering",
      "strict-draft-out-of-scope",
      "unclassified-substrate",
    ]);
  });

  it("classifies non-pass rows by central substrate instead of only file path", () => {
    const examples = [
      {
        file: "test/language/expressions/addition/toprimitive-object.js",
        verdict: "native-blocked" as const,
        reason: "missing ToPrimitive completion record",
        expected: "abstract-conversion-substrate",
      },
      {
        file: "test/language/expressions/addition/bigint.js",
        verdict: "native-blocked" as const,
        reason: "BigInt operator dispatch is not implemented",
        expected: "bigint-substrate",
      },
      {
        file: "test/language/expressions/addition/symbol-to-prim.js",
        verdict: "native-blocked" as const,
        reason: "Symbol ToPrimitive conversion must throw",
        expected: "symbol-substrate",
      },
      {
        file: "test/language/expressions/delete/delete-field.js",
        verdict: "native-blocked" as const,
        reason: "delete needs property descriptor semantics",
        expected: "property-model-substrate",
      },
      {
        file: "test/language/statements/try/dstr/ary-ptrn-rest-id.js",
        verdict: "native-blocked" as const,
        reason: "array rest destructuring needs iterator close",
        expected: "array-iterator-destructuring-substrate",
      },
      {
        file: "test/language/statements/try/cptn-finally.js",
        verdict: "native-blocked" as const,
        reason: "finally abrupt completion propagation missing",
        expected: "exception-completion-substrate",
      },
      {
        file: "test/language/expressions/call/this-value.js",
        verdict: "native-blocked" as const,
        reason: "this binding for function call is not lowered",
        expected: "function-call-constructor-substrate",
      },
      {
        file: "test/language/module-code/import-bound-name.js",
        verdict: "skipped-by-policy" as const,
        reason: "module runner not wired",
        expected: "module-runner-substrate",
      },
      {
        file: "test/language/statements/async-function/await-value.js",
        verdict: "native-blocked" as const,
        reason: "async Promise job queue missing",
        expected: "async-generator-substrate",
      },
      {
        file: "test/language/global-code/eval-direct.js",
        verdict: "skipped-by-policy" as const,
        reason: "eval fallback policy not selected",
        expected: "eval-policy-substrate",
      },
      {
        file: "test/language/statements/with/scope.js",
        verdict: "native-blocked" as const,
        reason: "unsupported statement form in native lowering",
        expected: "unsupported-p1-lowering",
      },
      {
        file: "test/language/annexB/legacy.js",
        verdict: "skipped-by-policy" as const,
        reason: "non-strict-only test",
        expected: "strict-draft-out-of-scope",
      },
      {
        file: "test/built-ins/Temporal/plain-date/basic.js",
        verdict: "skipped-by-policy" as const,
        reason: "draft proposal row",
        expected: "strict-draft-out-of-scope",
      },
      {
        file: "test/language/unknown/frontier.js",
        verdict: "native-blocked" as const,
        reason: "new frontier text",
        expected: "unclassified-substrate",
      },
    ];

    for (const example of examples) {
      expect(classifyTest262SubstrateRow(example)?.clusterId).toBe(example.expected);
    }
  });

  it("keeps P0 hard failures and lane leaks ahead of high-count P1 clusters", () => {
    const summary = clusterTest262SubstrateFrontiers([
      {
        file: "test/language/pass.js",
        verdict: "pass",
        reason: "ok",
      },
      {
        file: "test/language/expressions/addition/to-number-1.js",
        verdict: "native-blocked",
        reason: "ToNumber object conversion missing",
      },
      {
        file: "test/language/expressions/addition/to-number-2.js",
        verdict: "native-blocked",
        reason: "ToNumber object conversion missing",
      },
      {
        file: "test/language/runtime/lane.js",
        verdict: "native-blocked",
        reason: "HyloValue reached numeric op without dominating unbox guard",
      },
      {
        file: "test/language/runtime/crash.js",
        verdict: "native-crash",
        reason: "process terminated",
      },
    ]);

    expect(summary.classifiedRows.map((row) => row.file)).not.toContain("test/language/pass.js");
    expect(summary.clusters.map((cluster) => cluster.id)).toEqual([
      "p0-hard-correctness-failure",
      "typed-lane-boundary-leak",
      "abstract-conversion-substrate",
    ]);
    expect(summary.clusters[0]).toMatchObject({
      priority: "P0",
      rowCount: 1,
      verdictCounts: { "native-crash": 1 },
    });
    expect(summary.clusters[2]).toMatchObject({
      priority: "P1",
      rowCount: 2,
      reasonGroups: [
        {
          reason: "ToNumber object conversion missing",
          count: 2,
          files: [
            "test/language/expressions/addition/to-number-1.js",
            "test/language/expressions/addition/to-number-2.js",
          ],
        },
      ],
    });
  });

  it("clusters unobserved inventory by scheduling substrate", () => {
    expect(
      classifyTest262InventoryFile("test/language/expressions/addition/bigint.js"),
    ).toMatchObject({
      id: "bigint-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/Array/prototype/map/basic.js"),
    ).toMatchObject({
      id: "array-builtins-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/ArrayBuffer/basic.js")).toMatchObject({
      id: "binary-buffer-concurrency-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/Uint8Array/prototype/map/basic.js"),
    ).toMatchObject({
      id: "array-builtins-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/ArrayIteratorPrototype/next/basic.js"),
    ).toMatchObject({
      id: "iterator-protocol-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/Proxy/get/basic.js")).toMatchObject({
      id: "proxy-reflect-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/AggregateError/basic.js")).toMatchObject({
      id: "error-completion-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/NativeErrors/SyntaxError/basic.js"),
    ).toMatchObject({
      id: "error-completion-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/RegExp/prototype/test/basic.js"),
    ).toMatchObject({
      id: "string-regexp-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/Map/prototype/set/basic.js")).toMatchObject(
      {
        id: "collections-inventory",
      },
    );
    expect(classifyTest262InventoryFile("test/built-ins/Math/sin/basic.js")).toMatchObject({
      id: "numeric-builtins-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/Date/parse/basic.js")).toMatchObject({
      id: "date-temporal-intl-inventory",
    });
    expect(
      classifyTest262InventoryFile("test/built-ins/Temporal/PlainDate/basic.js"),
    ).toMatchObject({
      id: "date-temporal-intl-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/decodeURI/basic.js")).toMatchObject({
      id: "primitive-global-inventory",
    });
    expect(classifyTest262InventoryFile("test/built-ins/JSON/parse/basic.js")).toMatchObject({
      id: "serialization-inventory",
    });

    const clusters = clusterTest262InventoryFiles([
      "test/language/expressions/addition/add.js",
      "test/language/expressions/multiplication/multiply.js",
      "test/built-ins/Array/prototype/map/basic.js",
      "test/built-ins/Array/prototype/filter/basic.js",
      "test/built-ins/String/prototype/includes/basic.js",
      "test/built-ins/RegExp/prototype/exec/basic.js",
      "test/language/statements/for-of/array.js",
    ]);

    expect(clusters.map((cluster) => [cluster.id, cluster.rowCount])).toEqual([
      ["array-builtins-inventory", 2],
      ["expression-operators-inventory", 2],
      ["string-regexp-inventory", 2],
      ["iteration-destructuring-inventory", 1],
    ]);
  });
});
