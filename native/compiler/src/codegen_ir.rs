use std::collections::{HashMap, HashSet};
use std::fmt;

use serde::Deserialize;

pub const CODEGEN_IR_VERSION: &str = "hylo.codegen.ir.v1";
pub const CODEGEN_IR_MAX_LOOP_STEPS: usize = 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct P2ExecutableIr {
    pub schema_version: &'static str,
    pub name: String,
    pub expected: i64,
    pub functions: Vec<P2IrFunction>,
    pub entry: P2IrFunction,
}

impl P2ExecutableIr {
    pub fn summary(&self) -> String {
        let metrics = self.metrics();
        format!(
            "codegen-ir schema={} entry={} locals={} statements={} expressions={} expected={}",
            self.schema_version,
            self.entry.name,
            metrics.locals,
            metrics.statements,
            metrics.expressions,
            self.expected,
        )
    }

    pub fn metrics(&self) -> P2IrMetrics {
        let mut metrics = P2IrMetrics::default();
        for function in &self.functions {
            for statement in &function.body {
                count_statement(statement, &mut metrics);
            }
        }
        for statement in &self.entry.body {
            count_statement(statement, &mut metrics);
        }
        metrics
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct P2IrFunction {
    pub name: String,
    pub params: Vec<String>,
    pub body: Vec<P2IrStmt>,
    /// Where this function starts in the original TypeScript, so the backend can
    /// emit a DISubprogram that points at real source.
    pub span: Option<P2IrSourceSpan>,
}

/// A source position from the original TypeScript. 1-based, as debuggers expect.
#[derive(Clone, Debug, PartialEq)]
pub struct P2IrSourceSpan {
    pub file: String,
    pub line: u32,
    pub column: u32,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum DynOwnPropertyNamesMode {
    #[default]
    OwnPropertyNames,
    OwnPropertySymbols,
    EnumerablePropertyNames,
}

#[derive(Clone, Debug, PartialEq)]
pub enum P2IrStmt {
    /// Metadata only: moves the builder's current debug location so following
    /// instructions attribute to this source line. Emits no instruction, so
    /// generated code is byte-identical with and without debug info.
    DebugLine { line: u32, column: u32 },
    Let {
        name: String,
        value: P2IrExpr,
    },
    Assign {
        name: String,
        value: P2IrExpr,
    },
    Call {
        callee: String,
        args: Vec<P2IrExpr>,
    },
    AssignField {
        target: P2IrExpr,
        field: String,
        value: P2IrExpr,
    },
    AssignIndex {
        target: P2IrExpr,
        index: P2IrExpr,
        value: P2IrExpr,
    },
    StaticAssignIndex {
        target: P2IrExpr,
        index: P2IrExpr,
        value: P2IrExpr,
    },
    StaticAssignIndexNoLength {
        target: P2IrExpr,
        index: P2IrExpr,
        value: P2IrExpr,
    },
    AssignStructField {
        target: P2IrExpr,
        index: P2IrExpr,
        field: String,
        fields: Vec<String>,
        value: P2IrExpr,
    },
    Method {
        target: P2IrExpr,
        method: P2IrMethod,
        args: Vec<P2IrExpr>,
    },
    /// Proven-static numeric-array append. This carries the frontend's
    /// whole-lifetime capacity certificate and is verified as
    /// NativeHandle × numeric-scalar before direct native lowering.
    StaticArrayPush {
        target: P2IrExpr,
        value: P2IrExpr,
    },
    StructArrayPush {
        target: P2IrExpr,
        fields: Vec<String>,
        value: P2IrExpr,
    },
    StructArrayPushFields {
        target: P2IrExpr,
        fields: Vec<String>,
        values: Vec<P2IrRecordField>,
    },
    Block {
        body: Vec<P2IrStmt>,
    },
    If {
        condition: P2IrExpr,
        then_body: Vec<P2IrStmt>,
        else_body: Vec<P2IrStmt>,
    },
    While {
        condition: P2IrExpr,
        body: Vec<P2IrStmt>,
        /// B4: reset the bump arena to its pre-body offset each iteration (the body
        /// allocates only iteration-local transients, proven by the frontend).
        frame_scoped: bool,
    },
    ParallelFor {
        target: String,
        index: String,
        read_fields: Vec<String>,
        write_fields: Vec<String>,
        condition: P2IrExpr,
        body: Vec<P2IrStmt>,
        /// B5 step 3b: the body allocates only iteration-local transients (proven by
        /// the frontend's B4 escape analysis). Dispatched as worker-pool chunks with
        /// per-worker arenas, WITHOUT the `llvm.loop.parallel_accesses` vectorize tag.
        frame_scoped: bool,
    },
    DoWhile {
        body: Vec<P2IrStmt>,
        condition: P2IrExpr,
    },
    Break,
    Continue,
    Return {
        value: P2IrExpr,
    },
    Throw {
        value: P2IrExpr,
    },
    TryCatch {
        try_body: Vec<P2IrStmt>,
        catch_name: String,
        catch_body: Vec<P2IrStmt>,
    },
}

/// Precision of a SIMD-marked value: f64 packs to `.2d` (2-wide), f32 to `.4s`
/// (4-wide, C8). Carried from the frontend's config-declared SIMD type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SimdPrecision {
    F32,
    F64,
}

/// A SIMD marking on a record value (C7): the record is packed into a vector
/// register rather than a heap aggregate. Built from `P1SimdMarking` during the
/// P1->P2 lowering.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SimdMarking {
    Vector {
        lanes: u32,
        precision: SimdPrecision,
    },
    Matrix {
        rows: u32,
        cols: u32,
        precision: SimdPrecision,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum P2IrExpr {
    Const(f64),
    Undefined,
    Tag(String),
    Local(String),
    Call {
        callee: String,
        args: Vec<P2IrExpr>,
    },
    Intrinsic {
        intrinsic: P2IrIntrinsic,
        args: Vec<P2IrExpr>,
    },
    Record {
        fields: Vec<P2IrRecordField>,
        /// Present when the record is a config-declared SIMD type; the backend
        /// lowers it to a packed vector register instead of a heap aggregate.
        simd: Option<SimdMarking>,
    },
    Field {
        target: Box<P2IrExpr>,
        field: String,
    },
    StructField {
        target: Box<P2IrExpr>,
        index: Box<P2IrExpr>,
        field: String,
        fields: Vec<String>,
    },
    PairKey {
        left: Box<P2IrExpr>,
        right: Box<P2IrExpr>,
    },
    Array {
        elements: Vec<P2IrExpr>,
        capacity: Option<u64>,
        capacity_expr: Option<Box<P2IrExpr>>,
    },
    /// Native arena array whose elements are canonical HyloValues.
    ///
    /// This is deliberately distinct from `Array`: the physical storage is the
    /// same width-one f64 arena layout, but ordinary `Array` has the numeric
    /// element contract while this variant preserves tagged ECMAScript values.
    HyloArray {
        elements: Vec<P2IrExpr>,
        capacity: Option<u64>,
        capacity_expr: Option<Box<P2IrExpr>>,
    },
    StructArray {
        fields: Vec<String>,
        capacity: Option<u64>,
        capacity_expr: Option<Box<P2IrExpr>>,
    },
    Map,
    Set,
    /// Native numeric-keyed insertion-ordered map with a proven static backing
    /// capacity. The backend stores this capacity in the map header and all
    /// hash/probe/order-index paths read it from the handle.
    MapWithCapacity {
        capacity: u64,
    },
    /// Native numeric set with a proven static backing capacity. Sets use the
    /// same physical table as maps with the key repeated as the value.
    SetWithCapacity {
        capacity: u64,
    },
    /// Allocate a new string-keyed insertion-ordered map (Tier 3, Zig runtime).
    /// Returns an i64 handle stored as an f64 (via sitofp) so it can live in
    /// the existing f64 local-variable model.
    StringMap,
    /// Format a string from literal segments and runtime number values, intern it,
    /// and return the stable string ID as an f64 (sitofp from i64).
    /// Used to lower template literals like `n${id}` where `id` is a number.
    StringTemplate {
        parts: Vec<StringTemplatePart>,
    },
    Index {
        target: Box<P2IrExpr>,
        index: Box<P2IrExpr>,
    },
    /// Range-certified S1 numeric-array read. This is selected only by the
    /// frontend dense-index proof and must stay on the direct native path.
    StaticArrayIndex {
        target: Box<P2IrExpr>,
        index: Box<P2IrExpr>,
    },
    /// Read one canonical HyloValue from a `HyloArray`.
    HyloIndex {
        target: Box<P2IrExpr>,
        index: Box<P2IrExpr>,
    },
    /// Read the logical element count from a `HyloArray`.
    HyloArrayLength {
        target: Box<P2IrExpr>,
    },
    /// Materialize the exact own string-key sequence of an ordinary dynamic
    /// object. Symbols are excluded, matching Object.getOwnPropertyNames.
    DynOwnPropertyNames {
        target: Box<P2IrExpr>,
        mode: DynOwnPropertyNamesMode,
    },
    /// Exact SameValue element comparison for two HyloValue arrays.
    ///
    /// This is the native implementation of the Test262 compareArray harness
    /// primitive and remains useful for closed program array comparisons.
    HyloArraySameValue {
        left: Box<P2IrExpr>,
        right: Box<P2IrExpr>,
    },
    StructIndex {
        target: Box<P2IrExpr>,
        index: Box<P2IrExpr>,
        fields: Vec<String>,
    },
    Update {
        name: String,
        delta: f64,
        result: P2IrUpdateResult,
    },
    Method {
        target: Box<P2IrExpr>,
        method: P2IrMethod,
        args: Vec<P2IrExpr>,
    },
    Conditional {
        condition: Box<P2IrExpr>,
        when_true: Box<P2IrExpr>,
        when_false: Box<P2IrExpr>,
    },
    Logical {
        op: P2IrLogicalOp,
        left: Box<P2IrExpr>,
        right: Box<P2IrExpr>,
    },
    Not {
        value: Box<P2IrExpr>,
    },
    Binary {
        op: P2IrBinaryOp,
        left: Box<P2IrExpr>,
        right: Box<P2IrExpr>,
    },
    /// A first-class non-capturing callable. The backend registers the named
    /// code pointer and returns a FUNCTION-tagged descriptor handle.
    FnVal {
        name: String,
        /// User-visible argument count, retained for the indirect ABI.
        arity: usize,
        /// Whether the callable's arguments/result are HyloValue lanes.
        hylo_abi: bool,
        /// Whether the physical call ABI has a leading boxed receiver.
        receiver: bool,
    },
    /// A first-class callable with an arena-owned lexical environment. Unlike
    /// `FnVal`, this is an S3 boundary value: captures are boxed HyloValues and
    /// the runtime owns the environment descriptor. Proven non-capturing calls
    /// continue to use `FnVal` and never reach this representation.
    ClosureVal {
        name: String,
        arity: usize,
        hylo_abi: bool,
        receiver: bool,
        captures: Vec<P2IrClosureCapture>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum P2IrClosureCapture {
    Value(P2IrExpr),
    Cell(P2IrExpr),
}

impl P2IrClosureCapture {
    pub fn expr(&self) -> &P2IrExpr {
        match self {
            Self::Value(expr) | Self::Cell(expr) => expr,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct P2IrRecordField {
    pub name: String,
    pub value: P2IrExpr,
}

#[derive(Clone, Debug, PartialEq)]
pub enum StringTemplatePart {
    /// A literal string segment (compile-time constant).
    Literal(String),
    /// A runtime numeric value interpolated as a decimal integer.
    Number(Box<P2IrExpr>),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum P2IrMethod {
    ArrayPop,
    ArrayPush,
    ArraySplice,
    ArrayIndexOf,
    ArrayIncludes,
    ArraySlice,
    ArrayConcat,
    ContainerDelete,
    MapGet,
    MapHas,
    MapSet,
    MapValues,
    SetValues,
    SetAdd,
    StringMapGet,
    StringMapSet,
    StringMapHas,
    StringMapDelete,
    StringMapSize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum P2IrUpdateResult {
    Previous,
    Next,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum P2IrBinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    PositiveMod,
    PositiveIntMod,
    PositiveIntBitAnd,
    PositiveIntBitOr,
    PositiveIntBitXor,
    PositiveIntLeftShift,
    PositiveIntSignedRightShift,
    PositiveIntUnsignedRightShift,
    BitAnd,
    BitOr,
    BitXor,
    LeftShift,
    SignedRightShift,
    UnsignedRightShift,
    GreaterThan,
    LessThan,
    GreaterThanOrEqual,
    LessThanOrEqual,
    Equal,
    NotEqual,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum P2IrIntrinsic {
    MathAbs,
    MathAtan2,
    MathCeil,
    MathCos,
    MathFloor,
    MathFround,
    MathHypot,
    MathImul,
    MathMax,
    MathMin,
    MathPow,
    MathRound,
    MathSign,
    MathSin,
    MathSqrt,
    MathTan,
    MathTrunc,
    NumberIsNan,
    NumberIsFinite,
    GlobalIsNan,
    GlobalIsFinite,
    RngXoshiro256PlusPlus,
    DynObjCreate,
    DynObjCreateWithProto,
    /// Generic property read. The result is a HyloValue and must be unboxed or
    /// passed through an ECMAScript abstract operation before typed use.
    DynGet,
    /// Resolve the props-log index for one constant key on one dyn-object, or
    /// -1 when the object has no own data slot for it. Answers a raw index in
    /// the number lane, not a HyloValue.
    DynSlot,
    /// Property read through a hoisted slot. Re-validates the memo and falls
    /// back to the generic read, so a stale slot is slow and never wrong.
    DynSlotGet,
    /// Property write through a hoisted slot, with the same fallback.
    DynSlotSet,
    /// Generic property read with a HyloValue receiver. This is the dynamic
    /// method `this` path: the runtime verifies/unboxes the receiver rather
    /// than letting it reach a NativeHandle operation.
    DynGetValue,
    /// Fresh boxed descriptor snapshot of an ordinary own data property.
    DynGetOwnPropertyDescriptor,
    /// ECMAScript ToNumber over a HyloValue dynamic boundary.
    DynToNumber,
    DynToBoolean,
    /// ECMAScript typeof over a HyloValue dynamic boundary.
    DynTypeof,
    /// ECMAScript Addition after both operands cross the HyloValue boundary.
    DynAdd,
    /// ECMAScript relational comparison after both operands cross the HyloValue boundary.
    DynLessThan,
    DynLessThanEq,
    DynGreaterThan,
    DynGreaterThanEq,
    /// Typed identity marker for a physical f64 carrying a NaN-boxed HyloValue.
    DynAssumeHylo,
    DynSet,
    DynDefineProperty,
    /// Define an own accessor property from a getter and setter function value.
    DynDefineAccessor,
    /// True when a HyloValue is a NaN-boxed array reference. The SBBV guard
    /// primitive: it establishes at run time what a declaration cannot prove.
    DynIsArray,
    /// Class private name: not a property, invisible to enumeration.
    DynPrivateGet,
    /// Class private name: not a property, invisible to enumeration.
    DynPrivateSet,
    /// Class private name: not a property, invisible to enumeration.
    DynPrivateDefine,
    /// Class private name: not a property, invisible to enumeration.
    DynPrivateHas,
    /// Class private accessor: `get #x()` / `set #x()`. Stored in the private
    /// slot with accessor semantics, so no enumeration or descriptor operation
    /// can reach it.
    DynPrivateDefineAccessor,
    /// Reflection against a boxed receiver rather than a proven dyn-object
    /// local. The object fact is established by a tag guard at run time.
    DynHasOwnValue,
    /// Reflection against a boxed receiver rather than a proven dyn-object local.
    DynDeleteValue,
    /// Reflection against a boxed receiver rather than a proven dyn-object local.
    DynGetOwnPropertyDescriptorValue,
    /// A boxed receiver's object handle, as a value. Enumeration takes its
    /// target as a lowered expression, so the guard has to be one too.
    DynReceiverHandle,
    DynDelete,
    /// ECMAScript OrdinaryHasOwnProperty over an ordinary dynamic object.
    DynHasOwn,
    DynHas,
    DynOwnKeysCount,
    DynOwnKeysGet,
    DynBoxTag,
    /// Number → HyloValue at the dynamic boundary (canonicalizes NaN bits).
    DynBoxNumber,
    /// ECMAScript ToPropertyKey for a primitive HyloValue.
    DynToPropertyKey,
    DynToPropertyKeyNumber,
    DynBoxObject,
    DynUnboxObject,
    DynBoxArray,
    DynUnboxArray,
    DynBoxBool,
    DynBoxNull,
    DynBoxUndefined,
    DynBoxSymbolIterator,
    DynBoxSymbolToPrimitive,
    DynBoxStaticSymbol,
    DynIsUndefined,
    DynCallFn,
    DynCallHylo,
    /// Receiver-bearing dynamic call. args[0] is the FUNCTION-tagged callee,
    /// args[1] is the `this` receiver, args[2..] are the arguments. This is the
    /// path a method call takes; DynCallFn/DynCallHylo pass `undefined`.
    DynCallMethod,
    /// Fetch a method from a boxed receiver and invoke it against that same
    /// receiver, evaluating the receiver once. args[0] is the receiver, args[1]
    /// the property key, args[2..] the arguments.
    DynInvoke,
    DynCellCreate,
    DynCellGet,
    DynCellSet,
    DynEnvCell,
    /// Read/write a boxed lexical-environment slot. The environment value and
    /// slot index are explicit so lane verification can hold the S3 boundary.
    DynEnvGet,
    DynEnvGetNumber,
    DynEnvSet,
    DynStrictEq,
    DynStrictNe,
    DynSameValue,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum P2IrLogicalOp {
    And,
    Or,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct P2IrMetrics {
    pub locals: usize,
    pub statements: usize,
    pub expressions: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum P2IrValidationError {
    EmptyFunction {
        name: String,
    },
    MissingReturn {
        function: String,
    },
    InvalidIdentifier {
        name: String,
    },
    DuplicateLocal {
        name: String,
    },
    UndefinedLocal {
        name: String,
    },
    DuplicateFunction {
        name: String,
    },
    UndefinedFunction {
        name: String,
    },
    ArityMismatch {
        callee: String,
        expected: usize,
        found: usize,
    },
    InvalidModuloDivisor,
    BreakOutsideLoop,
    ContinueOutsideLoop,
    LoopLimitExceeded {
        limit: usize,
    },
    /// Evaluation not supported for this IR node (e.g., Zig-runtime ops like StringMap).
    NotSupported {
        reason: &'static str,
    },
    /// A value-lane violation: some lane reached an op that cannot accept it.
    /// `violation` says WHICH WAY, because the two directions have opposite
    /// fixes and one message for both sent a reader to the wrong rule.
    HyloValueInOp {
        function: String,
        op: &'static str,
        violation: LaneViolation,
    },
}

/// Which way a value-lane rule was broken.
///
/// These used to collapse into one message, "passes a HyloValue to op X", which
/// is only true for the first two. For `ExpectedHyloValue` it states the exact
/// opposite of what happened, and for `InvalidPropertyKey` it is unrelated. The
/// contract asks for the exact blocking predicate; a predicate that names the
/// wrong direction is worse than a vague one, because it is actionable and wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaneViolation {
    /// A HyloValue reached a numeric op that needs a raw f64.
    HyloValueInNumericOp,
    /// A HyloValue reached a handle op that needs a native handle.
    HyloValueInHandleOp,
    /// An op that needs a boxed HyloValue got some other lane.
    ExpectedHyloValue,
    /// An op that needs a property key got a lane that cannot be one.
    InvalidPropertyKey,
}

impl fmt::Display for P2IrValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyFunction { name } => {
                write!(f, "P2 executable IR function `{name}` is empty")
            }
            Self::MissingReturn { function } => {
                write!(f, "P2 executable IR function `{function}` has no return")
            }
            Self::InvalidIdentifier { name } => {
                write!(f, "P2 executable IR identifier `{name}` is not supported")
            }
            Self::DuplicateLocal { name } => {
                write!(
                    f,
                    "P2 executable IR local `{name}` is declared more than once"
                )
            }
            Self::UndefinedLocal { name } => {
                write!(
                    f,
                    "P2 executable IR local `{name}` is used before declaration"
                )
            }
            Self::DuplicateFunction { name } => {
                write!(
                    f,
                    "P2 executable IR function `{name}` is declared more than once"
                )
            }
            Self::UndefinedFunction { name } => {
                write!(f, "P2 executable IR function `{name}` is not declared")
            }
            Self::ArityMismatch {
                callee,
                expected,
                found,
            } => write!(
                f,
                "P2 executable IR call to `{callee}` has {found} arguments, expected {expected}",
            ),
            Self::InvalidModuloDivisor => write!(
                f,
                "P2 executable IR modulo requires a positive constant divisor"
            ),
            Self::BreakOutsideLoop => write!(f, "P2 executable IR break is outside a loop"),
            Self::ContinueOutsideLoop => write!(f, "P2 executable IR continue is outside a loop"),
            Self::LoopLimitExceeded { limit } => {
                write!(f, "P2 executable IR evaluation exceeded loop limit {limit}")
            }
            Self::NotSupported { reason } => {
                write!(f, "P2 executable IR evaluation not supported: {reason}")
            }
            Self::HyloValueInOp {
                function,
                op,
                violation,
            } => match violation {
                LaneViolation::HyloValueInNumericOp => write!(
                    f,
                    "P2 executable IR function `{function}` passes a HyloValue to numeric op `{op}`, which needs a raw f64"
                ),
                LaneViolation::HyloValueInHandleOp => write!(
                    f,
                    "P2 executable IR function `{function}` passes a HyloValue to handle op `{op}`, which needs a native handle"
                ),
                LaneViolation::ExpectedHyloValue => write!(
                    f,
                    "P2 executable IR function `{function}` passes a non-HyloValue to op `{op}`, which needs a boxed HyloValue"
                ),
                LaneViolation::InvalidPropertyKey => write!(
                    f,
                    "P2 executable IR function `{function}` passes a lane that cannot be a property key to op `{op}`"
                ),
            },
        }
    }
}

pub fn validate_executable_ir(ir: &P2ExecutableIr) -> Result<(), Vec<P2IrValidationError>> {
    let mut errors = Vec::new();
    let mut functions = HashMap::new();
    record_function_signature(&ir.entry, &mut functions, &mut errors);
    for function in &ir.functions {
        record_function_signature(function, &mut functions, &mut errors);
    }

    validate_function(&ir.entry, &functions, &mut errors);
    for function in &ir.functions {
        validate_function(function, &functions, &mut errors);
    }

    // Value-lane gate: reject any HyloValue reaching a numeric or handle op.
    for lane_err in crate::value_lane::verify_value_lanes(ir) {
        let (function, op, violation) = match lane_err {
            crate::value_lane::ValueLaneError::HyloValueInNumericOp { function, op } => {
                (function, op, LaneViolation::HyloValueInNumericOp)
            }
            crate::value_lane::ValueLaneError::HyloValueInHandleOp { function, op } => {
                (function, op, LaneViolation::HyloValueInHandleOp)
            }
            crate::value_lane::ValueLaneError::ExpectedHyloValue { function, op } => {
                (function, op, LaneViolation::ExpectedHyloValue)
            }
            crate::value_lane::ValueLaneError::InvalidPropertyKey { function, op } => {
                (function, op, LaneViolation::InvalidPropertyKey)
            }
        };
        errors.push(P2IrValidationError::HyloValueInOp {
            function,
            op: Box::leak(op.into_boxed_str()),
            violation,
        });
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

pub fn eval_executable_ir(ir: &P2ExecutableIr) -> Result<i64, P2IrValidationError> {
    let mut functions = HashMap::new();
    functions.insert(ir.entry.name.as_str(), &ir.entry);
    for function in &ir.functions {
        functions.insert(function.name.as_str(), function);
    }
    match eval_function(&ir.entry, &functions, &[])? {
        EvalControl::Return(value) => Ok(value.number() as i64),
        EvalControl::None | EvalControl::Break | EvalControl::Continue => Ok(0),
        EvalControl::Throw(_) => Err(P2IrValidationError::NotSupported {
            reason: "uncaught-throw-eval-not-supported",
        }),
    }
}

pub fn is_supported_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(first) if first == '_' || first.is_ascii_alphabetic() => {}
        _ => return false,
    }
    chars.all(|ch| ch == '_' || ch.is_ascii_alphanumeric())
        && !matches!(
            name,
            "auto"
                | "break"
                | "case"
                | "char"
                | "const"
                | "continue"
                | "default"
                | "do"
                | "double"
                | "else"
                | "enum"
                | "extern"
                | "float"
                | "for"
                | "goto"
                | "if"
                | "inline"
                | "int"
                | "int64_t"
                | "long"
                | "register"
                | "restrict"
                | "return"
                | "short"
                | "signed"
                | "sizeof"
                | "static"
                | "struct"
                | "switch"
                | "typedef"
                | "union"
                | "unsigned"
                | "void"
                | "volatile"
                | "while"
        )
}

fn record_function_signature<'a>(
    function: &'a P2IrFunction,
    functions: &mut HashMap<&'a str, usize>,
    errors: &mut Vec<P2IrValidationError>,
) {
    if function.body.is_empty() {
        errors.push(P2IrValidationError::EmptyFunction {
            name: function.name.clone(),
        });
    }
    if !is_supported_identifier(&function.name) {
        errors.push(P2IrValidationError::InvalidIdentifier {
            name: function.name.clone(),
        });
    }
    if functions
        .insert(function.name.as_str(), function.params.len())
        .is_some()
    {
        errors.push(P2IrValidationError::DuplicateFunction {
            name: function.name.clone(),
        });
    }
}

fn validate_function(
    function: &P2IrFunction,
    functions: &HashMap<&str, usize>,
    errors: &mut Vec<P2IrValidationError>,
) {
    let mut scope = ValidationScope::new();
    for param in &function.params {
        validate_local_name(param, errors);
        if scope.declares_current(param) {
            errors.push(P2IrValidationError::DuplicateLocal {
                name: param.clone(),
            });
        }
        scope.declare(param);
    }
    let has_return = validate_statements(&function.body, &mut scope, functions, errors, false);
    if !has_return {
        errors.push(P2IrValidationError::MissingReturn {
            function: function.name.clone(),
        });
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ValidationScope {
    frames: Vec<HashSet<String>>,
}

impl ValidationScope {
    fn new() -> Self {
        Self {
            frames: vec![HashSet::new()],
        }
    }

    fn child(&self) -> Self {
        let mut child = self.clone();
        child.frames.push(HashSet::new());
        child
    }

    fn declare(&mut self, name: &str) {
        if let Some(frame) = self.frames.last_mut() {
            frame.insert(name.to_string());
        }
    }

    fn declares_current(&self, name: &str) -> bool {
        self.frames.last().is_some_and(|frame| frame.contains(name))
    }

    fn contains(&self, name: &str) -> bool {
        self.frames.iter().rev().any(|frame| frame.contains(name))
    }
}

fn validate_statements(
    statements: &[P2IrStmt],
    scope: &mut ValidationScope,
    functions: &HashMap<&str, usize>,
    errors: &mut Vec<P2IrValidationError>,
    in_loop: bool,
) -> bool {
    for statement in statements {
        match statement {
        // Metadata only; contributes no operations and no locals.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only; contributes no operations and no locals.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, value } => {
                validate_local_name(name, errors);
                if scope.declares_current(name) {
                    errors.push(P2IrValidationError::DuplicateLocal { name: name.clone() });
                }
                validate_expr(value, scope, functions, errors);
                scope.declare(name);
            }
            P2IrStmt::Assign { name, value } => {
                validate_local_name(name, errors);
                if !scope.contains(name) {
                    errors.push(P2IrValidationError::UndefinedLocal { name: name.clone() });
                }
                validate_expr(value, scope, functions, errors);
            }
            P2IrStmt::Call { callee, args } => {
                validate_call(callee, args, scope, functions, errors);
            }
            P2IrStmt::AssignField {
                target,
                field,
                value,
            } => {
                validate_local_name(field, errors);
                validate_expr(target, scope, functions, errors);
                validate_expr(value, scope, functions, errors);
            }
            P2IrStmt::AssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndexNoLength {
                target,
                index,
                value,
            } => {
                validate_expr(target, scope, functions, errors);
                validate_expr(index, scope, functions, errors);
                validate_expr(value, scope, functions, errors);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                field,
                fields,
                value,
            } => {
                validate_local_name(field, errors);
                validate_expr(target, scope, functions, errors);
                validate_expr(index, scope, functions, errors);
                validate_expr(value, scope, functions, errors);
                for field in fields {
                    validate_local_name(field, errors);
                }
            }
            P2IrStmt::Method { target, args, .. } => {
                validate_expr(target, scope, functions, errors);
                for arg in args {
                    validate_expr(arg, scope, functions, errors);
                }
            }
            P2IrStmt::StaticArrayPush { target, value } => {
                validate_expr(target, scope, functions, errors);
                validate_expr(value, scope, functions, errors);
            }
            P2IrStmt::StructArrayPush {
                target,
                fields,
                value,
            } => {
                validate_expr(target, scope, functions, errors);
                for field in fields {
                    validate_local_name(field, errors);
                }
                validate_expr(value, scope, functions, errors);
            }
            P2IrStmt::StructArrayPushFields {
                target,
                fields,
                values,
            } => {
                validate_expr(target, scope, functions, errors);
                for field in fields {
                    validate_local_name(field, errors);
                }
                for value in values {
                    validate_local_name(&value.name, errors);
                    validate_expr(&value.value, scope, functions, errors);
                }
            }
            P2IrStmt::Block { body } => {
                let mut block_scope = scope.child();
                if validate_statements(body, &mut block_scope, functions, errors, in_loop) {
                    return true;
                }
            }
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                validate_expr(condition, scope, functions, errors);
                let mut then_scope = scope.child();
                let mut else_scope = scope.child();
                let then_returns =
                    validate_statements(then_body, &mut then_scope, functions, errors, in_loop);
                let else_returns =
                    validate_statements(else_body, &mut else_scope, functions, errors, in_loop);
                if then_returns && else_returns {
                    return true;
                }
            }
            P2IrStmt::While {
                condition, body, ..
            } => {
                validate_expr(condition, scope, functions, errors);
                let mut body_scope = scope.child();
                validate_statements(body, &mut body_scope, functions, errors, true);
            }
            P2IrStmt::ParallelFor {
                target,
                index,
                read_fields,
                write_fields,
                condition,
                body,
                frame_scoped: _,
            } => {
                validate_local_name(target, errors);
                validate_local_name(index, errors);
                for field in read_fields {
                    validate_local_name(field, errors);
                }
                for field in write_fields {
                    validate_local_name(field, errors);
                }
                validate_expr(condition, scope, functions, errors);
                let mut body_scope = scope.child();
                validate_statements(body, &mut body_scope, functions, errors, true);
            }
            P2IrStmt::DoWhile { body, condition } => {
                let mut body_scope = scope.child();
                let body_returns =
                    validate_statements(body, &mut body_scope, functions, errors, true);
                validate_expr(condition, scope, functions, errors);
                if body_returns {
                    return true;
                }
            }
            P2IrStmt::Break => {
                if !in_loop {
                    errors.push(P2IrValidationError::BreakOutsideLoop);
                }
            }
            P2IrStmt::Continue => {
                if !in_loop {
                    errors.push(P2IrValidationError::ContinueOutsideLoop);
                }
            }
            P2IrStmt::Return { value } => {
                validate_expr(value, scope, functions, errors);
                return true;
            }
            P2IrStmt::Throw { value } => {
                validate_expr(value, scope, functions, errors);
                return true;
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_name,
                catch_body,
            } => {
                validate_local_name(catch_name, errors);
                let mut try_scope = scope.child();
                let try_returns =
                    validate_statements(try_body, &mut try_scope, functions, errors, in_loop);
                let mut catch_scope = scope.child();
                if catch_scope.declares_current(catch_name) {
                    errors.push(P2IrValidationError::DuplicateLocal {
                        name: catch_name.clone(),
                    });
                }
                catch_scope.declare(catch_name);
                let catch_returns =
                    validate_statements(catch_body, &mut catch_scope, functions, errors, in_loop);
                if try_returns && catch_returns {
                    return true;
                }
            }
        }
    }
    false
}

fn validate_expr(
    expr: &P2IrExpr,
    scope: &ValidationScope,
    functions: &HashMap<&str, usize>,
    errors: &mut Vec<P2IrValidationError>,
) {
    match expr {
        P2IrExpr::Const(_) | P2IrExpr::Undefined | P2IrExpr::Tag(_) => {}
        P2IrExpr::Local(name) => {
            validate_local_name(name, errors);
            if !scope.contains(name) {
                errors.push(P2IrValidationError::UndefinedLocal { name: name.clone() });
            }
        }
        P2IrExpr::Call { callee, args } => validate_call(callee, args, scope, functions, errors),
        P2IrExpr::Intrinsic { intrinsic, args } => {
            if matches!(
                intrinsic,
                P2IrIntrinsic::DynCallFn
                    | P2IrIntrinsic::DynCallHylo
                    | P2IrIntrinsic::DynCallMethod
                | P2IrIntrinsic::DynInvoke
                    | P2IrIntrinsic::DynInvoke
            ) {
                // Variable-arity: at least fn_val (1 arg minimum for 0-arg call).
                if args.is_empty() {
                    errors.push(P2IrValidationError::ArityMismatch {
                        callee: "dyn-call-fn".to_string(),
                        expected: 1,
                        found: 0,
                    });
                }
                for arg in args {
                    validate_expr(arg, scope, functions, errors);
                }
            } else {
                let expected = intrinsic_arity(*intrinsic);
                if args.len() != expected {
                    errors.push(P2IrValidationError::ArityMismatch {
                        callee: intrinsic_name(*intrinsic).to_string(),
                        expected,
                        found: args.len(),
                    });
                }
                for arg in args {
                    validate_expr(arg, scope, functions, errors);
                }
            }
        }
        P2IrExpr::Record { fields, .. } => {
            let mut seen = HashSet::new();
            for field in fields {
                validate_local_name(&field.name, errors);
                if !seen.insert(field.name.as_str()) {
                    errors.push(P2IrValidationError::InvalidIdentifier {
                        name: format!("duplicate record field {}", field.name),
                    });
                }
                validate_expr(&field.value, scope, functions, errors);
            }
        }
        P2IrExpr::Field { target, field } => {
            validate_local_name(field, errors);
            validate_expr(target, scope, functions, errors);
        }
        P2IrExpr::StructField {
            target,
            index,
            field,
            fields,
        } => {
            validate_local_name(field, errors);
            validate_expr(target, scope, functions, errors);
            validate_expr(index, scope, functions, errors);
            for field in fields {
                validate_local_name(field, errors);
            }
        }
        P2IrExpr::PairKey { left, right } => {
            validate_expr(left, scope, functions, errors);
            validate_expr(right, scope, functions, errors);
        }
        P2IrExpr::Array {
            elements,
            capacity_expr,
            ..
        }
        | P2IrExpr::HyloArray {
            elements,
            capacity_expr,
            ..
        } => {
            for element in elements {
                validate_expr(element, scope, functions, errors);
            }
            if let Some(capacity_expr) = capacity_expr {
                validate_expr(capacity_expr, scope, functions, errors);
            }
        }
        P2IrExpr::StructArray {
            fields,
            capacity_expr,
            ..
        } => {
            for field in fields {
                validate_local_name(field, errors);
            }
            if let Some(capacity_expr) = capacity_expr {
                validate_expr(capacity_expr, scope, functions, errors);
            }
        }
        P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let StringTemplatePart::Number(expr) = part {
                    validate_expr(expr, scope, functions, errors);
                }
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            validate_expr(target, scope, functions, errors);
            validate_expr(index, scope, functions, errors);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            validate_expr(target, scope, functions, errors);
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            validate_expr(left, scope, functions, errors);
            validate_expr(right, scope, functions, errors);
        }
        P2IrExpr::StructIndex {
            target,
            index,
            fields,
        } => {
            validate_expr(target, scope, functions, errors);
            validate_expr(index, scope, functions, errors);
            for field in fields {
                validate_local_name(field, errors);
            }
        }
        P2IrExpr::Update { name, .. } => {
            validate_local_name(name, errors);
            if !scope.contains(name) {
                errors.push(P2IrValidationError::UndefinedLocal { name: name.clone() });
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            validate_expr(target, scope, functions, errors);
            for arg in args {
                validate_expr(arg, scope, functions, errors);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            validate_expr(condition, scope, functions, errors);
            validate_expr(when_true, scope, functions, errors);
            validate_expr(when_false, scope, functions, errors);
        }
        P2IrExpr::Logical { left, right, .. } => {
            validate_expr(left, scope, functions, errors);
            validate_expr(right, scope, functions, errors);
        }
        P2IrExpr::Not { value } => {
            validate_expr(value, scope, functions, errors);
        }
        P2IrExpr::Binary { op, left, right } => {
            validate_expr(left, scope, functions, errors);
            validate_expr(right, scope, functions, errors);
            // `PositiveIntMod` lowers to `urem`, which accepts a runtime divisor.
            // A constant divisor must be a positive integer; a non-constant
            // divisor is trusted positive on the frontend's proof, exactly as
            // `PositiveMod` is (the frontend only emits either with a proven
            // positive divisor). The backend converts both operands, so a
            // dynamic divisor such as `arr.length` needs no constant.
            if *op == P2IrBinaryOp::PositiveIntMod {
                if let P2IrExpr::Const(value) = right.as_ref() {
                    if !(*value > 0.0 && value.fract() == 0.0) {
                        errors.push(P2IrValidationError::InvalidModuloDivisor);
                    }
                }
            }
        }
        P2IrExpr::FnVal { name, .. } => {
            validate_local_name(name, errors);
            if !functions.contains_key(name.as_str()) {
                errors.push(P2IrValidationError::UndefinedFunction { name: name.clone() });
            }
        }
        P2IrExpr::ClosureVal { name, captures, .. } => {
            validate_local_name(name, errors);
            if !functions.contains_key(name.as_str()) {
                errors.push(P2IrValidationError::UndefinedFunction { name: name.clone() });
            }
            for capture in captures {
                validate_expr(capture.expr(), scope, functions, errors);
            }
        }
    }
}

fn validate_call(
    callee: &str,
    args: &[P2IrExpr],
    scope: &ValidationScope,
    functions: &HashMap<&str, usize>,
    errors: &mut Vec<P2IrValidationError>,
) {
    validate_local_name(callee, errors);
    match functions.get(callee) {
        Some(expected) if *expected == args.len() => {}
        Some(expected) => errors.push(P2IrValidationError::ArityMismatch {
            callee: callee.to_string(),
            expected: *expected,
            found: args.len(),
        }),
        None => errors.push(P2IrValidationError::UndefinedFunction {
            name: callee.to_string(),
        }),
    }
    for arg in args {
        validate_expr(arg, scope, functions, errors);
    }
}

fn validate_local_name(name: &str, errors: &mut Vec<P2IrValidationError>) {
    if !is_supported_identifier(name) {
        errors.push(P2IrValidationError::InvalidIdentifier {
            name: name.to_string(),
        });
    }
}

#[derive(Clone, Debug, PartialEq)]
enum EvalControl {
    None,
    Return(EvalValue),
    Throw(EvalValue),
    Break,
    Continue,
}

#[derive(Clone, Debug, PartialEq)]
enum EvalExprControl {
    Value(EvalValue),
    Throw(EvalValue),
}

impl EvalExprControl {
    fn into_value(self) -> Result<EvalValue, P2IrValidationError> {
        match self {
            Self::Value(value) => Ok(value),
            Self::Throw(_) => Err(P2IrValidationError::NotSupported {
                reason: "function-throw-eval-not-supported",
            }),
        }
    }
}

fn eval_function(
    function: &P2IrFunction,
    functions: &HashMap<&str, &P2IrFunction>,
    args: &[EvalValue],
) -> Result<EvalControl, P2IrValidationError> {
    let mut env = EvalEnv::new();
    eval_function_in_env(function, functions, args, &mut env)
}

fn eval_function_in_env(
    function: &P2IrFunction,
    functions: &HashMap<&str, &P2IrFunction>,
    args: &[EvalValue],
    env: &mut EvalEnv,
) -> Result<EvalControl, P2IrValidationError> {
    env.push_frame();
    for (param, value) in function.params.iter().zip(args.iter()) {
        env.declare(param, value.clone());
    }
    let control = eval_statements(&function.body, env, functions);
    env.pop_frame();
    control
}

#[derive(Clone, Debug, PartialEq)]
enum EvalValue {
    Number(f64),
    Tag(String),
    PairKey(i64, i64),
    Record(usize),
    Array(usize),
    Map(usize),
    Undefined,
}

impl EvalValue {
    fn number(&self) -> f64 {
        match self {
            Self::Number(value) => *value,
            Self::Tag(_) => 1.0,
            Self::PairKey(_, _) => 1.0,
            Self::Record(_) => 0.0,
            Self::Array(_) => 1.0,
            Self::Map(_) => 1.0,
            Self::Undefined => 0.0,
        }
    }

    fn equals(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Number(left), Self::Number(right)) => left == right,
            (Self::Tag(left), Self::Tag(right)) => left == right,
            (Self::PairKey(left_x, left_y), Self::PairKey(right_x, right_y)) => {
                left_x == right_x && left_y == right_y
            }
            (Self::Record(left), Self::Record(right)) => left == right,
            (Self::Array(left), Self::Array(right)) => left == right,
            (Self::Map(left), Self::Map(right)) => left == right,
            (Self::Undefined, Self::Undefined) => true,
            _ => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct EvalEnv {
    frames: Vec<HashMap<String, EvalValue>>,
    records: Vec<HashMap<String, EvalValue>>,
    arrays: Vec<Vec<EvalValue>>,
    maps: Vec<EvalMap>,
}

#[derive(Clone, Debug, PartialEq)]
struct EvalMap {
    entries: HashMap<(i64, i64), EvalMapEntry>,
    next_order: usize,
}

#[derive(Clone, Debug, PartialEq)]
struct EvalMapEntry {
    value: EvalValue,
    order: usize,
    deleted: bool,
}

impl EvalEnv {
    fn new() -> Self {
        Self {
            frames: vec![HashMap::new()],
            records: Vec::new(),
            arrays: Vec::new(),
            maps: Vec::new(),
        }
    }

    fn push_frame(&mut self) {
        self.frames.push(HashMap::new());
    }

    fn pop_frame(&mut self) {
        self.frames.pop();
    }

    fn declare(&mut self, name: &str, value: EvalValue) {
        if let Some(frame) = self.frames.last_mut() {
            frame.insert(name.to_string(), value);
        }
    }

    fn assign(&mut self, name: &str, value: EvalValue) {
        if let Some(frame) = self
            .frames
            .iter_mut()
            .rev()
            .find(|frame| frame.contains_key(name))
        {
            frame.insert(name.to_string(), value);
        }
    }

    fn get(&self, name: &str) -> EvalValue {
        self.frames
            .iter()
            .rev()
            .find_map(|frame| frame.get(name).cloned())
            .unwrap_or(EvalValue::Number(0.0))
    }

    fn allocate_record(&mut self, fields: HashMap<String, EvalValue>) -> EvalValue {
        let id = self.records.len();
        self.records.push(fields);
        EvalValue::Record(id)
    }

    fn get_field(&self, target: EvalValue, field: &str) -> EvalValue {
        match target {
            EvalValue::Record(id) => self
                .records
                .get(id)
                .and_then(|record| record.get(field))
                .cloned()
                .unwrap_or(EvalValue::Number(0.0)),
            EvalValue::Array(id) if field == "length" => self
                .arrays
                .get(id)
                .map(|array| EvalValue::Number(array.len() as f64))
                .unwrap_or(EvalValue::Undefined),
            EvalValue::Number(_) => EvalValue::Number(0.0),
            _ => EvalValue::Undefined,
        }
    }

    fn assign_field(&mut self, target: EvalValue, field: &str, value: EvalValue) {
        match target {
            EvalValue::Record(id) => {
                if let Some(record) = self.records.get_mut(id) {
                    record.insert(field.to_string(), value);
                }
            }
            EvalValue::Array(id) if field == "length" => {
                if let Some(array) = self.arrays.get_mut(id) {
                    let length = value.number().max(0.0).trunc() as usize;
                    array.resize(length, EvalValue::Undefined);
                }
            }
            _ => {}
        }
    }

    fn assign_index(&mut self, target: EvalValue, index: EvalValue, value: EvalValue) {
        if let EvalValue::Array(id) = target {
            if let Some(array) = self.arrays.get_mut(id) {
                let i = index.number() as usize;
                if i < array.len() {
                    array[i] = value;
                }
            }
        }
    }

    fn allocate_array(&mut self, elements: Vec<EvalValue>) -> EvalValue {
        let id = self.arrays.len();
        self.arrays.push(elements);
        EvalValue::Array(id)
    }

    fn allocate_map(&mut self) -> EvalValue {
        let id = self.maps.len();
        self.maps.push(EvalMap {
            entries: HashMap::new(),
            next_order: 0,
        });
        EvalValue::Map(id)
    }

    fn get_index(&self, target: EvalValue, index: EvalValue) -> EvalValue {
        match target {
            EvalValue::Array(id) => self
                .arrays
                .get(id)
                .and_then(|array| array.get(index.number() as usize))
                .cloned()
                .unwrap_or(EvalValue::Undefined),
            _ => EvalValue::Undefined,
        }
    }

    fn array_length(&self, target: EvalValue) -> f64 {
        match target {
            EvalValue::Array(id) => self.arrays.get(id).map_or(0, |array| array.len()) as f64,
            _ => 0.0,
        }
    }

    fn call_method(
        &mut self,
        target: EvalValue,
        method: P2IrMethod,
        args: Vec<EvalValue>,
    ) -> EvalValue {
        match (target, method) {
            (EvalValue::Array(id), P2IrMethod::ArrayPush) => {
                if let Some(array) = self.arrays.get_mut(id) {
                    array.push(args.first().cloned().unwrap_or(EvalValue::Undefined));
                    EvalValue::Number(array.len() as f64)
                } else {
                    EvalValue::Undefined
                }
            }
            (EvalValue::Array(id), P2IrMethod::ArraySplice) => {
                if let Some(array) = self.arrays.get_mut(id) {
                    let len = array.len() as isize;
                    let raw_start =
                        args.first().map(EvalValue::number).unwrap_or(0.0).trunc() as isize;
                    let start = if raw_start < 0 {
                        (len + raw_start).max(0)
                    } else {
                        raw_start.min(len)
                    } as usize;
                    let raw_delete =
                        args.get(1).map(EvalValue::number).unwrap_or(0.0).trunc() as isize;
                    let delete_count = raw_delete.max(0).min(len - start as isize) as usize;
                    array.drain(start..start + delete_count);
                }
                EvalValue::Undefined
            }
            (EvalValue::Array(id), P2IrMethod::ArrayConcat) => {
                let mut result = self.arrays.get(id).cloned().unwrap_or_default();
                for arg in args {
                    match arg {
                        EvalValue::Array(arg_id) => {
                            if let Some(array) = self.arrays.get(arg_id) {
                                result.extend(array.iter().cloned());
                            }
                        }
                        value => result.push(value.clone()),
                    }
                }
                self.allocate_array(result)
            }
            (EvalValue::Map(id), P2IrMethod::MapSet) => {
                if let (Some(map), Some(key), Some(value)) =
                    (self.maps.get_mut(id), args.first(), args.get(1))
                {
                    if let Some(pair) = eval_map_key(key) {
                        match map.entries.get_mut(&pair) {
                            Some(entry) => {
                                if entry.deleted {
                                    entry.order = map.next_order;
                                    map.next_order += 1;
                                }
                                entry.value = value.clone();
                                entry.deleted = false;
                            }
                            None => {
                                let order = map.next_order;
                                map.next_order += 1;
                                map.entries.insert(
                                    pair,
                                    EvalMapEntry {
                                        value: value.clone(),
                                        order,
                                        deleted: false,
                                    },
                                );
                            }
                        }
                    }
                }
                EvalValue::Map(id)
            }
            (EvalValue::Map(id), P2IrMethod::SetAdd) => {
                if let (Some(map), Some(key)) = (self.maps.get_mut(id), args.first()) {
                    if let Some(pair) = eval_map_key(key) {
                        match map.entries.get_mut(&pair) {
                            Some(entry) => {
                                if entry.deleted {
                                    entry.order = map.next_order;
                                    map.next_order += 1;
                                }
                                entry.value = EvalValue::Number(1.0);
                                entry.deleted = false;
                            }
                            None => {
                                let order = map.next_order;
                                map.next_order += 1;
                                map.entries.insert(
                                    pair,
                                    EvalMapEntry {
                                        value: EvalValue::Number(1.0),
                                        order,
                                        deleted: false,
                                    },
                                );
                            }
                        }
                    }
                }
                EvalValue::Map(id)
            }
            (EvalValue::Map(id), P2IrMethod::ContainerDelete) => {
                let mut deleted = false;
                if let (Some(map), Some(key)) = (self.maps.get_mut(id), args.first()) {
                    if let Some(pair) = eval_map_key(key) {
                        if let Some(entry) = map.entries.get_mut(&pair) {
                            deleted = !entry.deleted;
                            entry.deleted = true;
                            entry.value = EvalValue::Undefined;
                        }
                    }
                }
                EvalValue::Number(if deleted { 1.0 } else { 0.0 })
            }
            (EvalValue::Map(id), P2IrMethod::MapGet) => {
                if let (Some(map), Some(key)) = (self.maps.get(id), args.first())
                    && let Some(pair) = eval_map_key(key)
                {
                    return map
                        .entries
                        .get(&pair)
                        .filter(|entry| !entry.deleted)
                        .map(|entry| entry.value.clone())
                        .unwrap_or(EvalValue::Undefined);
                }
                EvalValue::Undefined
            }
            (EvalValue::Map(id), P2IrMethod::MapHas) => {
                if let (Some(map), Some(key)) = (self.maps.get(id), args.first())
                    && let Some(pair) = eval_map_key(key)
                {
                    return EvalValue::Number(
                        map.entries
                            .get(&pair)
                            .filter(|entry| !entry.deleted)
                            .map_or(0.0, |_| 1.0),
                    );
                }
                EvalValue::Number(0.0)
            }
            (EvalValue::Map(id), P2IrMethod::MapValues) => {
                let mut values = self
                    .maps
                    .get(id)
                    .map(|map| {
                        map.entries
                            .values()
                            .filter(|entry| !entry.deleted)
                            .map(|entry| (entry.order, entry.value.clone()))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                values.sort_by_key(|(order, _)| *order);
                self.allocate_array(values.into_iter().map(|(_, value)| value).collect())
            }
            (EvalValue::Map(id), P2IrMethod::SetValues) => {
                let mut values = self
                    .maps
                    .get(id)
                    .map(|map| {
                        map.entries
                            .iter()
                            .filter(|(_, entry)| !entry.deleted)
                            .map(|((key, _), entry)| (entry.order, EvalValue::Number(*key as f64)))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                values.sort_by_key(|(order, _)| *order);
                self.allocate_array(values.into_iter().map(|(_, value)| value).collect())
            }
            _ => EvalValue::Undefined,
        }
    }
}

fn eval_map_key(value: &EvalValue) -> Option<(i64, i64)> {
    match value {
        EvalValue::PairKey(x, y) => Some((*x, *y)),
        EvalValue::Number(value) => Some((*value as i64, 0)),
        _ => None,
    }
}

fn eval_statements(
    statements: &[P2IrStmt],
    env: &mut EvalEnv,
    functions: &HashMap<&str, &P2IrFunction>,
) -> Result<EvalControl, P2IrValidationError> {
    macro_rules! eval_value {
        ($expr:expr) => {
            match eval_expr_control($expr, env, functions)? {
                EvalExprControl::Value(value) => value,
                EvalExprControl::Throw(value) => return Ok(EvalControl::Throw(value)),
            }
        };
    }

    for statement in statements {
        match statement {
        // Metadata only; contributes no operations and no locals.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only; contributes no operations and no locals.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, value } => {
                let value = eval_value!(value);
                env.declare(name, value);
            }
            P2IrStmt::Assign { name, value } => {
                let value = eval_value!(value);
                env.assign(name, value);
            }
            P2IrStmt::Call { callee, args } => {
                if let EvalExprControl::Throw(value) =
                    eval_call_control(callee, args, env, functions)?
                {
                    return Ok(EvalControl::Throw(value));
                }
            }
            P2IrStmt::AssignField {
                target,
                field,
                value,
            } => {
                let target = eval_value!(target);
                let value = eval_value!(value);
                env.assign_field(target, field, value);
            }
            P2IrStmt::AssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndexNoLength {
                target,
                index,
                value,
            } => {
                let target = eval_value!(target);
                let index = eval_value!(index);
                let value = eval_value!(value);
                env.assign_index(target, index, value);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                field,
                value,
                ..
            } => {
                let target = eval_value!(target);
                let index = eval_value!(index);
                let target = env.get_index(target, index);
                let value = eval_value!(value);
                env.assign_field(target, field, value);
            }
            P2IrStmt::Method {
                target,
                method,
                args,
            } => {
                let target = eval_value!(target);
                let mut values = Vec::new();
                for arg in args {
                    match eval_expr_control(arg, env, functions)? {
                        EvalExprControl::Value(value) => values.push(value),
                        EvalExprControl::Throw(value) => return Ok(EvalControl::Throw(value)),
                    }
                }
                env.call_method(target, *method, values);
            }
            P2IrStmt::StaticArrayPush { target, value } => {
                let target = eval_value!(target);
                let value = eval_value!(value);
                env.call_method(target, P2IrMethod::ArrayPush, vec![value]);
            }
            P2IrStmt::StructArrayPush {
                target,
                fields,
                value,
            } => {
                let target = eval_value!(target);
                let value = eval_value!(value);
                let record = fields
                    .iter()
                    .map(|field| (field.clone(), env.get_field(value.clone(), field)))
                    .collect::<HashMap<_, _>>();
                let record = env.allocate_record(record);
                env.call_method(target, P2IrMethod::ArrayPush, vec![record]);
            }
            P2IrStmt::StructArrayPushFields {
                target,
                fields,
                values,
            } => {
                let target = eval_value!(target);
                let explicit = values
                    .iter()
                    .map(
                        |field| match eval_expr_control(&field.value, env, functions)? {
                            EvalExprControl::Value(value) => Ok(Ok((field.name.clone(), value))),
                            EvalExprControl::Throw(value) => Ok(Err(value)),
                        },
                    )
                    .collect::<Result<Vec<_>, P2IrValidationError>>()?;
                let explicit = match explicit.into_iter().collect::<Result<Vec<_>, _>>() {
                    Ok(values) => values.into_iter().collect::<HashMap<_, _>>(),
                    Err(value) => return Ok(EvalControl::Throw(value)),
                };
                let record = fields
                    .iter()
                    .map(|field| {
                        (
                            field.clone(),
                            explicit.get(field).cloned().unwrap_or(EvalValue::Undefined),
                        )
                    })
                    .collect::<HashMap<_, _>>();
                let record = env.allocate_record(record);
                env.call_method(target, P2IrMethod::ArrayPush, vec![record]);
            }
            P2IrStmt::Block { body } => {
                env.push_frame();
                let control = eval_statements(body, env, functions)?;
                env.pop_frame();
                if control != EvalControl::None {
                    return Ok(control);
                }
            }
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                let branch = if eval_expr(condition, env, functions)?.number() != 0.0 {
                    then_body
                } else {
                    else_body
                };
                env.push_frame();
                let control = eval_statements(branch, env, functions)?;
                env.pop_frame();
                if control != EvalControl::None {
                    return Ok(control);
                }
            }
            P2IrStmt::While {
                condition, body, ..
            } => {
                let mut steps = 0;
                while eval_value!(condition).number() != 0.0 {
                    if steps >= CODEGEN_IR_MAX_LOOP_STEPS {
                        return Err(P2IrValidationError::LoopLimitExceeded {
                            limit: CODEGEN_IR_MAX_LOOP_STEPS,
                        });
                    }
                    env.push_frame();
                    let control = eval_statements(body, env, functions)?;
                    env.pop_frame();
                    match control {
                        EvalControl::None => {}
                        EvalControl::Continue => {}
                        EvalControl::Break => break,
                        control @ EvalControl::Return(_) | control @ EvalControl::Throw(_) => {
                            return Ok(control);
                        }
                    }
                    steps += 1;
                }
            }
            P2IrStmt::ParallelFor {
                condition, body, ..
            } => {
                let mut steps = 0;
                while eval_value!(condition).number() != 0.0 {
                    if steps >= CODEGEN_IR_MAX_LOOP_STEPS {
                        return Err(P2IrValidationError::LoopLimitExceeded {
                            limit: CODEGEN_IR_MAX_LOOP_STEPS,
                        });
                    }
                    env.push_frame();
                    let control = eval_statements(body, env, functions)?;
                    env.pop_frame();
                    match control {
                        EvalControl::None => {}
                        EvalControl::Continue => {}
                        EvalControl::Break => break,
                        control @ EvalControl::Return(_) | control @ EvalControl::Throw(_) => {
                            return Ok(control);
                        }
                    }
                    steps += 1;
                }
            }
            P2IrStmt::DoWhile { body, condition } => {
                let mut steps = 0;
                loop {
                    if steps >= CODEGEN_IR_MAX_LOOP_STEPS {
                        return Err(P2IrValidationError::LoopLimitExceeded {
                            limit: CODEGEN_IR_MAX_LOOP_STEPS,
                        });
                    }
                    env.push_frame();
                    let control = eval_statements(body, env, functions)?;
                    env.pop_frame();
                    match control {
                        EvalControl::None | EvalControl::Continue => {}
                        EvalControl::Break => break,
                        control @ EvalControl::Return(_) | control @ EvalControl::Throw(_) => {
                            return Ok(control);
                        }
                    }
                    steps += 1;
                    if eval_value!(condition).number() == 0.0 {
                        break;
                    }
                }
            }
            P2IrStmt::Break => return Ok(EvalControl::Break),
            P2IrStmt::Continue => return Ok(EvalControl::Continue),
            P2IrStmt::Return { value } => {
                return Ok(EvalControl::Return(eval_value!(value)));
            }
            P2IrStmt::Throw { value } => {
                return Ok(EvalControl::Throw(eval_value!(value)));
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_name,
                catch_body,
            } => {
                env.push_frame();
                let control = eval_statements(try_body, env, functions)?;
                env.pop_frame();
                match control {
                    EvalControl::Throw(value) => {
                        env.push_frame();
                        env.declare(catch_name, value);
                        let catch_control = eval_statements(catch_body, env, functions)?;
                        env.pop_frame();
                        if catch_control != EvalControl::None {
                            return Ok(catch_control);
                        }
                    }
                    EvalControl::None => {}
                    other => return Ok(other),
                }
            }
        }
    }
    Ok(EvalControl::None)
}

fn eval_expr(
    expr: &P2IrExpr,
    env: &mut EvalEnv,
    functions: &HashMap<&str, &P2IrFunction>,
) -> Result<EvalValue, P2IrValidationError> {
    eval_expr_control(expr, env, functions)?.into_value()
}

fn eval_expr_control(
    expr: &P2IrExpr,
    env: &mut EvalEnv,
    functions: &HashMap<&str, &P2IrFunction>,
) -> Result<EvalExprControl, P2IrValidationError> {
    macro_rules! eval_value {
        ($expr:expr) => {
            match eval_expr_control($expr, env, functions)? {
                EvalExprControl::Value(value) => value,
                EvalExprControl::Throw(value) => return Ok(EvalExprControl::Throw(value)),
            }
        };
    }

    match expr {
        P2IrExpr::Const(value) => Ok(EvalExprControl::Value(EvalValue::Number(*value))),
        P2IrExpr::Undefined => Ok(EvalExprControl::Value(EvalValue::Undefined)),
        P2IrExpr::Tag(value) => Ok(EvalExprControl::Value(EvalValue::Tag(value.clone()))),
        P2IrExpr::Local(name) => Ok(EvalExprControl::Value(env.get(name))),
        P2IrExpr::Call { callee, args } => eval_call_control(callee, args, env, functions),
        P2IrExpr::Intrinsic { intrinsic, args } => {
            let values = args
                .iter()
                .map(|arg| match eval_expr_control(arg, env, functions)? {
                    EvalExprControl::Value(value) => Ok(Ok(value)),
                    EvalExprControl::Throw(value) => Ok(Err(value)),
                })
                .collect::<Result<Vec<_>, P2IrValidationError>>()?;
            let values = match values.into_iter().collect::<Result<Vec<_>, _>>() {
                Ok(values) => values,
                Err(value) => return Ok(EvalExprControl::Throw(value)),
            };
            Ok(EvalExprControl::Value(match intrinsic {
                // The interpreter has no dynamic-object heap, so a keyed invoke
                // has nothing to look the method up in.
                P2IrIntrinsic::DynInvoke => {
                    return Err(P2IrValidationError::NotSupported {
                        reason: "dyn-invoke",
                    });
                }
                P2IrIntrinsic::MathAbs => EvalValue::Number(values[0].number().abs()),
                P2IrIntrinsic::MathAtan2 => {
                    EvalValue::Number(values[0].number().atan2(values[1].number()))
                }
                P2IrIntrinsic::MathCeil => EvalValue::Number(values[0].number().ceil()),
                P2IrIntrinsic::MathCos => EvalValue::Number(values[0].number().cos()),
                P2IrIntrinsic::MathFloor => EvalValue::Number(values[0].number().floor()),
                // Round to nearest f32 (single rounding), matching JS Math.fround.
                P2IrIntrinsic::MathFround => EvalValue::Number(values[0].number() as f32 as f64),
                P2IrIntrinsic::MathHypot => {
                    EvalValue::Number(values[0].number().hypot(values[1].number()))
                }
                P2IrIntrinsic::MathImul => EvalValue::Number(f64::from(
                    js_to_i32(values[0].number()).wrapping_mul(js_to_i32(values[1].number())),
                )),
                P2IrIntrinsic::MathMax => {
                    let left = values[0].number();
                    let right = values[1].number();
                    EvalValue::Number(if left.is_nan() || right.is_nan() {
                        f64::NAN
                    } else {
                        left.max(right)
                    })
                }
                P2IrIntrinsic::MathMin => {
                    let left = values[0].number();
                    let right = values[1].number();
                    EvalValue::Number(if left.is_nan() || right.is_nan() {
                        f64::NAN
                    } else {
                        left.min(right)
                    })
                }
                P2IrIntrinsic::MathPow => {
                    EvalValue::Number(js_math_pow(values[0].number(), values[1].number()))
                }
                P2IrIntrinsic::MathRound => EvalValue::Number((values[0].number() + 0.5).floor()),
                P2IrIntrinsic::MathSign => {
                    let v = values[0].number();
                    EvalValue::Number(if v.is_nan() {
                        f64::NAN
                    } else if v > 0.0 {
                        1.0
                    } else if v < 0.0 {
                        -1.0
                    } else {
                        // Covers both +0.0 and -0.0; JS Math.sign returns 0.
                        0.0
                    })
                }
                P2IrIntrinsic::MathSin => EvalValue::Number(values[0].number().sin()),
                P2IrIntrinsic::MathSqrt => EvalValue::Number(values[0].number().sqrt()),
                P2IrIntrinsic::MathTan => EvalValue::Number(values[0].number().tan()),
                P2IrIntrinsic::MathTrunc => EvalValue::Number(values[0].number().trunc()),
                P2IrIntrinsic::NumberIsNan => EvalValue::Number(if values[0].number().is_nan() {
                    1.0
                } else {
                    0.0
                }),
                // Number.isFinite(x): true iff x is a finite f64 (not NaN, not +/-Infinity).
                P2IrIntrinsic::NumberIsFinite => {
                    EvalValue::Number(if values[0].number().is_finite() {
                        1.0
                    } else {
                        0.0
                    })
                }
                // Global isNaN(x): coerces to number first (same as Number.isNaN for f64 inputs).
                P2IrIntrinsic::GlobalIsNan => EvalValue::Number(if values[0].number().is_nan() {
                    1.0
                } else {
                    0.0
                }),
                // Global isFinite(x): same as Number.isFinite for f64 inputs.
                P2IrIntrinsic::GlobalIsFinite => {
                    EvalValue::Number(if values[0].number().is_finite() {
                        1.0
                    } else {
                        0.0
                    })
                }
                P2IrIntrinsic::RngXoshiro256PlusPlus => {
                    EvalValue::Number(xoshiro256pp_lane(&values))
                }
                P2IrIntrinsic::DynObjCreate
                | P2IrIntrinsic::DynObjCreateWithProto
                | P2IrIntrinsic::DynGet
                | P2IrIntrinsic::DynSlot
                | P2IrIntrinsic::DynSlotGet
                | P2IrIntrinsic::DynSlotSet
                | P2IrIntrinsic::DynGetValue
                | P2IrIntrinsic::DynGetOwnPropertyDescriptor
                | P2IrIntrinsic::DynToNumber
                | P2IrIntrinsic::DynToBoolean
                | P2IrIntrinsic::DynTypeof
                | P2IrIntrinsic::DynAdd
                | P2IrIntrinsic::DynLessThan
                | P2IrIntrinsic::DynLessThanEq
                | P2IrIntrinsic::DynGreaterThan
                | P2IrIntrinsic::DynGreaterThanEq
                | P2IrIntrinsic::DynAssumeHylo
                | P2IrIntrinsic::DynSet
                | P2IrIntrinsic::DynDefineProperty
                | P2IrIntrinsic::DynDefineAccessor
                | P2IrIntrinsic::DynIsArray
                | P2IrIntrinsic::DynPrivateGet
                | P2IrIntrinsic::DynPrivateSet
                | P2IrIntrinsic::DynPrivateDefine
                | P2IrIntrinsic::DynPrivateHas
                | P2IrIntrinsic::DynPrivateDefineAccessor
                | P2IrIntrinsic::DynHasOwnValue
                | P2IrIntrinsic::DynDeleteValue
                | P2IrIntrinsic::DynGetOwnPropertyDescriptorValue
                | P2IrIntrinsic::DynReceiverHandle
                | P2IrIntrinsic::DynDelete
                | P2IrIntrinsic::DynHasOwn
                | P2IrIntrinsic::DynHas
                | P2IrIntrinsic::DynOwnKeysCount
                | P2IrIntrinsic::DynOwnKeysGet
                | P2IrIntrinsic::DynBoxTag
                | P2IrIntrinsic::DynBoxNumber
                | P2IrIntrinsic::DynToPropertyKey
                | P2IrIntrinsic::DynToPropertyKeyNumber
                | P2IrIntrinsic::DynBoxObject
                | P2IrIntrinsic::DynUnboxObject
                | P2IrIntrinsic::DynBoxArray
                | P2IrIntrinsic::DynUnboxArray
                | P2IrIntrinsic::DynBoxBool
                | P2IrIntrinsic::DynBoxNull
                | P2IrIntrinsic::DynBoxUndefined
                | P2IrIntrinsic::DynBoxSymbolIterator
                | P2IrIntrinsic::DynBoxSymbolToPrimitive
                | P2IrIntrinsic::DynBoxStaticSymbol
                | P2IrIntrinsic::DynIsUndefined
                | P2IrIntrinsic::DynStrictEq
                | P2IrIntrinsic::DynStrictNe
                | P2IrIntrinsic::DynSameValue => {
                    return Err(P2IrValidationError::NotSupported {
                        reason: "dyn-object-eval-not-supported",
                    });
                }
                P2IrIntrinsic::DynCallFn
                | P2IrIntrinsic::DynCallHylo
                | P2IrIntrinsic::DynCallMethod
                | P2IrIntrinsic::DynCellCreate
                | P2IrIntrinsic::DynCellGet
                | P2IrIntrinsic::DynCellSet
                | P2IrIntrinsic::DynEnvCell
                | P2IrIntrinsic::DynEnvGet
                | P2IrIntrinsic::DynEnvGetNumber
                | P2IrIntrinsic::DynEnvSet => {
                    return Err(P2IrValidationError::NotSupported {
                        reason: "dyn-call-fn-eval-not-supported",
                    });
                }
            }))
        }
        P2IrExpr::Record { fields, .. } => {
            let mut lowered_fields = HashMap::new();
            for field in fields {
                lowered_fields.insert(field.name.clone(), eval_value!(&field.value));
            }
            Ok(EvalExprControl::Value(env.allocate_record(lowered_fields)))
        }
        P2IrExpr::Field { target, field } => {
            let target = eval_value!(target);
            Ok(EvalExprControl::Value(env.get_field(target, field)))
        }
        P2IrExpr::StructField {
            target,
            index,
            field,
            ..
        } => {
            let target = eval_value!(target);
            let index = eval_value!(index);
            let target = env.get_index(target, index);
            Ok(EvalExprControl::Value(env.get_field(target, field)))
        }
        P2IrExpr::PairKey { left, right } => {
            let left = eval_value!(left).number() as i64;
            let right = eval_value!(right).number() as i64;
            Ok(EvalExprControl::Value(EvalValue::PairKey(left, right)))
        }
        P2IrExpr::Array { elements, .. } | P2IrExpr::HyloArray { elements, .. } => {
            let elements = elements
                .iter()
                .map(
                    |element| match eval_expr_control(element, env, functions)? {
                        EvalExprControl::Value(value) => Ok(Ok(value)),
                        EvalExprControl::Throw(value) => Ok(Err(value)),
                    },
                )
                .collect::<Result<Vec<_>, P2IrValidationError>>()?;
            let elements = match elements.into_iter().collect::<Result<Vec<_>, _>>() {
                Ok(elements) => elements,
                Err(value) => return Ok(EvalExprControl::Throw(value)),
            };
            Ok(EvalExprControl::Value(env.allocate_array(elements)))
        }
        P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. } => Ok(EvalExprControl::Value(env.allocate_map())),
        P2IrExpr::StringMap | P2IrExpr::StringTemplate { .. } => {
            Err(P2IrValidationError::NotSupported {
                reason: "string-map-eval-not-supported",
            })
        }
        P2IrExpr::StructArray { .. } => Ok(EvalExprControl::Value(env.allocate_array(Vec::new()))),
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            let target = eval_value!(target);
            let index = eval_value!(index);
            Ok(EvalExprControl::Value(env.get_index(target, index)))
        }
        P2IrExpr::HyloArrayLength { target } => {
            let target = eval_value!(target);
            Ok(EvalExprControl::Value(EvalValue::Number(
                env.array_length(target),
            )))
        }
        P2IrExpr::DynOwnPropertyNames { .. } => Err(P2IrValidationError::NotSupported {
            reason: "dyn-own-property-names-eval-not-supported",
        }),
        P2IrExpr::HyloArraySameValue { .. } => Err(P2IrValidationError::NotSupported {
            reason: "hylo-array-same-value-eval-not-supported",
        }),
        P2IrExpr::StructIndex { target, index, .. } => {
            let target = eval_value!(target);
            let index = eval_value!(index);
            Ok(EvalExprControl::Value(env.get_index(target, index)))
        }
        P2IrExpr::Update {
            name,
            delta,
            result,
        } => {
            let previous = env.get(name);
            let next = EvalValue::Number(previous.number() + delta);
            env.assign(name, next.clone());
            Ok(EvalExprControl::Value(match result {
                P2IrUpdateResult::Previous => previous,
                P2IrUpdateResult::Next => next,
            }))
        }
        P2IrExpr::Method {
            target,
            method,
            args,
        } => {
            let target = eval_value!(target);
            let args = args
                .iter()
                .map(|arg| match eval_expr_control(arg, env, functions)? {
                    EvalExprControl::Value(value) => Ok(Ok(value)),
                    EvalExprControl::Throw(value) => Ok(Err(value)),
                })
                .collect::<Result<Vec<_>, P2IrValidationError>>()?;
            let args = match args.into_iter().collect::<Result<Vec<_>, _>>() {
                Ok(args) => args,
                Err(value) => return Ok(EvalExprControl::Throw(value)),
            };
            Ok(EvalExprControl::Value(
                env.call_method(target, *method, args),
            ))
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            if eval_value!(condition).number() != 0.0 {
                eval_expr_control(when_true, env, functions)
            } else {
                eval_expr_control(when_false, env, functions)
            }
        }
        P2IrExpr::Logical { op, left, right } => {
            let left = eval_value!(left);
            match op {
                P2IrLogicalOp::And if left.number() == 0.0 => Ok(EvalExprControl::Value(left)),
                P2IrLogicalOp::And => eval_expr_control(right, env, functions),
                P2IrLogicalOp::Or if left.number() != 0.0 => Ok(EvalExprControl::Value(left)),
                P2IrLogicalOp::Or => eval_expr_control(right, env, functions),
            }
        }
        P2IrExpr::Not { value } => Ok(EvalExprControl::Value(EvalValue::Number(
            if eval_value!(value).number() == 0.0 {
                1.0
            } else {
                0.0
            },
        ))),
        P2IrExpr::Binary { op, left, right } => {
            let left_value = eval_value!(left);
            let right_value = eval_value!(right);
            if matches!(op, P2IrBinaryOp::Equal | P2IrBinaryOp::NotEqual) {
                let equal = left_value.equals(&right_value);
                return Ok(EvalExprControl::Value(EvalValue::Number(match op {
                    P2IrBinaryOp::Equal => bool_number(equal),
                    P2IrBinaryOp::NotEqual => bool_number(!equal),
                    _ => unreachable!("equality guarded above"),
                })));
            }
            let left = left_value.number();
            let right = right_value.number();
            Ok(EvalExprControl::Value(EvalValue::Number(match op {
                P2IrBinaryOp::Add => left + right,
                P2IrBinaryOp::Sub => left - right,
                P2IrBinaryOp::Mul => left * right,
                P2IrBinaryOp::Div => left / right,
                P2IrBinaryOp::Mod | P2IrBinaryOp::PositiveMod | P2IrBinaryOp::PositiveIntMod => {
                    left % right
                }
                P2IrBinaryOp::BitAnd | P2IrBinaryOp::PositiveIntBitAnd => {
                    f64::from(js_to_i32(left) & js_to_i32(right))
                }
                P2IrBinaryOp::BitOr | P2IrBinaryOp::PositiveIntBitOr => {
                    f64::from(js_to_i32(left) | js_to_i32(right))
                }
                P2IrBinaryOp::BitXor | P2IrBinaryOp::PositiveIntBitXor => {
                    f64::from(js_to_i32(left) ^ js_to_i32(right))
                }
                P2IrBinaryOp::LeftShift | P2IrBinaryOp::PositiveIntLeftShift => {
                    f64::from(js_to_i32(left).wrapping_shl(js_shift_count(right)))
                }
                P2IrBinaryOp::SignedRightShift | P2IrBinaryOp::PositiveIntSignedRightShift => {
                    f64::from(js_to_i32(left) >> js_shift_count(right))
                }
                P2IrBinaryOp::UnsignedRightShift | P2IrBinaryOp::PositiveIntUnsignedRightShift => {
                    f64::from(js_to_u32(left).wrapping_shr(js_shift_count(right)))
                }
                P2IrBinaryOp::GreaterThan => bool_number(left > right),
                P2IrBinaryOp::LessThan => bool_number(left < right),
                P2IrBinaryOp::GreaterThanOrEqual => bool_number(left >= right),
                P2IrBinaryOp::LessThanOrEqual => bool_number(left <= right),
                P2IrBinaryOp::Equal | P2IrBinaryOp::NotEqual => {
                    unreachable!("equality handled before numeric coercion")
                }
            })))
        }
        P2IrExpr::FnVal { .. } => {
            return Err(P2IrValidationError::NotSupported {
                reason: "fn-val-eval-not-supported",
            });
        }
        P2IrExpr::ClosureVal { .. } => {
            return Err(P2IrValidationError::NotSupported {
                reason: "closure-val-eval-not-supported",
            });
        }
    }
}

fn js_math_pow(base: f64, exponent: f64) -> f64 {
    if base.abs() == 1.0 && exponent.is_infinite() {
        f64::NAN
    } else {
        base.powf(exponent)
    }
}

fn bool_number(value: bool) -> f64 {
    if value { 1.0 } else { 0.0 }
}

fn eval_call_control(
    callee: &str,
    args: &[P2IrExpr],
    env: &mut EvalEnv,
    functions: &HashMap<&str, &P2IrFunction>,
) -> Result<EvalExprControl, P2IrValidationError> {
    let function = functions
        .get(callee)
        .ok_or_else(|| P2IrValidationError::UndefinedFunction {
            name: callee.to_string(),
        })?;
    let values = args
        .iter()
        .map(|arg| match eval_expr_control(arg, env, functions)? {
            EvalExprControl::Value(value) => Ok(Ok(value)),
            EvalExprControl::Throw(value) => Ok(Err(value)),
        })
        .collect::<Result<Vec<_>, P2IrValidationError>>()?;
    let values = match values.into_iter().collect::<Result<Vec<_>, _>>() {
        Ok(values) => values,
        Err(value) => return Ok(EvalExprControl::Throw(value)),
    };
    match eval_function_in_env(function, functions, &values, env)? {
        EvalControl::Return(value) => Ok(EvalExprControl::Value(value)),
        EvalControl::Throw(value) => Ok(EvalExprControl::Throw(value)),
        EvalControl::None | EvalControl::Break | EvalControl::Continue => {
            Ok(EvalExprControl::Value(EvalValue::Number(0.0)))
        }
    }
}

fn js_to_i32(value: f64) -> i32 {
    js_to_u32(value) as i32
}

fn js_to_u32(value: f64) -> u32 {
    if !value.is_finite() || value == 0.0 {
        return 0;
    }
    value.trunc().rem_euclid(4_294_967_296.0) as u32
}

fn js_shift_count(value: f64) -> u32 {
    js_to_u32(value) & 31
}

fn xoshiro256pp_lane(values: &[EvalValue]) -> f64 {
    let lane = js_to_u32(values[0].number());
    let s0 = u64_from_lanes(values[1].number(), values[2].number());
    let s1 = u64_from_lanes(values[3].number(), values[4].number());
    let s2 = u64_from_lanes(values[5].number(), values[6].number());
    let s3 = u64_from_lanes(values[7].number(), values[8].number());
    let result = s0.wrapping_add(s3).rotate_left(23).wrapping_add(s0);
    let t = s1 << 17;
    let next_s2 = s2 ^ s0;
    let next_s3 = s3 ^ s1;
    let next_s1 = s1 ^ next_s2;
    let next_s0 = s0 ^ next_s3;
    let next_s2 = next_s2 ^ t;
    let next_s3 = next_s3.rotate_left(45);
    f64::from(match lane {
        0 => low_u32(result),
        1 => high_u32(result),
        2 => low_u32(next_s0),
        3 => high_u32(next_s0),
        4 => low_u32(next_s1),
        5 => high_u32(next_s1),
        6 => low_u32(next_s2),
        7 => high_u32(next_s2),
        8 => low_u32(next_s3),
        9 => high_u32(next_s3),
        _ => 0,
    })
}

fn u64_from_lanes(low: f64, high: f64) -> u64 {
    u64::from(js_to_u32(low)) | (u64::from(js_to_u32(high)) << 32)
}

fn low_u32(value: u64) -> u32 {
    value as u32
}

fn high_u32(value: u64) -> u32 {
    (value >> 32) as u32
}

fn count_statement(statement: &P2IrStmt, metrics: &mut P2IrMetrics) {
    // A debug-line marker is metadata, not a statement: it emits no instruction
    // and must not change the reported IR shape.
    if matches!(statement, P2IrStmt::DebugLine { .. }) {
        return;
    }
    metrics.statements += 1;
    match statement {
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { value, .. } => {
            metrics.locals += 1;
            count_expr(value, metrics);
        }
        P2IrStmt::Assign { value, .. } | P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
            count_expr(value, metrics);
        }
        P2IrStmt::Call { args, .. } => {
            for arg in args {
                count_expr(arg, metrics);
            }
        }
        P2IrStmt::AssignField { target, value, .. } => {
            count_expr(target, metrics);
            count_expr(value, metrics);
        }
        P2IrStmt::AssignIndex {
            target,
            index,
            value,
        }
        | P2IrStmt::StaticAssignIndex {
            target,
            index,
            value,
        }
        | P2IrStmt::StaticAssignIndexNoLength {
            target,
            index,
            value,
        } => {
            count_expr(target, metrics);
            count_expr(index, metrics);
            count_expr(value, metrics);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            count_expr(target, metrics);
            count_expr(index, metrics);
            count_expr(value, metrics);
        }
        P2IrStmt::Method { target, args, .. } => {
            count_expr(target, metrics);
            for arg in args {
                count_expr(arg, metrics);
            }
        }
        P2IrStmt::StaticArrayPush { target, value } => {
            count_expr(target, metrics);
            count_expr(value, metrics);
        }
        P2IrStmt::StructArrayPush { target, value, .. } => {
            count_expr(target, metrics);
            count_expr(value, metrics);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            count_expr(target, metrics);
            for value in values {
                count_expr(&value.value, metrics);
            }
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
        P2IrStmt::Block { body } => {
            for statement in body {
                count_statement(statement, metrics);
            }
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            count_expr(condition, metrics);
            for statement in then_body {
                count_statement(statement, metrics);
            }
            for statement in else_body {
                count_statement(statement, metrics);
            }
        }
        P2IrStmt::While {
            condition, body, ..
        } => {
            count_expr(condition, metrics);
            for statement in body {
                count_statement(statement, metrics);
            }
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            count_expr(condition, metrics);
            for statement in body {
                count_statement(statement, metrics);
            }
        }
        P2IrStmt::DoWhile { body, condition } => {
            for statement in body {
                count_statement(statement, metrics);
            }
            count_expr(condition, metrics);
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            metrics.locals += 1;
            for statement in try_body {
                count_statement(statement, metrics);
            }
            for statement in catch_body {
                count_statement(statement, metrics);
            }
        }
    }
}

fn count_expr(expr: &P2IrExpr, metrics: &mut P2IrMetrics) {
    metrics.expressions += 1;
    match expr {
        P2IrExpr::Binary { left, right, .. } => {
            count_expr(left, metrics);
            count_expr(right, metrics);
        }
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                count_expr(arg, metrics);
            }
        }
        P2IrExpr::PairKey { left, right } => {
            count_expr(left, metrics);
            count_expr(right, metrics);
        }
        P2IrExpr::Array {
            elements,
            capacity_expr,
            ..
        }
        | P2IrExpr::HyloArray {
            elements,
            capacity_expr,
            ..
        } => {
            for element in elements {
                count_expr(element, metrics);
            }
            if let Some(capacity_expr) = capacity_expr {
                count_expr(capacity_expr, metrics);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(capacity_expr) = capacity_expr {
                count_expr(capacity_expr, metrics);
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            count_expr(target, metrics);
            count_expr(index, metrics);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            count_expr(target, metrics);
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            count_expr(left, metrics);
            count_expr(right, metrics);
        }
        P2IrExpr::StructIndex { target, index, .. } => {
            count_expr(target, metrics);
            count_expr(index, metrics);
        }
        P2IrExpr::Update { .. } => {}
        P2IrExpr::Method { target, args, .. } => {
            count_expr(target, metrics);
            for arg in args {
                count_expr(arg, metrics);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                count_expr(&field.value, metrics);
            }
        }
        P2IrExpr::Field { target, .. } => {
            count_expr(target, metrics);
        }
        P2IrExpr::StructField { target, index, .. } => {
            count_expr(target, metrics);
            count_expr(index, metrics);
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            count_expr(condition, metrics);
            count_expr(when_true, metrics);
            count_expr(when_false, metrics);
        }
        P2IrExpr::Logical { left, right, .. } => {
            count_expr(left, metrics);
            count_expr(right, metrics);
        }
        P2IrExpr::Not { value } => {
            count_expr(value, metrics);
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let StringTemplatePart::Number(expr) = part {
                    count_expr(expr, metrics);
                }
            }
        }
        P2IrExpr::FnVal { .. } => {}
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                count_expr(capture.expr(), metrics);
            }
        }
    }
}

fn intrinsic_name(intrinsic: P2IrIntrinsic) -> &'static str {
    match intrinsic {
        P2IrIntrinsic::MathAbs => "Math.abs",
        P2IrIntrinsic::MathAtan2 => "Math.atan2",
        P2IrIntrinsic::MathCeil => "Math.ceil",
        P2IrIntrinsic::MathCos => "Math.cos",
        P2IrIntrinsic::MathFloor => "Math.floor",
        P2IrIntrinsic::MathFround => "Math.fround",
        P2IrIntrinsic::MathHypot => "Math.hypot",
        P2IrIntrinsic::MathImul => "Math.imul",
        P2IrIntrinsic::MathMax => "Math.max",
        P2IrIntrinsic::MathMin => "Math.min",
        P2IrIntrinsic::MathPow => "Math.pow",
        P2IrIntrinsic::MathRound => "Math.round",
        P2IrIntrinsic::MathSign => "Math.sign",
        P2IrIntrinsic::MathSin => "Math.sin",
        P2IrIntrinsic::MathSqrt => "Math.sqrt",
        P2IrIntrinsic::MathTan => "Math.tan",
        P2IrIntrinsic::MathTrunc => "Math.trunc",
        P2IrIntrinsic::NumberIsNan => "Number.isNaN",
        P2IrIntrinsic::NumberIsFinite => "Number.isFinite",
        P2IrIntrinsic::GlobalIsNan => "isNaN",
        P2IrIntrinsic::GlobalIsFinite => "isFinite",
        P2IrIntrinsic::RngXoshiro256PlusPlus => "Hylo.rng.xoshiro256pp",
        P2IrIntrinsic::DynObjCreate => "hylo_dyn_obj_create",
        P2IrIntrinsic::DynObjCreateWithProto => "hylo_dyn_obj_create_with_proto",
        P2IrIntrinsic::DynGet => "hylo_dyn_get",
        P2IrIntrinsic::DynSlot => "hylo_dyn_slot",
        P2IrIntrinsic::DynSlotGet => "hylo_dyn_slot_get",
        P2IrIntrinsic::DynSlotSet => "hylo_dyn_slot_set",
        P2IrIntrinsic::DynGetValue => "hylo_dyn_get_value",
        P2IrIntrinsic::DynGetOwnPropertyDescriptor => "hylo_dyn_get_own_property_descriptor",
        P2IrIntrinsic::DynToNumber => "hylo_to_number",
        P2IrIntrinsic::DynToBoolean => "hylo_to_boolean",
        P2IrIntrinsic::DynTypeof => "hylo_typeof",
        P2IrIntrinsic::DynAdd => "hylo_add",
        P2IrIntrinsic::DynLessThan => "hylo_less_than",
        P2IrIntrinsic::DynLessThanEq => "hylo_less_than_eq",
        P2IrIntrinsic::DynGreaterThan => "hylo_greater_than",
        P2IrIntrinsic::DynGreaterThanEq => "hylo_greater_than_eq",
        P2IrIntrinsic::DynAssumeHylo => "hylo_assume_hylo",
        P2IrIntrinsic::DynSet => "hylo_dyn_set",
        P2IrIntrinsic::DynDefineProperty => "hylo_dyn_define_property",
        P2IrIntrinsic::DynDefineAccessor => "hylo_dyn_define_accessor",
        P2IrIntrinsic::DynIsArray => "hylo_is_array",
        P2IrIntrinsic::DynPrivateGet => "hylo_dyn_private_get",
        P2IrIntrinsic::DynPrivateSet => "hylo_dyn_private_set",
        P2IrIntrinsic::DynPrivateDefine => "hylo_dyn_private_define",
        P2IrIntrinsic::DynPrivateDefineAccessor => "hylo_dyn_private_define_accessor",
        P2IrIntrinsic::DynReceiverHandle => "hylo_dyn_receiver_handle",
        P2IrIntrinsic::DynHasOwnValue => "hylo_dyn_has_own_value",
        P2IrIntrinsic::DynDeleteValue => "hylo_dyn_delete_value",
        P2IrIntrinsic::DynGetOwnPropertyDescriptorValue => {
            "hylo_dyn_get_own_property_descriptor_value"
        }
        P2IrIntrinsic::DynPrivateHas => "hylo_dyn_private_has",
        P2IrIntrinsic::DynDelete => "hylo_dyn_delete",
        P2IrIntrinsic::DynHasOwn => "hylo_dyn_has_own",
        P2IrIntrinsic::DynHas => "hylo_dyn_has",
        P2IrIntrinsic::DynOwnKeysCount => "hylo_dyn_own_keys_count",
        P2IrIntrinsic::DynOwnKeysGet => "hylo_dyn_own_keys_get",
        P2IrIntrinsic::DynBoxTag => "hylo_dyn_box_tag",
        P2IrIntrinsic::DynBoxNumber => "hylo_box_number",
        P2IrIntrinsic::DynToPropertyKey => "hylo_to_property_key",
        P2IrIntrinsic::DynToPropertyKeyNumber => "hylo_to_property_key_number",
        P2IrIntrinsic::DynBoxObject => "hylo_dyn_box_object",
        P2IrIntrinsic::DynUnboxObject => "hylo_dyn_unbox_object",
        P2IrIntrinsic::DynBoxArray => "hylo_dyn_box_array",
        P2IrIntrinsic::DynUnboxArray => "hylo_dyn_unbox_array",
        P2IrIntrinsic::DynBoxBool => "hylo_dyn_box_bool",
        P2IrIntrinsic::DynBoxNull => "hylo_dyn_box_null",
        P2IrIntrinsic::DynBoxUndefined => "hylo_dyn_box_undefined",
        P2IrIntrinsic::DynBoxSymbolIterator => "hylo_dyn_box_symbol_iterator",
        P2IrIntrinsic::DynBoxSymbolToPrimitive => "hylo_dyn_box_symbol_to_primitive",
        P2IrIntrinsic::DynBoxStaticSymbol => "hylo_dyn_box_static_symbol",
        P2IrIntrinsic::DynIsUndefined => "hylo_is_undefined",
        P2IrIntrinsic::DynStrictEq => "hylo_strict_eq",
        P2IrIntrinsic::DynStrictNe => "hylo_strict_ne",
        P2IrIntrinsic::DynSameValue => "hylo_same_value",
        P2IrIntrinsic::DynCallFn => "dyn-call-fn",
        P2IrIntrinsic::DynCallHylo => "dyn-call-hylo",
        P2IrIntrinsic::DynCallMethod => "dyn-call-method",
        P2IrIntrinsic::DynInvoke => "dyn-invoke",
        P2IrIntrinsic::DynCellCreate => "dyn-cell-create",
        P2IrIntrinsic::DynCellGet => "dyn-cell-get",
        P2IrIntrinsic::DynCellSet => "dyn-cell-set",
        P2IrIntrinsic::DynEnvCell => "dyn-env-cell",
        P2IrIntrinsic::DynEnvGet => "dyn-env-get",
        P2IrIntrinsic::DynEnvGetNumber => "dyn-env-get-number",
        P2IrIntrinsic::DynEnvSet => "dyn-env-set",
    }
}

fn intrinsic_arity(intrinsic: P2IrIntrinsic) -> usize {
    match intrinsic {
        P2IrIntrinsic::MathAbs
        | P2IrIntrinsic::MathCeil
        | P2IrIntrinsic::MathCos
        | P2IrIntrinsic::MathFloor
        | P2IrIntrinsic::MathFround
        | P2IrIntrinsic::MathRound
        | P2IrIntrinsic::MathSin
        | P2IrIntrinsic::MathSqrt
        | P2IrIntrinsic::MathTan
        | P2IrIntrinsic::MathSign
        | P2IrIntrinsic::MathTrunc
        | P2IrIntrinsic::NumberIsNan
        | P2IrIntrinsic::NumberIsFinite
        | P2IrIntrinsic::GlobalIsNan
        | P2IrIntrinsic::GlobalIsFinite => 1,
        P2IrIntrinsic::MathAtan2
        | P2IrIntrinsic::MathHypot
        | P2IrIntrinsic::MathImul
        | P2IrIntrinsic::MathMax
        | P2IrIntrinsic::MathMin
        | P2IrIntrinsic::MathPow => 2,
        P2IrIntrinsic::RngXoshiro256PlusPlus => 9,
        P2IrIntrinsic::DynObjCreate => 0,
        P2IrIntrinsic::DynObjCreateWithProto => 1,
        P2IrIntrinsic::DynOwnKeysCount
        | P2IrIntrinsic::DynIsUndefined
        | P2IrIntrinsic::DynToNumber
        | P2IrIntrinsic::DynToBoolean
        | P2IrIntrinsic::DynTypeof
        | P2IrIntrinsic::DynToPropertyKey
        | P2IrIntrinsic::DynAssumeHylo
        | P2IrIntrinsic::DynBoxObject
        | P2IrIntrinsic::DynUnboxObject
        | P2IrIntrinsic::DynBoxArray
        | P2IrIntrinsic::DynUnboxArray
        | P2IrIntrinsic::DynBoxBool => 1,
        P2IrIntrinsic::DynGet
        | P2IrIntrinsic::DynGetValue
        | P2IrIntrinsic::DynGetOwnPropertyDescriptor
        | P2IrIntrinsic::DynDelete
        | P2IrIntrinsic::DynHasOwn
        | P2IrIntrinsic::DynHas
        | P2IrIntrinsic::DynOwnKeysGet
        | P2IrIntrinsic::DynStrictEq
        | P2IrIntrinsic::DynStrictNe
        | P2IrIntrinsic::DynSameValue
        | P2IrIntrinsic::DynAdd
        | P2IrIntrinsic::DynLessThan
        | P2IrIntrinsic::DynLessThanEq
        | P2IrIntrinsic::DynGreaterThan
        | P2IrIntrinsic::DynGreaterThanEq => 2,
        P2IrIntrinsic::DynSet | P2IrIntrinsic::DynEnvSet => 3,
        P2IrIntrinsic::DynSlot => 2,
        P2IrIntrinsic::DynSlotGet => 3,
        P2IrIntrinsic::DynSlotSet => 4,
        P2IrIntrinsic::DynCellSet => 2,
        P2IrIntrinsic::DynEnvGet | P2IrIntrinsic::DynEnvGetNumber | P2IrIntrinsic::DynEnvCell => 2,
        P2IrIntrinsic::DynCellCreate | P2IrIntrinsic::DynCellGet => 1,
        P2IrIntrinsic::DynDefineProperty => 6,
        P2IrIntrinsic::DynDefineAccessor => 6,
        P2IrIntrinsic::DynIsArray | P2IrIntrinsic::DynReceiverHandle => 1,
        P2IrIntrinsic::DynPrivateGet => 2,
        P2IrIntrinsic::DynPrivateSet => 3,
        P2IrIntrinsic::DynPrivateDefine => 3,
        P2IrIntrinsic::DynPrivateHas => 2,
        P2IrIntrinsic::DynPrivateDefineAccessor => 4,
        P2IrIntrinsic::DynHasOwnValue
        | P2IrIntrinsic::DynDeleteValue
        | P2IrIntrinsic::DynGetOwnPropertyDescriptorValue => 2,
        P2IrIntrinsic::DynBoxTag
        | P2IrIntrinsic::DynBoxNumber
        | P2IrIntrinsic::DynToPropertyKeyNumber
        | P2IrIntrinsic::DynBoxStaticSymbol => 1,
        P2IrIntrinsic::DynBoxNull
        | P2IrIntrinsic::DynBoxUndefined
        | P2IrIntrinsic::DynBoxSymbolIterator
        | P2IrIntrinsic::DynBoxSymbolToPrimitive => 0,
        // Dynamic calls are variable-arity (fn_val + args); arity 0 signals
        // "skip the fixed-arity check" — the validator handles it specially.
        P2IrIntrinsic::DynCallFn
        | P2IrIntrinsic::DynCallHylo
        | P2IrIntrinsic::DynCallMethod
        | P2IrIntrinsic::DynInvoke => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_evaluates_executable_ir() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "sample".to_string(),
            expected: 3,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "x".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Local("x".to_string())),
                            right: Box::new(P2IrExpr::Const(2.0)),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("IR validates");

        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 3);
        assert_eq!(
            ir.summary(),
            "codegen-ir schema=hylo.codegen.ir.v1 entry=hylo_entry locals=1 statements=2 expressions=4 expected=3",
        );
    }

    #[test]
    fn validates_and_evaluates_try_catch_throw_control() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "try_catch_throw".to_string(),
            expected: 7,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "seen".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::TryCatch {
                        try_body: vec![
                            P2IrStmt::Throw {
                                value: P2IrExpr::Const(7.0),
                            },
                            P2IrStmt::Assign {
                                name: "seen".to_string(),
                                value: P2IrExpr::Const(-1.0),
                            },
                        ],
                        catch_name: "thrown".to_string(),
                        catch_body: vec![P2IrStmt::Assign {
                            name: "seen".to_string(),
                            value: P2IrExpr::Local("thrown".to_string()),
                        }],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("seen".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("try/catch IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 7);
    }

    #[test]
    fn evaluates_try_catch_for_throwing_call_statement() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "try_catch_call_statement_throw".to_string(),
            expected: 11,
            functions: vec![P2IrFunction {
            span: None,
                name: "boom".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Throw {
                    value: P2IrExpr::Const(11.0),
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "seen".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::TryCatch {
                        try_body: vec![
                            P2IrStmt::Call {
                                callee: "boom".to_string(),
                                args: vec![],
                            },
                            P2IrStmt::Assign {
                                name: "seen".to_string(),
                                value: P2IrExpr::Const(-1.0),
                            },
                        ],
                        catch_name: "thrown".to_string(),
                        catch_body: vec![P2IrStmt::Assign {
                            name: "seen".to_string(),
                            value: P2IrExpr::Local("thrown".to_string()),
                        }],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("seen".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("try/catch call-statement IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 11);
    }

    #[test]
    fn evaluates_try_catch_for_throwing_call_expression() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "try_catch_call_expression_throw".to_string(),
            expected: 13,
            functions: vec![P2IrFunction {
            span: None,
                name: "boom".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Throw {
                    value: P2IrExpr::Const(13.0),
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "seen".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::TryCatch {
                        try_body: vec![P2IrStmt::Assign {
                            name: "seen".to_string(),
                            value: P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Call {
                                    callee: "boom".to_string(),
                                    args: vec![],
                                }),
                                right: Box::new(P2IrExpr::Const(100.0)),
                            },
                        }],
                        catch_name: "thrown".to_string(),
                        catch_body: vec![P2IrStmt::Assign {
                            name: "seen".to_string(),
                            value: P2IrExpr::Local("thrown".to_string()),
                        }],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("seen".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("try/catch call-expression IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 13);
    }

    #[test]
    fn uncaught_throw_is_not_silently_coerced() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "uncaught_throw".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Throw {
                        value: P2IrExpr::Const(4.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(1.0),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("uncaught throw IR validates");
        assert!(matches!(
            eval_executable_ir(&ir),
            Err(P2IrValidationError::NotSupported {
                reason: "uncaught-throw-eval-not-supported",
            })
        ));
    }

    #[test]
    fn validates_and_evaluates_scoped_blocks() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "scoped_block".to_string(),
            expected: 8,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "value".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::Block {
                        body: vec![
                            P2IrStmt::Let {
                                name: "value".to_string(),
                                value: P2IrExpr::Const(99.0),
                            },
                            P2IrStmt::Assign {
                                name: "value".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("value".to_string())),
                                    right: Box::new(P2IrExpr::Const(1.0)),
                                },
                            },
                        ],
                    },
                    P2IrStmt::Block {
                        body: vec![P2IrStmt::Assign {
                            name: "value".to_string(),
                            value: P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("value".to_string())),
                                right: Box::new(P2IrExpr::Const(7.0)),
                            },
                        }],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("value".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("scoped block validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 8);

        let invalid = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "scoped_block_invalid".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Block {
                        body: vec![P2IrStmt::Let {
                            name: "hidden".to_string(),
                            value: P2IrExpr::Const(1.0),
                        }],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("hidden".to_string()),
                    },
                ],
            },
        };

        let errors = validate_executable_ir(&invalid).expect_err("block local is hidden");
        assert!(errors.contains(&P2IrValidationError::UndefinedLocal {
            name: "hidden".to_string(),
        }));
    }

    #[test]
    fn evaluates_widened_comparison_ops() {
        for (op, left, right, expected) in [
            (P2IrBinaryOp::LessThanOrEqual, 4, 4, 1),
            (P2IrBinaryOp::GreaterThanOrEqual, 5, 4, 1),
            (P2IrBinaryOp::Equal, 7, 7, 1),
            (P2IrBinaryOp::NotEqual, 7, 8, 1),
        ] {
            let ir = P2ExecutableIr {
                schema_version: CODEGEN_IR_VERSION,
                name: "comparison".to_string(),
                expected,
                functions: vec![],
                entry: P2IrFunction {
            span: None,
                    name: "hylo_entry".to_string(),
                    params: vec![],
                    body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op,
                            left: Box::new(P2IrExpr::Const(left as f64)),
                            right: Box::new(P2IrExpr::Const(right as f64)),
                        },
                    }],
                },
            };

            validate_executable_ir(&ir).expect("comparison IR validates");
            assert_eq!(
                eval_executable_ir(&ir).expect("comparison IR evaluates"),
                expected
            );
        }
    }

    #[test]
    fn evaluates_js_bitwise_integer_ops() {
        for (op, left, right, expected) in [
            (P2IrBinaryOp::BitAnd, 0b1100, 0b1010, 0b1000),
            (P2IrBinaryOp::BitOr, 0b1100, 0b1010, 0b1110),
            (P2IrBinaryOp::BitXor, 0b1100, 0b1010, 0b0110),
            (P2IrBinaryOp::LeftShift, 1, 33, 2),
            (P2IrBinaryOp::SignedRightShift, -8, 1, -4),
            (P2IrBinaryOp::UnsignedRightShift, -1, 0, 4_294_967_295),
            (P2IrBinaryOp::UnsignedRightShift, -8, 1, 2_147_483_644),
        ] {
            let ir = P2ExecutableIr {
                schema_version: CODEGEN_IR_VERSION,
                name: "bitwise".to_string(),
                expected,
                functions: vec![],
                entry: P2IrFunction {
            span: None,
                    name: "hylo_entry".to_string(),
                    params: vec![],
                    body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op,
                            left: Box::new(P2IrExpr::Const(left as f64)),
                            right: Box::new(P2IrExpr::Const(right as f64)),
                        },
                    }],
                },
            };

            validate_executable_ir(&ir).expect("bitwise IR validates");
            assert_eq!(
                eval_executable_ir(&ir).expect("bitwise IR evaluates"),
                expected
            );
        }
    }

    #[test]
    fn validates_and_evaluates_positive_constant_modulo() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "modulo".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mod,
                        left: Box::new(P2IrExpr::Const(17.0)),
                        right: Box::new(P2IrExpr::Const(5.0)),
                    },
                }],
            },
        };

