import type { SimdTypeDecl } from "../config.ts";

export const FRONTEND_PROGRAM_SCHEMA_VERSION = "hylo.frontend.program.v1";

/** A config-declared SIMD type that is actually declared in the transformed
 *  source: the shape from `simdTypes` plus the type's name. The frontend will
 *  use these to mark instances; the backend ignores the field until it consumes
 *  the marking. */
export type P1SimdTypeFact = SimdTypeDecl & { readonly name: string };

export interface P1ExecutableExportOptions {
  readonly name: string;
  readonly entryName?: string;
  readonly expected: number;
}

export interface P1ExecutableExport {
  readonly schemaVersion: typeof FRONTEND_PROGRAM_SCHEMA_VERSION;
  readonly name: string;
  readonly expected: number;
  readonly nativeAccessSummary: readonly string[];
  readonly nativeMetadataSummary: readonly string[];
  readonly nativeParallelSummary: readonly string[];
  /** Config-declared SIMD types present in the source (C7 step 2). */
  readonly simdTypes: readonly P1SimdTypeFact[];
  readonly functions: readonly P1ExecutableFunction[];
  readonly entry: P1ExecutableFunction;
}

export interface P1ExecutableFunction {
  readonly name: string;
  readonly params: readonly string[];
  /** S3 closure environment layout. The physical environment parameter is
   * present in `params`; capture reads remain explicit `env-load` operations. */
  readonly environment?: readonly P1ExecutableClosureCapture[];
  readonly paramStructArrays?: readonly P1ExecutableStructArrayFact[];
  readonly returnStructArrayFields?: readonly string[];
  /** Where this function starts in the original TypeScript, taken from the first
   *  statement that carries a position. DWARF needs a file and a line per
   *  subprogram before any line table means anything, and statement spans are
   *  the only source of either. */
  readonly span?: P1SourceSpan;
  readonly statements: readonly P1ExecutableStmt[];
}

export interface P1ExecutableStructArrayFact {
  readonly name: string;
  readonly fields: readonly string[];
}

export interface P1ExecutableClosureCapture {
  readonly name: string;
  readonly slot: number;
  readonly hyloAbi: boolean;
  /** Mutable captures occupy a shared S3 lexical cell. */
  readonly mutable?: boolean;
}

export type P1ExecutableClosureValueCapture =
  | { readonly mode: "value"; readonly value: P1ExecutableExpr }
  | { readonly mode: "cell"; readonly cell: P1ExecutableExpr };