        validate_executable_ir(&ir).expect("positive constant modulo validates");
        assert_eq!(eval_executable_ir(&ir).expect("modulo IR evaluates"), 2);

        let dynamic = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "dynamic_modulo".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "divisor".to_string(),
                        value: P2IrExpr::Const(5.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Mod,
                            left: Box::new(P2IrExpr::Const(17.0)),
                            right: Box::new(P2IrExpr::Local("divisor".to_string())),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&dynamic).expect("dynamic modulo divisor validates");
        assert_eq!(
            eval_executable_ir(&dynamic).expect("dynamic modulo IR evaluates"),
            2
        );
    }

    #[test]
    fn evaluates_logical_not() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "logical-not".to_string(),
            expected: 1,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Not {
                            value: Box::new(P2IrExpr::Const(0.0)),
                        }),
                        right: Box::new(P2IrExpr::Not {
                            value: Box::new(P2IrExpr::Const(7.0)),
                        }),
                    },
                }],
            },
        };

        validate_executable_ir(&ir).expect("logical-not IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("logical-not IR evaluates"),
            1
        );
    }

    #[test]
    fn validates_and_evaluates_loop_break() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "break_loop".to_string(),
            expected: 3,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(8.0)),
                        },
                        body: vec![
                            P2IrStmt::If {
                                condition: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Equal,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(3.0)),
                                },
                                then_body: vec![P2IrStmt::Break],
                                else_body: vec![],
                            },
                            P2IrStmt::Assign {
                                name: "i".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(1.0)),
                                },
                            },
                        ],
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("i".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("break in loop validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 3);

        let invalid = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "invalid_break".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Break,
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let errors = validate_executable_ir(&invalid).expect_err("top-level break is rejected");
        assert!(errors.contains(&P2IrValidationError::BreakOutsideLoop));
    }

    #[test]
    fn validates_and_evaluates_loop_continue() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "continue_loop".to_string(),
            expected: 19,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "sum".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(5.0)),
                        },
                        body: vec![
                            P2IrStmt::Assign {
                                name: "i".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(1.0)),
                                },
                            },
                            P2IrStmt::If {
                                condition: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Equal,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(3.0)),
                                },
                                then_body: vec![P2IrStmt::Continue],
                                else_body: vec![],
                            },
                            P2IrStmt::Assign {
                                name: "sum".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("sum".to_string())),
                                    right: Box::new(P2IrExpr::Local("i".to_string())),
                                },
                            },
                        ],
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("sum".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("continue in loop validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 12);

        let invalid = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "invalid_continue".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Continue,
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let errors = validate_executable_ir(&invalid).expect_err("top-level continue is rejected");
        assert!(errors.contains(&P2IrValidationError::ContinueOutsideLoop));
    }

    #[test]
    fn validates_and_evaluates_do_while_continue() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "do_while_continue".to_string(),
            expected: 13,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "sum".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::DoWhile {
                        body: vec![
                            P2IrStmt::Assign {
                                name: "i".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(1.0)),
                                },
                            },
                            P2IrStmt::If {
                                condition: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Equal,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(2.0)),
                                },
                                then_body: vec![P2IrStmt::Continue],
                                else_body: vec![],
                            },
                            P2IrStmt::Assign {
                                name: "sum".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("sum".to_string())),
                                    right: Box::new(P2IrExpr::Local("i".to_string())),
                                },
                            },
                        ],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(5.0)),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("sum".to_string()),
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("do-while continue validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 13);
        assert_eq!(
            ir.summary(),
            "codegen-ir schema=hylo.codegen.ir.v1 entry=hylo_entry locals=2 statements=8 expressions=15 expected=13",
        );
    }

    #[test]
    fn validates_and_evaluates_helper_call() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "helper_call".to_string(),
            expected: 12,
            functions: vec![P2IrFunction {
            span: None,
                name: "bump".to_string(),
                params: vec!["left".to_string(), "right".to_string()],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Local("left".to_string())),
                        right: Box::new(P2IrExpr::Local("right".to_string())),
                    },
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "bump".to_string(),
                        args: vec![
                            P2IrExpr::Conditional {
                                condition: Box::new(P2IrExpr::Logical {
                                    op: P2IrLogicalOp::And,
                                    left: Box::new(P2IrExpr::Const(1.0)),
                                    right: Box::new(P2IrExpr::Const(2.0)),
                                }),
                                when_true: Box::new(P2IrExpr::Const(5.0)),
                                when_false: Box::new(P2IrExpr::Const(50.0)),
                            },
                            P2IrExpr::Conditional {
                                condition: Box::new(P2IrExpr::Const(0.0)),
                                when_true: Box::new(P2IrExpr::Const(60.0)),
                                when_false: Box::new(P2IrExpr::Logical {
                                    op: P2IrLogicalOp::Or,
                                    left: Box::new(P2IrExpr::Const(0.0)),
                                    right: Box::new(P2IrExpr::Const(14.0)),
                                }),
                            },
                        ],
                    },
                }],
            },
        };

        validate_executable_ir(&ir).expect("helper call validates");
        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 19);

        let invalid = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "invalid_helper_call".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "bump".to_string(),
                params: vec!["left".to_string()],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Local("left".to_string()),
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "bump".to_string(),
                        args: vec![P2IrExpr::Const(5.0), P2IrExpr::Const(6.0)],
                    },
                }],
            },
        };

        let errors = validate_executable_ir(&invalid).expect_err("arity mismatch is rejected");
        assert!(errors.contains(&P2IrValidationError::ArityMismatch {
            callee: "bump".to_string(),
            expected: 1,
            found: 2,
        }));
    }

    #[test]
    fn evaluates_fixed_shape_record_fields() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "record_fields".to_string(),
            expected: 3,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "actor".to_string(),
                        value: P2IrExpr::Record {
                            fields: vec![
                                P2IrRecordField {
                                    name: "x".to_string(),
                                    value: P2IrExpr::Const(1.0),
                                },
                                P2IrRecordField {
                                    name: "y".to_string(),
                                    value: P2IrExpr::Const(2.0),
                                },
                            ],
                            simd: None,
                        },
                    },
                    P2IrStmt::AssignField {
                        target: P2IrExpr::Local("actor".to_string()),
                        field: "x".to_string(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("actor".to_string())),
                                field: "x".to_string(),
                            }),
                            right: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("actor".to_string())),
                                field: "y".to_string(),
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Field {
                            target: Box::new(P2IrExpr::Local("actor".to_string())),
                            field: "x".to_string(),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("record IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("record IR evaluates"), 3);
    }

    #[test]
    fn evaluates_fixed_shape_record_tags() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "record_tags".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "actor".to_string(),
                        value: P2IrExpr::Record {
                            fields: vec![
                                P2IrRecordField {
                                    name: "kind".to_string(),
                                    value: P2IrExpr::Tag("enemy".to_string()),
                                },
                                P2IrRecordField {
                                    name: "hp".to_string(),
                                    value: P2IrExpr::Const(2.0),
                                },
                            ],
                            simd: None,
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Conditional {
                            condition: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Equal,
                                left: Box::new(P2IrExpr::Field {
                                    target: Box::new(P2IrExpr::Local("actor".to_string())),
                                    field: "kind".to_string(),
                                }),
                                right: Box::new(P2IrExpr::Tag("enemy".to_string())),
                            }),
                            when_true: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("actor".to_string())),
                                field: "hp".to_string(),
                            }),
                            when_false: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("record tag IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("record tag IR evaluates"), 2);
    }

    #[test]
    fn evaluates_pair_key_equality() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "pair_key".to_string(),
            expected: 1,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Equal,
                        left: Box::new(P2IrExpr::PairKey {
                            left: Box::new(P2IrExpr::Const(3.0)),
                            right: Box::new(P2IrExpr::Const(4.0)),
                        }),
                        right: Box::new(P2IrExpr::PairKey {
                            left: Box::new(P2IrExpr::Const(3.0)),
                            right: Box::new(P2IrExpr::Const(4.0)),
                        }),
                    },
                }],
            },
        };

        validate_executable_ir(&ir).expect("pair-key IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("pair-key IR evaluates"), 1);
    }

    #[test]
    fn evaluates_try_catch_throw_control() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "try_catch".to_string(),
            expected: 7,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::TryCatch {
                    try_body: vec![
                        P2IrStmt::Throw {
                            value: P2IrExpr::Const(7.0),
                        },
                        P2IrStmt::Return {
                            value: P2IrExpr::Const(1.0),
                        },
                    ],
                    catch_name: "e".to_string(),
                    catch_body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Local("e".to_string()),
                    }],
                }],
            },
        };

        validate_executable_ir(&ir).expect("try/catch IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("try/catch IR evaluates"), 7);
    }

    #[test]
    fn evaluates_dense_array_and_pair_key_map() {
        let key = || P2IrExpr::PairKey {
            left: Box::new(P2IrExpr::Const(1.0)),
            right: Box::new(P2IrExpr::Const(2.0)),
        };
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "containers".to_string(),
            expected: 8,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Let {
                        name: "bucket".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![P2IrExpr::Const(7.0)],
                            capacity: None,
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("bucket".to_string()),
                        method: P2IrMethod::ArrayPush,
                        args: vec![P2IrExpr::Const(8.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![key(), P2IrExpr::Local("bucket".to_string())],
                    },
                    P2IrStmt::AssignField {
                        target: P2IrExpr::Local("bucket".to_string()),
                        field: "length".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("bucket".to_string()),
                        method: P2IrMethod::ArrayPush,
                        args: vec![P2IrExpr::Const(8.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Index {
                            target: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Local("map".to_string())),
                                method: P2IrMethod::MapGet,
                                args: vec![key()],
                            }),
                            index: Box::new(P2IrExpr::Const(1.0)),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("container IR validates");
        assert_eq!(eval_executable_ir(&ir).expect("container IR evaluates"), 8);
    }

    #[test]
    fn evaluates_number_keyed_map() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "number_keyed_map".to_string(),
            expected: 42,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(42.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::MapGet,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("number keyed map IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("number keyed map IR evaluates"),
            42
        );
    }

    #[test]
    fn evaluates_map_set_and_set_add_as_receiver_returning_methods() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "map_set_set_add_return_receiver".to_string(),
            expected: 43,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Let {
                        name: "set".to_string(),
                        value: P2IrExpr::Set,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Method {
                                    target: Box::new(P2IrExpr::Local("map".to_string())),
                                    method: P2IrMethod::MapSet,
                                    args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(42.0)],
                                }),
                                method: P2IrMethod::MapGet,
                                args: vec![P2IrExpr::Const(7.0)],
                            }),
                            right: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Method {
                                    target: Box::new(P2IrExpr::Local("set".to_string())),
                                    method: P2IrMethod::SetAdd,
                                    args: vec![P2IrExpr::Const(9.0)],
                                }),
                                method: P2IrMethod::MapGet,
                                args: vec![P2IrExpr::Const(9.0)],
                            }),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("map/set receiver-return IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("map/set receiver-return IR evaluates"),
            43
        );
    }

    #[test]
    fn evaluates_container_delete_as_boolean_returning_method() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "container_delete_returns_boolean".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Let {
                        name: "set".to_string(),
                        value: P2IrExpr::Set,
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(42.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Let {
                        name: "first_map_delete".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::ContainerDelete,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "second_map_delete".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::ContainerDelete,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "first_set_delete".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("set".to_string())),
                            method: P2IrMethod::ContainerDelete,
                            args: vec![P2IrExpr::Const(9.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "second_set_delete".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("set".to_string())),
                            method: P2IrMethod::ContainerDelete,
                            args: vec![P2IrExpr::Const(9.0)],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("first_map_delete".to_string())),
                                right: Box::new(P2IrExpr::Local("second_map_delete".to_string())),
                            }),
                            right: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("first_set_delete".to_string())),
                                right: Box::new(P2IrExpr::Local("second_set_delete".to_string())),
                            }),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("container-delete boolean IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("container-delete boolean IR evaluates"),
            2
        );
    }

    #[test]
    fn evaluates_map_has_with_present_undefined_value() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "map_has_present_undefined".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Undefined],
                    },
                    P2IrStmt::Let {
                        name: "before".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::MapHas,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "deleted".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::ContainerDelete,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("before".to_string())),
                                right: Box::new(P2IrExpr::Local("deleted".to_string())),
                            }),
                            right: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Local("map".to_string())),
                                method: P2IrMethod::MapHas,
                                args: vec![P2IrExpr::Const(7.0)],
                            }),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("map.has undefined IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("map.has undefined IR evaluates"),
            2
        );
    }

    #[test]
    fn evaluates_map_values_in_insertion_order_after_reinsert() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "map_values_order".to_string(),
            expected: 23,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::Map,
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(2.0), P2IrExpr::Const(2.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::ContainerDelete,
                        args: vec![P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(3.0)],
                    },
                    P2IrStmt::Let {
                        name: "values".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::MapValues,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Mul,
                                left: Box::new(P2IrExpr::Index {
                                    target: Box::new(P2IrExpr::Local("values".to_string())),
                                    index: Box::new(P2IrExpr::Const(0.0)),
                                }),
                                right: Box::new(P2IrExpr::Const(10.0)),
                            }),
                            right: Box::new(P2IrExpr::Index {
                                target: Box::new(P2IrExpr::Local("values".to_string())),
                                index: Box::new(P2IrExpr::Const(1.0)),
                            }),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("map-values order IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("map-values order IR evaluates"),
            23
        );
    }

    #[test]
    fn evaluates_set_values_in_insertion_order_after_reinsert() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "set_values_order".to_string(),
            expected: 21,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "set".to_string(),
                        value: P2IrExpr::Set,
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(2.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::ContainerDelete,
                        args: vec![P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Let {
                        name: "values".to_string(),
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("set".to_string())),
                            method: P2IrMethod::SetValues,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Mul,
                                left: Box::new(P2IrExpr::Index {
                                    target: Box::new(P2IrExpr::Local("values".to_string())),
                                    index: Box::new(P2IrExpr::Const(0.0)),
                                }),
                                right: Box::new(P2IrExpr::Const(10.0)),
                            }),
                            right: Box::new(P2IrExpr::Index {
                                target: Box::new(P2IrExpr::Local("values".to_string())),
                                index: Box::new(P2IrExpr::Const(1.0)),
                            }),
                        },
                    },
                ],
            },
        };

        validate_executable_ir(&ir).expect("set-values order IR validates");
        assert_eq!(
            eval_executable_ir(&ir).expect("set-values order IR evaluates"),
            21
        );
    }
}