export type P1ExecutableExpr =
  | { readonly op: "const"; readonly value: number }
  | { readonly op: "undefined" }
  | { readonly op: "tag"; readonly value: string }
  | { readonly op: "var"; readonly name: string }
  | {
      readonly op: "call";
      readonly callee: string;
      readonly args: readonly P1ExecutableExpr[];
    }
  | {
      readonly op: "intrinsic";
      readonly intrinsic:
        | "math-abs"
        | "math-atan2"
        | "math-ceil"
        | "math-cos"
        | "math-floor"
        | "math-fround"
        | "math-hypot"
        | "math-imul"
        | "math-max"
        | "math-min"
        | "math-pow"
        | "math-round"
        | "math-sin"
        | "math-sqrt"
        | "math-tan"
        | "math-trunc"
        | "math-sign"
        | "number-is-nan"
        | "number-is-finite"
        | "global-is-nan"
        | "global-is-finite"
        | "rng-xoshiro256pp"
        | "dyn-box-tag"
        | "dyn-box-number"
        | "dyn-to-property-key-number"
        | "dyn-to-property-key"
        | "dyn-box-object"
        | "dyn-unbox-object"
        | "dyn-box-array"
        | "dyn-unbox-array"
        | "dyn-box-bool"
        | "dyn-box-null"
        | "dyn-box-undefined"
        | "dyn-box-symbol-iterator"
        | "dyn-box-symbol-to-primitive"
        | "dyn-box-static-symbol"
        | "dyn-obj-create"
        | "dyn-obj-create-with-proto"
        | "dyn-get"
        | "dyn-slot"
        | "dyn-slot-get"
        | "dyn-slot-set"
        | "dyn-get-value"
        | "dyn-get-own-property-descriptor"
        | "dyn-to-number"
        | "dyn-to-boolean"
        | "dyn-typeof"
        | "dyn-is-array"
        | "dyn-private-get"
        | "dyn-private-set"
        | "dyn-private-define"
        | "dyn-private-has"
        | "dyn-private-define-accessor"
        | "dyn-invoke"
        | "dyn-receiver-handle"
        | "dyn-has-own-value"
        | "dyn-delete-value"
        | "dyn-get-own-property-descriptor-value"
        | "dyn-add"
        | "dyn-less-than"
        | "dyn-less-than-eq"
        | "dyn-greater-than"
        | "dyn-greater-than-eq"
        | "dyn-assume-hylo"
        | "dyn-set"
        | "dyn-define-property"
        | "dyn-define-accessor"
        | "dyn-delete"
        | "dyn-has"
        | "dyn-has-own"
        | "dyn-own-keys-count"
        | "dyn-own-keys-get"
        | "dyn-is-undefined"
        | "dyn-call-fn"
        | "dyn-call-hylo"
        | "dyn-call-method"
        | "dyn-cell-create"
        | "dyn-cell-get"
        | "dyn-cell-set"
        | "dyn-env-cell"
        | "dyn-env-get"
        | "dyn-env-get-number"
        | "dyn-env-set"
        | "dyn-strict-eq"
        | "dyn-strict-ne"
        | "dyn-same-value";
      readonly args: readonly P1ExecutableExpr[];
    }
  | {
      /** S2a: produce a FUNCTION-tagged callable descriptor for a named function. */
      readonly op: "fn-val";
      readonly name: string;
      readonly arity: number;
      readonly alwaysThrows: boolean;
      /** The generic HyloValue ABI, distinct from the f64 number ABI. */
      readonly hyloAbi: boolean;
      /** This function value receives an ordinary-object receiver as its first
       * physical HyloValue parameter. `arity` remains the source-visible user
       * argument count. */
      readonly receiver: boolean;
    }
  | {
      /** S3: a callable code pointer paired with its lexical environment. */
      readonly op: "closure-val";
      readonly name: string;
      readonly arity: number;
      readonly alwaysThrows: boolean;
      readonly hyloAbi: boolean;
      readonly receiver: boolean;
      readonly captures: readonly P1ExecutableClosureValueCapture[];
    }
  | {
      /** Read one immutable lexical-environment slot. */
      readonly op: "env-load";
      readonly environment: P1ExecutableExpr;
      readonly slot: number;
      /** False keeps proven numeric captures in the direct f64 lane. */
      readonly hyloAbi: boolean;
    }
  | {
      readonly op: "record";
      readonly fields: readonly P1ExecutableRecordField[];
      /** Present when the record's declared type is a config-declared SIMD type;
       *  the backend packs it into a vector register (C7). */
      readonly simd?: SimdTypeDecl;
    }
  | {
      readonly op: "field";
      readonly target: P1ExecutableExpr;
      readonly field: string;
    }
  | {
      readonly op: "pair-key";
      readonly left: P1ExecutableExpr;
      readonly right: P1ExecutableExpr;
    }
  | {
      readonly op: "array";
      readonly elements: readonly P1ExecutableExpr[];
      readonly capacity?: number;
      readonly capacityExpr?: P1ExecutableExpr;
    }
  /** A dense array whose elements are canonical HyloValues, never raw f64s. */
  | {
      readonly op: "hylo-array";
      readonly elements: readonly P1ExecutableExpr[];
      readonly capacity?: number;
      readonly capacityExpr?: P1ExecutableExpr;
    }
  /** Ordinary dyn-object string-key enumeration result: a first-class HyloValue array. */
  | {
      readonly op: "dyn-own-property-names";
      readonly target: P1ExecutableExpr;
      readonly mode?: "own-property-names" | "own-property-symbols" | "enumerable-property-names";
    }
  | {
      readonly op: "struct-array";
      readonly fields: readonly string[];
      readonly capacity?: number;
      readonly capacityExpr?: P1ExecutableExpr;
    }
  | { readonly op: "map"; readonly capacity?: number }
  | { readonly op: "set"; readonly capacity?: number }
  | {
      readonly op: "string-map";
    }
  | {
      readonly op: "string-template";
      readonly parts: readonly P1ExecutableStringTemplatePart[];
    }
  | {
      readonly op: "index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
    }
  | {
      readonly op: "static-array-index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
    }
  | {
      readonly op: "hylo-index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
    }
  | {
      readonly op: "hylo-array-length";
      readonly target: P1ExecutableExpr;
    }
  | {
      readonly op: "hylo-array-same-value";
      readonly left: P1ExecutableExpr;
      readonly right: P1ExecutableExpr;
    }
  | {
      readonly op: "struct-index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly fields: readonly string[];
    }
  | {
      readonly op: "struct-field";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly field: string;
      readonly fields: readonly string[];
    }
  | {
      readonly op: "update";
      readonly name: string;
      readonly delta: 1 | -1;
      readonly result: "previous" | "next";
    }
  | {
      readonly op: "method";
      readonly target: P1ExecutableExpr;
      readonly method:
        | "map-get"
        | "map-set"
        | "map-values"
        | "set-values"
        | "set-add"
        | "container-delete"
        | "array-pop"
        | "array-index-of"
        | "array-includes"
        | "array-slice"
        | "array-concat"
        | "map-has"
        | "string-map-get"
        | "string-map-has"
        | "string-map-set"
        | "string-map-delete"
        | "string-map-size";
      readonly args: readonly P1ExecutableExpr[];
    }
  | {
      readonly op: "conditional";
      readonly condition: P1ExecutableExpr;
      readonly whenTrue: P1ExecutableExpr;
      readonly whenFalse: P1ExecutableExpr;
    }
  | {
      readonly op: "logical-and" | "logical-or";
      readonly left: P1ExecutableExpr;
      readonly right: P1ExecutableExpr;
    }
  | {
      readonly op: "logical-not";
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op:
        | "add"
        | "sub"
        | "mul"
        | "div"
        | "mod"
        | "positive-mod"
        | "positive-int-mod"
        | "bit-and"
        | "bit-or"
        | "bit-xor"
        | "left-shift"
        | "signed-right-shift"
        | "unsigned-right-shift"
        | "positive-int-bit-and"
        | "positive-int-bit-or"
        | "positive-int-bit-xor"
        | "positive-int-left-shift"
        | "positive-int-signed-right-shift"
        | "positive-int-unsigned-right-shift"
        | "lt"
        | "lte"
        | "gt"
        | "gte"
        | "eq"
        | "ne";
      readonly left: P1ExecutableExpr;
      readonly right: P1ExecutableExpr;
    };

export interface P1ExecutableRecordField {
  readonly name: string;
  readonly value: P1ExecutableExpr;
}

export type P1ExecutableStringTemplatePart =
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "number"; readonly expr: P1ExecutableExpr };

/**
 * Where a statement came from in the original TypeScript source.
 *
 * Carried unconditionally. It costs compile-time memory only and never reaches
 * the running program, so it is not gated on a debug mode. The backend decides
 * whether to turn it into DWARF; diagnostics and error messages want it either
 * way. Threading it later would mean revisiting every lowering site, so it is
 * cheaper to reserve the field while the IR is still malleable.
 *
 * Lines and columns are 1-based, matching what debuggers and editors expect.
 */
export interface P1SourceSpan {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** A lowered statement, plus the source position it was lowered from. */
export type P1ExecutableStmt = P1ExecutableStmtShape & { readonly span?: P1SourceSpan };

type P1ExecutableStmtShape =
  | {
      readonly op: "let";
      readonly name: string;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "assign";
      readonly name: string;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "call";
      readonly callee: string;
      readonly args: readonly P1ExecutableExpr[];
    }
  | {
      readonly op: "assign-field";
      readonly target: P1ExecutableExpr;
      readonly field: string;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "assign-index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "static-assign-index";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "static-assign-index-no-length";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "assign-struct-field";
      readonly target: P1ExecutableExpr;
      readonly index: P1ExecutableExpr;
      readonly field: string;
      readonly fields: readonly string[];
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "method";
      readonly target: P1ExecutableExpr;
      readonly method:
        | "array-push"
        | "array-splice"
        | "array-pop"
        | "map-set"
        | "set-add"
        | "container-delete"
        | "string-map-set"
        | "string-map-delete";
      readonly args: readonly P1ExecutableExpr[];
    }
  | {
      readonly op: "struct-array-push";
      readonly target: P1ExecutableExpr;
      readonly fields: readonly string[];
      readonly value: P1ExecutableExpr;
    }
  | {
      readonly op: "struct-array-push-fields";
      readonly target: P1ExecutableExpr;
      readonly fields: readonly string[];
      readonly values: readonly P1ExecutableRecordField[];
    }
  | {
      /** A whole-lifetime closed-buffer proof established both the native
       * capacity and that this numeric append cannot overflow it.  This is
       * deliberately distinct from Array.prototype.push: S1 emits a direct
       * store/length increment with no tag, capacity, or element-width path. */
      readonly op: "static-array-push";
      readonly target: P1ExecutableExpr;
      readonly value: P1ExecutableExpr;
    }
  | { readonly op: "block"; readonly statements: readonly P1ExecutableStmt[] }
  | {
      readonly op: "if";
      readonly condition: P1ExecutableExpr;
      readonly thenStatements: readonly P1ExecutableStmt[];
      readonly elseStatements: readonly P1ExecutableStmt[];
    }
  | {
      readonly op: "while";
      readonly condition: P1ExecutableExpr;
      readonly bodyStatements: readonly P1ExecutableStmt[];
      /** Set when this loop (a desugared counted `for`) was proven to allocate only
       *  iteration-local transients — every arena allocation in the body dies at the
       *  iteration boundary and none escapes. The backend may reset the bump arena
       *  to its pre-body high-water mark each iteration (B4 frame-scoped reset),
       *  bounding arena growth to one iteration's allocation. */
      readonly frameScoped?: boolean;
    }
  | {
      readonly op: "parallel-for";
      readonly target: string;
      readonly index: string;
      readonly readFields: readonly string[];
      readonly writeFields: readonly string[];
      readonly condition: P1ExecutableExpr;
      readonly bodyStatements: readonly P1ExecutableStmt[];
      /** Set when this parallel-for body allocates only iteration-local transients
       *  (the same B4 escape proof as the `while` `frameScoped` flag). The backend's
       *  third dispatch path runs such a loop as worker-pool chunks WITHOUT the
       *  `llvm.loop.parallel_accesses` vectorization tag — the per-iteration arena
       *  bump is loop-carried, so the body is parallel across workers (each owns a
       *  private arena, B5) but must not be marked vectorizable within a worker. */
      readonly frameScoped?: boolean;
    }
  | {
      readonly op: "do-while";
      readonly bodyStatements: readonly P1ExecutableStmt[];
      readonly condition: P1ExecutableExpr;
    }
  | { readonly op: "break" }
  | { readonly op: "continue" }
  | { readonly op: "return"; readonly value: P1ExecutableExpr }
  | { readonly op: "throw"; readonly value: P1ExecutableExpr }
  | {
      readonly op: "try-catch";
      readonly tryBody: readonly P1ExecutableStmt[];
      readonly catchName: string;
      readonly catchBody: readonly P1ExecutableStmt[];
    };
