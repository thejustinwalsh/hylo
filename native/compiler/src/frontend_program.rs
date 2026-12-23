use std::fmt;

use serde::Deserialize;

use crate::codegen_ir::{
    DynOwnPropertyNamesMode, CODEGEN_IR_VERSION, P2ExecutableIr, P2IrBinaryOp,
    P2IrClosureCapture, P2IrExpr, P2IrFunction, P2IrIntrinsic, P2IrLogicalOp, P2IrMethod,
    P2IrRecordField, P2IrStmt, P2IrUpdateResult, P2IrValidationError, SimdMarking, SimdPrecision,
    is_supported_identifier, validate_executable_ir, P2IrSourceSpan,
};

pub const FRONTEND_PROGRAM_SCHEMA_VERSION: &str = "hylo.frontend.program.v1";

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P1ExecutableExport {
    pub schema_version: String,
    pub name: String,
    pub expected: i64,
    #[serde(default)]
    pub functions: Vec<P1ExecutableFunction>,
    pub entry: P1ExecutableFunction,
}

impl P1ExecutableExport {
    pub fn summary(&self, result: i64) -> String {
        format!(
            "frontend-program schema={} fixture={} result={} expected={}",
            self.schema_version, self.name, result, self.expected,
        )
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct P1SourceSpan {
    pub file: String,
    pub line: u32,
    pub column: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P1ExecutableFunction {
    pub name: String,
    /// Where this function starts in the original TypeScript. DWARF needs a file
    /// and a line per subprogram; the frontend stamps this from the first
    /// statement span in the body.
    #[serde(default)]
    pub span: Option<P1SourceSpan>,
    #[serde(default)]
    pub params: Vec<String>,
    #[serde(default)]
    pub environment: Vec<P1ExecutableClosureCapture>,
    #[serde(default)]
    pub param_struct_arrays: Vec<P1ExecutableStructArrayFact>,
    #[serde(default)]
    pub return_struct_array_fields: Option<Vec<String>>,
    pub statements: Vec<P1ExecutableStmtNode>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P1ExecutableClosureCapture {
    pub name: String,
    pub slot: usize,
    pub hylo_abi: bool,
    #[serde(default)]
    pub mutable: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P1ExecutableStructArrayFact {
    pub name: String,
    pub fields: Vec<String>,
}

/// A SIMD marking on a record value (C7): the record's declared type is a
/// config-declared SIMD vector/matrix, so the backend packs it into a vector
/// register. Deserialized from the frontend's `simd` field on a `record` op.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum P1SimdMarking {
    Vector {
        lanes: u32,
        precision: P1SimdPrecision,
    },
    Matrix {
        rows: u32,
        cols: u32,
        precision: P1SimdPrecision,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum P1SimdPrecision {
    F32,
    F64,
}

/// One part of a string-template key expression, matching `P1ExecutableStringTemplatePart`
/// in the TypeScript frontend.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum P1ExecutableStringTemplatePart {
    Literal { value: String },
    Number { expr: P1ExecutableExpr },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum P1ExecutableExpr {
    Const {
        value: f64,
    },
    Undefined,
    Tag {
        value: String,
    },
    Var {
        name: String,
    },
    Call {
        callee: String,
        args: Vec<P1ExecutableExpr>,
    },
    Intrinsic {
        intrinsic: P1ExecutableIntrinsic,
        args: Vec<P1ExecutableExpr>,
    },
    Record {
        fields: Vec<P1ExecutableRecordField>,
        #[serde(default)]
        simd: Option<P1SimdMarking>,
    },
    Field {
        target: Box<P1ExecutableExpr>,
        field: String,
    },
    StructField {
        target: Box<P1ExecutableExpr>,
        index: Box<P1ExecutableExpr>,
        field: String,
        fields: Vec<String>,
    },
    PairKey {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Array {
        elements: Vec<P1ExecutableExpr>,
        #[serde(default)]
        capacity: Option<u64>,
        #[serde(default)]
        capacity_expr: Option<Box<P1ExecutableExpr>>,
    },
    /// A dense array whose elements are canonical HyloValues, never f64 payloads.
    HyloArray {
        elements: Vec<P1ExecutableExpr>,
        #[serde(default)]
        capacity: Option<u64>,
        #[serde(default)]
        capacity_expr: Option<Box<P1ExecutableExpr>>,
    },
    /// Dyn-object string-key enumeration over a proven dynamic ordinary object.
    DynOwnPropertyNames {
        target: Box<P1ExecutableExpr>,
        #[serde(default)]
        mode: DynOwnPropertyNamesMode,
    },
    StructArray {
        fields: Vec<String>,
        #[serde(default)]
        capacity: Option<u64>,
        #[serde(default)]
        capacity_expr: Option<Box<P1ExecutableExpr>>,
    },
    Map {
        #[serde(default)]
        capacity: Option<u64>,
    },
    Set {
        #[serde(default)]
        capacity: Option<u64>,
    },
    StringMap,
    StringTemplate {
        parts: Vec<P1ExecutableStringTemplatePart>,
    },
    Index {
        target: Box<P1ExecutableExpr>,
        index: Box<P1ExecutableExpr>,
    },
    StaticArrayIndex {
        target: Box<P1ExecutableExpr>,
        index: Box<P1ExecutableExpr>,
    },
    HyloIndex {
        target: Box<P1ExecutableExpr>,
        index: Box<P1ExecutableExpr>,
    },
    HyloArrayLength {
        target: Box<P1ExecutableExpr>,
    },
    HyloArraySameValue {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    StructIndex {
        target: Box<P1ExecutableExpr>,
        index: Box<P1ExecutableExpr>,
        fields: Vec<String>,
    },
    Update {
        name: String,
        delta: f64,
        result: P1ExecutableUpdateResult,
    },
    Method {
        target: Box<P1ExecutableExpr>,
        method: P1ExecutableMethod,
        args: Vec<P1ExecutableExpr>,
    },
    Conditional {
        condition: Box<P1ExecutableExpr>,
        when_true: Box<P1ExecutableExpr>,
        when_false: Box<P1ExecutableExpr>,
    },
    LogicalAnd {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    LogicalOr {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    LogicalNot {
        value: Box<P1ExecutableExpr>,
    },
    Add {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Sub {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Mul {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Div {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Mod {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveMod {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntMod {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntBitAnd {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntBitOr {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntBitXor {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntLeftShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntSignedRightShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    PositiveIntUnsignedRightShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    BitAnd {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    BitOr {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    BitXor {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    LeftShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    SignedRightShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    UnsignedRightShift {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Lt {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Lte {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Gt {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Gte {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Eq {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    Ne {
        left: Box<P1ExecutableExpr>,
        right: Box<P1ExecutableExpr>,
    },
    /// A first-class non-capturing callable registered in the S2/S3 runtime.
    FnVal {
        name: String,
        /// Declared user-visible arity. Kept with the value descriptor so an
        /// indirect-call ABI never has to infer it from a synthetic function
        /// name or raw code pointer.
        #[serde(default)]
        arity: usize,
        /// True when arguments and result use the generic HyloValue lane.
        /// The physical representation is still f64 bits, but the lane is
        /// needed by the P2 verifier and dynamic call boundary.
        #[serde(default)]
        hylo_abi: bool,
        /// Whether the callable receives a boxed `this` value before its
        /// user-visible arguments. This keeps the indirect ABI explicit across
        /// the P1-to-P2 boundary rather than inferring it from a function name.
        #[serde(default)]
        receiver: bool,
    },
    /// S3 callable descriptor with boxed captures. The generated callable body
    /// receives its environment as a hidden first parameter.
    ClosureVal {
        name: String,
        #[serde(default)]
        arity: usize,
        #[serde(default)]
        hylo_abi: bool,
        #[serde(default)]
        receiver: bool,
        captures: Vec<P1ExecutableClosureValueCapture>,
    },
    EnvLoad {
        environment: Box<P1ExecutableExpr>,
        slot: usize,
        #[serde(default)]
        hylo_abi: bool,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(
    tag = "mode",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum P1ExecutableClosureValueCapture {
    Value { value: P1ExecutableExpr },
    Cell { cell: P1ExecutableExpr },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P1ExecutableRecordField {
    pub name: String,
    pub value: P1ExecutableExpr,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum P1ExecutableUpdateResult {
    Previous,
    Next,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum P1ExecutableMethod {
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

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum P1ExecutableIntrinsic {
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
    RngXoshiro256pp,
    DynBoxTag,
    DynBoxNumber,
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
    DynObjCreate,
    DynObjCreateWithProto,
    DynGet,
    DynSlot,
    DynSlotGet,
    DynSlotSet,
    DynGetValue,
    DynGetOwnPropertyDescriptor,
    DynToNumber,
    DynToBoolean,
    DynTypeof,
    DynAdd,
    DynLessThan,
    DynLessThanEq,
    DynGreaterThan,
    DynGreaterThanEq,
    DynAssumeHylo,
    DynSet,
    DynDefineProperty,
    DynDefineAccessor,
    DynIsArray,
    DynPrivateGet,
    DynPrivateSet,
    DynPrivateDefine,
    DynPrivateHas,
    DynPrivateDefineAccessor,
    DynHasOwnValue,
    DynDeleteValue,
    DynGetOwnPropertyDescriptorValue,
    DynReceiverHandle,
    DynDelete,
    DynHas,
    DynHasOwn,
    DynOwnKeysCount,
    DynOwnKeysGet,
    DynIsUndefined,
    DynCallFn,
    DynCallHylo,
    DynCallMethod,
    DynInvoke,
    DynCellCreate,
    DynCellGet,
    DynCellSet,
    DynEnvCell,
    DynEnvGet,
    DynEnvGetNumber,
    DynEnvSet,
    DynStrictEq,
    DynStrictNe,
    DynSameValue,
}

/// A statement plus the source position it was lowered from. The span rides
/// alongside the tagged statement fields in the JSON, so `flatten` captures both
/// without every variant having to declare it.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct P1ExecutableStmtNode {
    #[serde(flatten)]
    pub stmt: P1ExecutableStmt,
    #[serde(default)]
    pub span: Option<P1SourceSpan>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum P1ExecutableStmt {
    Let {
        name: String,
        value: P1ExecutableExpr,
    },
    Assign {
        name: String,
        value: P1ExecutableExpr,
    },
    Call {
        callee: String,
        args: Vec<P1ExecutableExpr>,
    },
    AssignField {
        target: P1ExecutableExpr,
        field: String,
        value: P1ExecutableExpr,
    },
    AssignIndex {
        target: P1ExecutableExpr,
        index: P1ExecutableExpr,
        value: P1ExecutableExpr,
    },
    StaticAssignIndex {
        target: P1ExecutableExpr,
        index: P1ExecutableExpr,
        value: P1ExecutableExpr,
    },
    StaticAssignIndexNoLength {
        target: P1ExecutableExpr,
        index: P1ExecutableExpr,
        value: P1ExecutableExpr,
    },
    AssignStructField {
        target: P1ExecutableExpr,
        index: P1ExecutableExpr,
        field: String,
        fields: Vec<String>,
        value: P1ExecutableExpr,
    },
    Method {
        target: P1ExecutableExpr,
        method: P1ExecutableMethod,
        args: Vec<P1ExecutableExpr>,
    },
    /// S1-only numeric append selected by the frontend's whole-lifetime
    /// closed-buffer proof. It is not Array.prototype.push: native lowering
    /// performs one direct f64 store and length increment with no overflow,
    /// element-width, tag, or unbox path.
    StaticArrayPush {
        target: P1ExecutableExpr,
        value: P1ExecutableExpr,
    },
    StructArrayPush {
        target: P1ExecutableExpr,
        fields: Vec<String>,
        value: P1ExecutableExpr,
    },
    StructArrayPushFields {
        target: P1ExecutableExpr,
        fields: Vec<String>,
        values: Vec<P1ExecutableRecordField>,
    },
    Block {
        statements: Vec<P1ExecutableStmtNode>,
    },
    If {
        condition: P1ExecutableExpr,
        then_statements: Vec<P1ExecutableStmtNode>,
        else_statements: Vec<P1ExecutableStmtNode>,
    },
    While {
        condition: P1ExecutableExpr,
        body_statements: Vec<P1ExecutableStmtNode>,
        /// B4: set when the loop body allocates only iteration-local transients,
        /// so the backend may reset the bump arena to its pre-body offset each
        /// iteration. Absent on older exports -> defaults false.
        #[serde(default)]
        frame_scoped: bool,
    },
    ParallelFor {
        target: String,
        index: String,
        read_fields: Vec<String>,
        write_fields: Vec<String>,
        condition: P1ExecutableExpr,
        body_statements: Vec<P1ExecutableStmtNode>,
        /// B5 step 3b: set when the body allocates only iteration-local transients
        /// (same B4 escape proof as `While::frame_scoped`). Routes to the backend's
        /// untagged worker-pool chunk path with per-worker arenas. Absent on older
        /// exports -> defaults false.
        #[serde(default)]
        frame_scoped: bool,
    },
    DoWhile {
        body_statements: Vec<P1ExecutableStmtNode>,
        condition: P1ExecutableExpr,
    },
    Break,
    Continue,
    Return {
        value: P1ExecutableExpr,
    },
    Throw {
        value: P1ExecutableExpr,
    },
    TryCatch {
        try_body: Vec<P1ExecutableStmtNode>,
        catch_name: String,
        catch_body: Vec<P1ExecutableStmtNode>,
    },
}

#[derive(Debug)]
pub struct P1ExecutableJsonError {
    source: serde_json::Error,
}

impl fmt::Display for P1ExecutableJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "failed to parse P1 executable export JSON: {}",
            self.source
        )
    }
}

impl std::error::Error for P1ExecutableJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum P1ExecutableValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    EmptyName,
    EmptyEntryName,
    InvalidEntryName {
        name: String,
    },
    Ir(P2IrValidationError),
}

impl fmt::Display for P1ExecutableValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported P1 executable export schema `{found}`, expected `{expected}`"
                )
            }
            Self::EmptyName => write!(f, "P1 executable export name is empty"),
            Self::EmptyEntryName => write!(f, "P1 executable entry name is empty"),
            Self::InvalidEntryName { name } => {
                write!(f, "P1 executable entry name `{name}` is not supported")
            }
            Self::Ir(error) => write!(f, "{error}"),
        }
    }
}

pub fn parse_p1_executable_json(input: &str) -> Result<P1ExecutableExport, P1ExecutableJsonError> {
    serde_json::from_str(input).map_err(|source| P1ExecutableJsonError { source })
}

pub fn validate_p1_executable(
    export: &P1ExecutableExport,
) -> Result<(), Vec<P1ExecutableValidationError>> {
    let mut errors = Vec::new();
    if export.schema_version != FRONTEND_PROGRAM_SCHEMA_VERSION {
        errors.push(P1ExecutableValidationError::UnsupportedSchema {
            found: export.schema_version.clone(),
            expected: FRONTEND_PROGRAM_SCHEMA_VERSION,
        });
    }
    if export.name.trim().is_empty() {
        errors.push(P1ExecutableValidationError::EmptyName);
    }
    if export.entry.name.trim().is_empty() {
        errors.push(P1ExecutableValidationError::EmptyEntryName);
    } else if !is_supported_identifier(export.entry.name.as_str()) {
        errors.push(P1ExecutableValidationError::InvalidEntryName {
            name: export.entry.name.clone(),
        });
    }

    if errors.is_empty() {
        let ir = lower_p1_executable_to_ir(export);
        if let Err(ir_errors) = validate_executable_ir(&ir) {
            errors.extend(ir_errors.into_iter().map(P1ExecutableValidationError::Ir));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

pub fn lower_p1_executable_to_ir(export: &P1ExecutableExport) -> P2ExecutableIr {
    P2ExecutableIr {
        schema_version: CODEGEN_IR_VERSION,
        name: export.name.clone(),
        expected: export.expected,
        functions: export.functions.iter().map(lower_function_to_ir).collect(),
        entry: lower_function_to_ir(&export.entry),
    }
}

fn lower_function_to_ir(function: &P1ExecutableFunction) -> P2IrFunction {
    P2IrFunction {
        name: function.name.clone(),
        params: function.params.clone(),
        span: function.span.as_ref().map(|span| P2IrSourceSpan {
            file: span.file.clone(),
            line: span.line,
            column: span.column,
        }),
        body: lower_statements_to_ir(&function.statements),
    }
}

/// A statement lowers to its own IR plus, when it carries a position, a
/// metadata-only marker ahead of it. The marker emits no instruction -- it only
/// moves the builder's current debug location -- so generated code is unchanged
/// and the S1 byte-identical requirement still holds.
fn lower_statement_node_to_ir(node: &P1ExecutableStmtNode) -> Vec<P2IrStmt> {
    let lowered = lower_statement_to_ir(&node.stmt);
    match node.span.as_ref() {
        Some(span) => vec![
            P2IrStmt::DebugLine {
                line: span.line,
                column: span.column,
            },
            lowered,
        ],
        None => vec![lowered],
    }
}

fn lower_statements_to_ir(nodes: &[P1ExecutableStmtNode]) -> Vec<P2IrStmt> {
    nodes.iter().flat_map(lower_statement_node_to_ir).collect()
}

fn lower_statement_to_ir(statement: &P1ExecutableStmt) -> P2IrStmt {
    match statement {
        P1ExecutableStmt::Let { name, value } => P2IrStmt::Let {
            name: name.clone(),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::Assign { name, value } => P2IrStmt::Assign {
            name: name.clone(),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::Call { callee, args } => P2IrStmt::Call {
            callee: callee.clone(),
            args: args.iter().map(lower_expr_to_ir).collect(),
        },
        P1ExecutableStmt::AssignField {
            target,
            field,
            value,
        } => P2IrStmt::AssignField {
            target: lower_expr_to_ir(target),
            field: field.clone(),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::AssignIndex {
            target,
            index,
            value,
        } => P2IrStmt::AssignIndex {
            target: lower_expr_to_ir(target),
            index: lower_expr_to_ir(index),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::StaticAssignIndex {
            target,
            index,
            value,
        } => P2IrStmt::StaticAssignIndex {
            target: lower_expr_to_ir(target),
            index: lower_expr_to_ir(index),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::StaticAssignIndexNoLength {
            target,
            index,
            value,
        } => P2IrStmt::StaticAssignIndexNoLength {
            target: lower_expr_to_ir(target),
            index: lower_expr_to_ir(index),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::AssignStructField {
            target,
            index,
            field,
            fields,
            value,
        } => P2IrStmt::AssignStructField {
            target: lower_expr_to_ir(target),
            index: lower_expr_to_ir(index),
            field: field.clone(),
            fields: fields.clone(),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::Method {
            target,
            method,
            args,
        } => P2IrStmt::Method {
            target: lower_expr_to_ir(target),
            method: lower_method(*method),
            args: args.iter().map(lower_expr_to_ir).collect(),
        },
        P1ExecutableStmt::StaticArrayPush { target, value } => P2IrStmt::StaticArrayPush {
            target: lower_expr_to_ir(target),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::StructArrayPush {
            target,
            fields,
            value,
        } => P2IrStmt::StructArrayPush {
            target: lower_expr_to_ir(target),
            fields: fields.clone(),
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::StructArrayPushFields {
            target,
            fields,
            values,
        } => P2IrStmt::StructArrayPushFields {
            target: lower_expr_to_ir(target),
            fields: fields.clone(),
            values: values
                .iter()
                .map(|value| P2IrRecordField {
                    name: value.name.clone(),
                    value: lower_expr_to_ir(&value.value),
                })
                .collect(),
        },
        P1ExecutableStmt::Block { statements } => P2IrStmt::Block {
            body: lower_statements_to_ir(statements),
        },
        P1ExecutableStmt::If {
            condition,
            then_statements,
            else_statements,
        } => P2IrStmt::If {
            condition: lower_expr_to_ir(condition),
            then_body: lower_statements_to_ir(then_statements),
            else_body: lower_statements_to_ir(else_statements),
        },
        P1ExecutableStmt::While {
            condition,
            body_statements,
            frame_scoped,
        } => P2IrStmt::While {
            condition: lower_expr_to_ir(condition),
            body: lower_statements_to_ir(body_statements),
            frame_scoped: *frame_scoped,
        },
        P1ExecutableStmt::ParallelFor {
            target,
            index,
            read_fields,
            write_fields,
            condition,
            body_statements,
            frame_scoped,
        } => P2IrStmt::ParallelFor {
            target: target.clone(),
            index: index.clone(),
            read_fields: read_fields.clone(),
            write_fields: write_fields.clone(),
            condition: lower_expr_to_ir(condition),
            body: lower_statements_to_ir(body_statements),
            frame_scoped: *frame_scoped,
        },
        P1ExecutableStmt::DoWhile {
            body_statements,
            condition,
        } => P2IrStmt::DoWhile {
            body: lower_statements_to_ir(body_statements),
            condition: lower_expr_to_ir(condition),
        },
        P1ExecutableStmt::Break => P2IrStmt::Break,
        P1ExecutableStmt::Continue => P2IrStmt::Continue,
        P1ExecutableStmt::Return { value } => P2IrStmt::Return {
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::Throw { value } => P2IrStmt::Throw {
            value: lower_expr_to_ir(value),
        },
        P1ExecutableStmt::TryCatch {
            try_body,
            catch_name,
            catch_body,
        } => P2IrStmt::TryCatch {
            try_body: lower_statements_to_ir(try_body),
            catch_name: catch_name.clone(),
            catch_body: lower_statements_to_ir(catch_body),
        },
    }
}

fn lower_simd_marking(marking: P1SimdMarking) -> SimdMarking {
    match marking {
        P1SimdMarking::Vector { lanes, precision } => SimdMarking::Vector {
            lanes,
            precision: lower_simd_precision(precision),
        },
        P1SimdMarking::Matrix {
            rows,
            cols,
            precision,
        } => SimdMarking::Matrix {
            rows,
            cols,
            precision: lower_simd_precision(precision),
        },
    }
}

fn lower_simd_precision(precision: P1SimdPrecision) -> SimdPrecision {
    match precision {
        P1SimdPrecision::F32 => SimdPrecision::F32,
        P1SimdPrecision::F64 => SimdPrecision::F64,
    }
}

fn lower_expr_to_ir(expression: &P1ExecutableExpr) -> P2IrExpr {
    match expression {
        P1ExecutableExpr::Const { value } => P2IrExpr::Const(*value),
        P1ExecutableExpr::Undefined => P2IrExpr::Undefined,
        P1ExecutableExpr::Tag { value } => P2IrExpr::Tag(value.clone()),
        P1ExecutableExpr::Var { name } => P2IrExpr::Local(name.clone()),
        P1ExecutableExpr::Call { callee, args } => P2IrExpr::Call {
            callee: callee.clone(),
            args: args.iter().map(lower_expr_to_ir).collect(),
        },
        P1ExecutableExpr::Intrinsic { intrinsic, args } => P2IrExpr::Intrinsic {
            intrinsic: match intrinsic {
                P1ExecutableIntrinsic::MathAbs => P2IrIntrinsic::MathAbs,
                P1ExecutableIntrinsic::MathAtan2 => P2IrIntrinsic::MathAtan2,
                P1ExecutableIntrinsic::MathCeil => P2IrIntrinsic::MathCeil,
                P1ExecutableIntrinsic::MathCos => P2IrIntrinsic::MathCos,
                P1ExecutableIntrinsic::MathFloor => P2IrIntrinsic::MathFloor,
                P1ExecutableIntrinsic::MathFround => P2IrIntrinsic::MathFround,
                P1ExecutableIntrinsic::MathHypot => P2IrIntrinsic::MathHypot,
                P1ExecutableIntrinsic::MathImul => P2IrIntrinsic::MathImul,
                P1ExecutableIntrinsic::MathMax => P2IrIntrinsic::MathMax,
                P1ExecutableIntrinsic::MathMin => P2IrIntrinsic::MathMin,
                P1ExecutableIntrinsic::MathPow => P2IrIntrinsic::MathPow,
                P1ExecutableIntrinsic::MathRound => P2IrIntrinsic::MathRound,
                P1ExecutableIntrinsic::MathSign => P2IrIntrinsic::MathSign,
                P1ExecutableIntrinsic::MathSin => P2IrIntrinsic::MathSin,
                P1ExecutableIntrinsic::MathSqrt => P2IrIntrinsic::MathSqrt,
                P1ExecutableIntrinsic::MathTan => P2IrIntrinsic::MathTan,
                P1ExecutableIntrinsic::MathTrunc => P2IrIntrinsic::MathTrunc,
                P1ExecutableIntrinsic::NumberIsNan => P2IrIntrinsic::NumberIsNan,
                P1ExecutableIntrinsic::NumberIsFinite => P2IrIntrinsic::NumberIsFinite,
                P1ExecutableIntrinsic::GlobalIsNan => P2IrIntrinsic::GlobalIsNan,
                P1ExecutableIntrinsic::GlobalIsFinite => P2IrIntrinsic::GlobalIsFinite,
                P1ExecutableIntrinsic::RngXoshiro256pp => P2IrIntrinsic::RngXoshiro256PlusPlus,
                P1ExecutableIntrinsic::DynBoxTag => P2IrIntrinsic::DynBoxTag,
                P1ExecutableIntrinsic::DynBoxNumber => P2IrIntrinsic::DynBoxNumber,
                P1ExecutableIntrinsic::DynToPropertyKey => P2IrIntrinsic::DynToPropertyKey,
                P1ExecutableIntrinsic::DynToPropertyKeyNumber => {
                    P2IrIntrinsic::DynToPropertyKeyNumber
                }
                P1ExecutableIntrinsic::DynBoxObject => P2IrIntrinsic::DynBoxObject,
                P1ExecutableIntrinsic::DynUnboxObject => P2IrIntrinsic::DynUnboxObject,
                P1ExecutableIntrinsic::DynBoxArray => P2IrIntrinsic::DynBoxArray,
                P1ExecutableIntrinsic::DynUnboxArray => P2IrIntrinsic::DynUnboxArray,
                P1ExecutableIntrinsic::DynBoxBool => P2IrIntrinsic::DynBoxBool,
                P1ExecutableIntrinsic::DynBoxNull => P2IrIntrinsic::DynBoxNull,
                P1ExecutableIntrinsic::DynBoxUndefined => P2IrIntrinsic::DynBoxUndefined,
                P1ExecutableIntrinsic::DynBoxSymbolIterator => P2IrIntrinsic::DynBoxSymbolIterator,
                P1ExecutableIntrinsic::DynBoxSymbolToPrimitive => {
                    P2IrIntrinsic::DynBoxSymbolToPrimitive
                }
                P1ExecutableIntrinsic::DynBoxStaticSymbol => P2IrIntrinsic::DynBoxStaticSymbol,
                P1ExecutableIntrinsic::DynObjCreate => P2IrIntrinsic::DynObjCreate,
                P1ExecutableIntrinsic::DynObjCreateWithProto => {
                    P2IrIntrinsic::DynObjCreateWithProto
                }
                P1ExecutableIntrinsic::DynGet => P2IrIntrinsic::DynGet,
                P1ExecutableIntrinsic::DynSlot => P2IrIntrinsic::DynSlot,
                P1ExecutableIntrinsic::DynSlotGet => P2IrIntrinsic::DynSlotGet,
                P1ExecutableIntrinsic::DynSlotSet => P2IrIntrinsic::DynSlotSet,
                P1ExecutableIntrinsic::DynGetValue => P2IrIntrinsic::DynGetValue,
                P1ExecutableIntrinsic::DynGetOwnPropertyDescriptor => {
                    P2IrIntrinsic::DynGetOwnPropertyDescriptor
                }
                P1ExecutableIntrinsic::DynToNumber => P2IrIntrinsic::DynToNumber,
                P1ExecutableIntrinsic::DynToBoolean => P2IrIntrinsic::DynToBoolean,
                P1ExecutableIntrinsic::DynTypeof => P2IrIntrinsic::DynTypeof,
                P1ExecutableIntrinsic::DynAdd => P2IrIntrinsic::DynAdd,
                P1ExecutableIntrinsic::DynLessThan => P2IrIntrinsic::DynLessThan,
                P1ExecutableIntrinsic::DynLessThanEq => P2IrIntrinsic::DynLessThanEq,
                P1ExecutableIntrinsic::DynGreaterThan => P2IrIntrinsic::DynGreaterThan,
                P1ExecutableIntrinsic::DynGreaterThanEq => P2IrIntrinsic::DynGreaterThanEq,
                P1ExecutableIntrinsic::DynAssumeHylo => P2IrIntrinsic::DynAssumeHylo,
                P1ExecutableIntrinsic::DynSet => P2IrIntrinsic::DynSet,
                P1ExecutableIntrinsic::DynDefineProperty => P2IrIntrinsic::DynDefineProperty,
                P1ExecutableIntrinsic::DynDefineAccessor => P2IrIntrinsic::DynDefineAccessor,
                P1ExecutableIntrinsic::DynIsArray => P2IrIntrinsic::DynIsArray,
                P1ExecutableIntrinsic::DynPrivateGet => P2IrIntrinsic::DynPrivateGet,
                P1ExecutableIntrinsic::DynPrivateSet => P2IrIntrinsic::DynPrivateSet,
                P1ExecutableIntrinsic::DynPrivateDefine => P2IrIntrinsic::DynPrivateDefine,
                P1ExecutableIntrinsic::DynPrivateHas => P2IrIntrinsic::DynPrivateHas,
                P1ExecutableIntrinsic::DynPrivateDefineAccessor => {
                    P2IrIntrinsic::DynPrivateDefineAccessor
                }
                P1ExecutableIntrinsic::DynReceiverHandle => P2IrIntrinsic::DynReceiverHandle,
                P1ExecutableIntrinsic::DynHasOwnValue => P2IrIntrinsic::DynHasOwnValue,
                P1ExecutableIntrinsic::DynDeleteValue => P2IrIntrinsic::DynDeleteValue,
                P1ExecutableIntrinsic::DynGetOwnPropertyDescriptorValue => {
                    P2IrIntrinsic::DynGetOwnPropertyDescriptorValue
                }
                P1ExecutableIntrinsic::DynDelete => P2IrIntrinsic::DynDelete,
                P1ExecutableIntrinsic::DynHas => P2IrIntrinsic::DynHas,
                P1ExecutableIntrinsic::DynHasOwn => P2IrIntrinsic::DynHasOwn,
                P1ExecutableIntrinsic::DynOwnKeysCount => P2IrIntrinsic::DynOwnKeysCount,
                P1ExecutableIntrinsic::DynOwnKeysGet => P2IrIntrinsic::DynOwnKeysGet,
                P1ExecutableIntrinsic::DynIsUndefined => P2IrIntrinsic::DynIsUndefined,
                P1ExecutableIntrinsic::DynCallFn => P2IrIntrinsic::DynCallFn,
                P1ExecutableIntrinsic::DynCallHylo => P2IrIntrinsic::DynCallHylo,
                P1ExecutableIntrinsic::DynCallMethod => P2IrIntrinsic::DynCallMethod,
                P1ExecutableIntrinsic::DynInvoke => P2IrIntrinsic::DynInvoke,
                P1ExecutableIntrinsic::DynCellCreate => P2IrIntrinsic::DynCellCreate,
                P1ExecutableIntrinsic::DynCellGet => P2IrIntrinsic::DynCellGet,
                P1ExecutableIntrinsic::DynCellSet => P2IrIntrinsic::DynCellSet,
                P1ExecutableIntrinsic::DynEnvCell => P2IrIntrinsic::DynEnvCell,
                P1ExecutableIntrinsic::DynEnvGet => P2IrIntrinsic::DynEnvGet,
                P1ExecutableIntrinsic::DynEnvGetNumber => P2IrIntrinsic::DynEnvGetNumber,
                P1ExecutableIntrinsic::DynEnvSet => P2IrIntrinsic::DynEnvSet,
                P1ExecutableIntrinsic::DynStrictEq => P2IrIntrinsic::DynStrictEq,
                P1ExecutableIntrinsic::DynStrictNe => P2IrIntrinsic::DynStrictNe,
                P1ExecutableIntrinsic::DynSameValue => P2IrIntrinsic::DynSameValue,
            },
            args: args.iter().map(lower_expr_to_ir).collect(),
        },
        // Carry the SIMD marking into the P2 IR (C7 step 3b); the backend's
        // packed-vector lowering consumes it.
        P1ExecutableExpr::Record { fields, simd } => P2IrExpr::Record {
            fields: fields
                .iter()
                .map(|field| P2IrRecordField {
                    name: field.name.clone(),
                    value: lower_expr_to_ir(&field.value),
                })
                .collect(),
            simd: simd.map(lower_simd_marking),
        },
        P1ExecutableExpr::Field { target, field } => P2IrExpr::Field {
            target: Box::new(lower_expr_to_ir(target)),
            field: field.clone(),
        },
        P1ExecutableExpr::StructField {
            target,
            index,
            field,
            fields,
        } => P2IrExpr::StructField {
            target: Box::new(lower_expr_to_ir(target)),
            index: Box::new(lower_expr_to_ir(index)),
            field: field.clone(),
            fields: fields.clone(),
        },
        P1ExecutableExpr::PairKey { left, right } => P2IrExpr::PairKey {
            left: Box::new(lower_expr_to_ir(left)),
            right: Box::new(lower_expr_to_ir(right)),
        },
        P1ExecutableExpr::Array {
            elements,
            capacity,
            capacity_expr,
        } => P2IrExpr::Array {
            elements: elements.iter().map(lower_expr_to_ir).collect(),
            capacity: *capacity,
            capacity_expr: capacity_expr.as_deref().map(lower_expr_to_ir).map(Box::new),
        },
        P1ExecutableExpr::HyloArray {
            elements,
            capacity,
            capacity_expr,
        } => P2IrExpr::HyloArray {
            elements: elements.iter().map(lower_expr_to_ir).collect(),
            capacity: *capacity,
            capacity_expr: capacity_expr.as_deref().map(lower_expr_to_ir).map(Box::new),
        },
        P1ExecutableExpr::DynOwnPropertyNames { target, mode } => P2IrExpr::DynOwnPropertyNames {
            target: Box::new(lower_expr_to_ir(target)),
            mode: *mode,
        },
        P1ExecutableExpr::StructArray {
            fields,
            capacity,
            capacity_expr,
        } => P2IrExpr::StructArray {
            fields: fields.clone(),
            capacity: *capacity,
            capacity_expr: capacity_expr.as_deref().map(lower_expr_to_ir).map(Box::new),
        },
        P1ExecutableExpr::Map { capacity } => capacity.map_or(P2IrExpr::Map, |capacity| {
            P2IrExpr::MapWithCapacity { capacity }
        }),
        P1ExecutableExpr::Set { capacity } => capacity.map_or(P2IrExpr::Set, |capacity| {
            P2IrExpr::SetWithCapacity { capacity }
        }),
        P1ExecutableExpr::StringMap => P2IrExpr::StringMap,
        P1ExecutableExpr::StringTemplate { parts } => P2IrExpr::StringTemplate {
            parts: parts
                .iter()
                .map(|p| match p {
                    P1ExecutableStringTemplatePart::Literal { value } => {
                        crate::codegen_ir::StringTemplatePart::Literal(value.clone())
                    }
                    P1ExecutableStringTemplatePart::Number { expr } => {
                        crate::codegen_ir::StringTemplatePart::Number(Box::new(
                            lower_expr_to_ir(expr),
                        ))
                    }
                })
                .collect(),
        },
        P1ExecutableExpr::Index { target, index } => P2IrExpr::Index {
            target: Box::new(lower_expr_to_ir(target)),
            index: Box::new(lower_expr_to_ir(index)),
        },
        P1ExecutableExpr::StaticArrayIndex { target, index } => P2IrExpr::StaticArrayIndex {
            target: Box::new(lower_expr_to_ir(target)),
            index: Box::new(lower_expr_to_ir(index)),
        },
        P1ExecutableExpr::HyloIndex { target, index } => P2IrExpr::HyloIndex {
            target: Box::new(lower_expr_to_ir(target)),
            index: Box::new(lower_expr_to_ir(index)),
        },
        P1ExecutableExpr::HyloArrayLength { target } => P2IrExpr::HyloArrayLength {
            target: Box::new(lower_expr_to_ir(target)),
        },
        P1ExecutableExpr::HyloArraySameValue { left, right } => P2IrExpr::HyloArraySameValue {
            left: Box::new(lower_expr_to_ir(left)),
            right: Box::new(lower_expr_to_ir(right)),
        },
        P1ExecutableExpr::StructIndex {
            target,
            index,
            fields,
        } => P2IrExpr::StructIndex {
            target: Box::new(lower_expr_to_ir(target)),
            index: Box::new(lower_expr_to_ir(index)),
            fields: fields.clone(),
        },
        P1ExecutableExpr::Update {
            name,
            delta,
            result,
        } => P2IrExpr::Update {
            name: name.clone(),
            delta: *delta,
            result: match result {
                P1ExecutableUpdateResult::Previous => P2IrUpdateResult::Previous,
                P1ExecutableUpdateResult::Next => P2IrUpdateResult::Next,
            },
        },
        P1ExecutableExpr::Method {
            target,
            method,
            args,
        } => P2IrExpr::Method {
            target: Box::new(lower_expr_to_ir(target)),
            method: lower_method(*method),
            args: args.iter().map(lower_expr_to_ir).collect(),
        },
        P1ExecutableExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => P2IrExpr::Conditional {
            condition: Box::new(lower_expr_to_ir(condition)),
            when_true: Box::new(lower_expr_to_ir(when_true)),
            when_false: Box::new(lower_expr_to_ir(when_false)),
        },
        P1ExecutableExpr::LogicalAnd { left, right } => {
            lower_logical(P2IrLogicalOp::And, left, right)
        }
        P1ExecutableExpr::LogicalOr { left, right } => {
            lower_logical(P2IrLogicalOp::Or, left, right)
        }
        P1ExecutableExpr::LogicalNot { value } => P2IrExpr::Not {
            value: Box::new(lower_expr_to_ir(value)),
        },
        P1ExecutableExpr::Add { left, right } => lower_binary(P2IrBinaryOp::Add, left, right),
        P1ExecutableExpr::Sub { left, right } => lower_binary(P2IrBinaryOp::Sub, left, right),
        P1ExecutableExpr::Mul { left, right } => lower_binary(P2IrBinaryOp::Mul, left, right),
        P1ExecutableExpr::Div { left, right } => lower_binary(P2IrBinaryOp::Div, left, right),
        P1ExecutableExpr::Mod { left, right } => lower_binary(P2IrBinaryOp::Mod, left, right),
        P1ExecutableExpr::PositiveMod { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveMod, left, right)
        }
        P1ExecutableExpr::PositiveIntMod { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntMod, left, right)
        }
        P1ExecutableExpr::PositiveIntBitAnd { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntBitAnd, left, right)
        }
        P1ExecutableExpr::PositiveIntBitOr { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntBitOr, left, right)
        }
        P1ExecutableExpr::PositiveIntBitXor { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntBitXor, left, right)
        }
        P1ExecutableExpr::PositiveIntLeftShift { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntLeftShift, left, right)
        }
        P1ExecutableExpr::PositiveIntSignedRightShift { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntSignedRightShift, left, right)
        }
        P1ExecutableExpr::PositiveIntUnsignedRightShift { left, right } => {
            lower_binary(P2IrBinaryOp::PositiveIntUnsignedRightShift, left, right)
        }
        P1ExecutableExpr::BitAnd { left, right } => lower_binary(P2IrBinaryOp::BitAnd, left, right),
        P1ExecutableExpr::BitOr { left, right } => lower_binary(P2IrBinaryOp::BitOr, left, right),
        P1ExecutableExpr::BitXor { left, right } => lower_binary(P2IrBinaryOp::BitXor, left, right),
        P1ExecutableExpr::LeftShift { left, right } => {
            lower_binary(P2IrBinaryOp::LeftShift, left, right)
        }
        P1ExecutableExpr::SignedRightShift { left, right } => {
            lower_binary(P2IrBinaryOp::SignedRightShift, left, right)
        }
        P1ExecutableExpr::UnsignedRightShift { left, right } => {
            lower_binary(P2IrBinaryOp::UnsignedRightShift, left, right)
        }
        P1ExecutableExpr::Lt { left, right } => lower_binary(P2IrBinaryOp::LessThan, left, right),
        P1ExecutableExpr::Lte { left, right } => {
            lower_binary(P2IrBinaryOp::LessThanOrEqual, left, right)
        }
        P1ExecutableExpr::Gt { left, right } => {
            lower_binary(P2IrBinaryOp::GreaterThan, left, right)
        }
        P1ExecutableExpr::Gte { left, right } => {
            lower_binary(P2IrBinaryOp::GreaterThanOrEqual, left, right)
        }
        P1ExecutableExpr::Eq { left, right } => lower_binary(P2IrBinaryOp::Equal, left, right),
        P1ExecutableExpr::Ne { left, right } => lower_binary(P2IrBinaryOp::NotEqual, left, right),
        P1ExecutableExpr::FnVal {
            name,
            arity,
            hylo_abi,
            receiver,
        } => P2IrExpr::FnVal {
            name: name.clone(),
            arity: *arity,
            hylo_abi: *hylo_abi,
            receiver: *receiver,
        },
        P1ExecutableExpr::ClosureVal {
            name,
            arity,
            hylo_abi,
            receiver,
            captures,
        } => P2IrExpr::ClosureVal {
            name: name.clone(),
            arity: *arity,
            hylo_abi: *hylo_abi,
            receiver: *receiver,
            captures: captures
                .iter()
                .map(|capture| match capture {
                    P1ExecutableClosureValueCapture::Value { value } => {
                        P2IrClosureCapture::Value(lower_expr_to_ir(value))
                    }
                    P1ExecutableClosureValueCapture::Cell { cell } => {
                        P2IrClosureCapture::Cell(lower_expr_to_ir(cell))
                    }
                })
                .collect(),
        },
        P1ExecutableExpr::EnvLoad {
            environment,
            slot,
            hylo_abi,
        } => P2IrExpr::Intrinsic {
            intrinsic: if *hylo_abi {
                P2IrIntrinsic::DynEnvGet
            } else {
                P2IrIntrinsic::DynEnvGetNumber
            },
            args: vec![lower_expr_to_ir(environment), P2IrExpr::Const(*slot as f64)],
        },
    }
}

fn lower_method(method: P1ExecutableMethod) -> P2IrMethod {
    match method {
        P1ExecutableMethod::ArrayPop => P2IrMethod::ArrayPop,
        P1ExecutableMethod::ArrayPush => P2IrMethod::ArrayPush,
        P1ExecutableMethod::ArraySplice => P2IrMethod::ArraySplice,
        P1ExecutableMethod::ArrayIndexOf => P2IrMethod::ArrayIndexOf,
        P1ExecutableMethod::ArrayIncludes => P2IrMethod::ArrayIncludes,
        P1ExecutableMethod::ArraySlice => P2IrMethod::ArraySlice,
        P1ExecutableMethod::ArrayConcat => P2IrMethod::ArrayConcat,
        P1ExecutableMethod::ContainerDelete => P2IrMethod::ContainerDelete,
        P1ExecutableMethod::MapGet => P2IrMethod::MapGet,
        P1ExecutableMethod::MapHas => P2IrMethod::MapHas,
        P1ExecutableMethod::MapSet => P2IrMethod::MapSet,
        P1ExecutableMethod::MapValues => P2IrMethod::MapValues,
        P1ExecutableMethod::SetValues => P2IrMethod::SetValues,
        P1ExecutableMethod::SetAdd => P2IrMethod::SetAdd,
        P1ExecutableMethod::StringMapGet => P2IrMethod::StringMapGet,
        P1ExecutableMethod::StringMapSet => P2IrMethod::StringMapSet,
        P1ExecutableMethod::StringMapHas => P2IrMethod::StringMapHas,
        P1ExecutableMethod::StringMapDelete => P2IrMethod::StringMapDelete,
        P1ExecutableMethod::StringMapSize => P2IrMethod::StringMapSize,
    }
}

fn lower_logical(op: P2IrLogicalOp, left: &P1ExecutableExpr, right: &P1ExecutableExpr) -> P2IrExpr {
    P2IrExpr::Logical {
        op,
        left: Box::new(lower_expr_to_ir(left)),
        right: Box::new(lower_expr_to_ir(right)),
    }
}

fn lower_binary(op: P2IrBinaryOp, left: &P1ExecutableExpr, right: &P1ExecutableExpr) -> P2IrExpr {
    P2IrExpr::Binary {
        op,
        left: Box::new(lower_expr_to_ir(left)),
        right: Box::new(lower_expr_to_ir(right)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eval_executable_ir;

    #[test]
    fn parses_validates_and_lowers_p1_executable_export() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "p1-loop",
              "expected": 10,
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  { "op": "let", "name": "i", "value": { "op": "const", "value": 0 } },
                  { "op": "let", "name": "sum", "value": { "op": "const", "value": 0 } },
                  {
                    "op": "do-while",
                    "condition": {
                      "op": "lt",
                      "left": { "op": "var", "name": "i" },
                      "right": { "op": "const", "value": 5 }
                    },
                    "bodyStatements": [
                      {
                        "op": "assign",
                        "name": "sum",
                        "value": {
                          "op": "add",
                          "left": { "op": "var", "name": "sum" },
                          "right": { "op": "var", "name": "i" }
                        }
                      },
                      {
                        "op": "assign",
                        "name": "i",
                        "value": {
                          "op": "add",
                          "left": { "op": "var", "name": "i" },
                          "right": { "op": "const", "value": 1 }
                        }
                      }
                    ]
                  },
                  { "op": "return", "value": { "op": "var", "name": "sum" } }
                ]
              }
            }"#,
        )
        .expect("P1 executable JSON parses");

        validate_p1_executable(&export).expect("P1 executable export validates");
        let ir = lower_p1_executable_to_ir(&export);
        assert_eq!(
            ir.summary(),
            "codegen-ir schema=hylo.codegen.ir.v1 entry=hylo_entry locals=2 statements=6 expressions=12 expected=10"
        );
        assert!(matches!(ir.entry.body[2], P2IrStmt::DoWhile { .. }));
    }

    #[test]
    fn lowers_map_and_set_capacity_hints() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "p1-container-capacity",
              "expected": 0,
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  { "op": "let", "name": "map", "value": { "op": "map", "capacity": 4 } },
                  { "op": "let", "name": "set", "value": { "op": "set", "capacity": 2 } },
                  { "op": "return", "value": { "op": "const", "value": 0 } }
                ]
              }
            }"#,
        )
        .expect("P1 executable JSON parses");

        validate_p1_executable(&export).expect("P1 executable export validates");
        let ir = lower_p1_executable_to_ir(&export);
        assert!(matches!(
            ir.entry.body[0],
            P2IrStmt::Let {
                value: P2IrExpr::MapWithCapacity { capacity: 4 },
                ..
            }
        ));
        assert!(matches!(
            ir.entry.body[1],
            P2IrStmt::Let {
                value: P2IrExpr::SetWithCapacity { capacity: 2 },
                ..
            }
        ));
    }

    #[test]
    fn parses_simd_marking_on_record() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "simd-mark",
              "expected": 0,
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  {
                    "op": "let",
                    "name": "v",
                    "value": {
                      "op": "record",
                      "fields": [ { "name": "x", "value": { "op": "const", "value": 1 } } ],
                      "simd": { "kind": "vector", "lanes": 3, "precision": "f64" }
                    }
                  },
                  { "op": "return", "value": { "op": "const", "value": 0 } }
                ]
              }
            }"#,
        )
        .expect("parses");
        match &export.entry.statements[0].stmt {
            P1ExecutableStmt::Let {
                value: P1ExecutableExpr::Record { simd, .. },
                ..
            } => assert_eq!(
                *simd,
                Some(P1SimdMarking::Vector {
                    lanes: 3,
                    precision: P1SimdPrecision::F64
                })
            ),
            other => panic!("expected let-record, got {other:?}"),
        }
    }

    #[test]
    fn parses_lowers_and_evaluates_try_catch_throw_statement() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "p1-try-catch",
              "expected": 7,
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  {
                    "op": "try-catch",
                    "tryBody": [
                      { "op": "throw", "value": { "op": "const", "value": 7 } },
                      { "op": "return", "value": { "op": "const", "value": 1 } }
                    ],
                    "catchName": "e",
                    "catchBody": [
                      { "op": "return", "value": { "op": "var", "name": "e" } }
                    ]
                  }
                ]
              }
            }"#,
        )
        .expect("P1 executable JSON parses");

        validate_p1_executable(&export).expect("P1 executable export validates");
        let ir = lower_p1_executable_to_ir(&export);
        assert!(matches!(ir.entry.body[0], P2IrStmt::TryCatch { .. }));
        assert_eq!(eval_executable_ir(&ir).expect("try/catch IR evaluates"), 7);
    }

    #[test]
    fn preserves_function_value_abi_metadata_into_p2() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "fn-value-abi",
              "expected": 0,
              "functions": [{
                "name": "identity",
                "params": ["value"],
                "statements": [{ "op": "return", "value": { "op": "var", "name": "value" } }]
              }],
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  { "op": "let", "name": "fn", "value": {
                    "op": "fn-val", "name": "identity", "arity": 1, "hyloAbi": true, "receiver": true
                  } },
                  { "op": "return", "value": { "op": "const", "value": 0 } }
                ]
              }
            }"#,
        )
        .expect("P1 executable JSON parses");

        let ir = lower_p1_executable_to_ir(&export);
        match &ir.entry.body[0] {
            P2IrStmt::Let {
                value:
                    P2IrExpr::FnVal {
                        name,
                        arity,
                        hylo_abi,
                        receiver,
                    },
                ..
            } => {
                assert_eq!(name, "identity");
                assert_eq!(*arity, 1);
                assert!(*hylo_abi);
                assert!(*receiver);
            }
            other => panic!("expected fn-val metadata, got {other:?}"),
        }
    }

    #[test]
    fn lowers_simd_marking_into_p2_ir() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "simd-mark",
              "expected": 0,
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  {
                    "op": "let",
                    "name": "v",
                    "value": {
                      "op": "record",
                      "fields": [ { "name": "x", "value": { "op": "const", "value": 1 } } ],
                      "simd": { "kind": "vector", "lanes": 3, "precision": "f64" }
                    }
                  },
                  { "op": "return", "value": { "op": "const", "value": 0 } }
                ]
              }
            }"#,
        )
        .expect("parses");
        let ir = lower_p1_executable_to_ir(&export);
        match &ir.entry.body[0] {
            P2IrStmt::Let {
                value: P2IrExpr::Record { simd, .. },
                ..
            } => assert_eq!(
                *simd,
                Some(SimdMarking::Vector {
                    lanes: 3,
                    precision: SimdPrecision::F64
                })
            ),
            other => panic!("expected let-record, got {other:?}"),
        }
    }

    #[test]
    fn lowers_shared_mutable_closure_cell_contract() {
        let export = parse_p1_executable_json(
            r#"{
              "schemaVersion": "hylo.frontend.program.v1",
              "name": "mutable-capture-contract",
              "expected": 0,
              "functions": [{
                "name": "closure_body",
                "params": ["__hylo_environment", "__this"],
                "environment": [{
                  "name": "counter", "slot": 0, "hyloAbi": true, "mutable": true
                }],
                "statements": [{
                  "op": "return",
                  "value": { "op": "intrinsic", "intrinsic": "dyn-env-cell", "args": [
                    { "op": "var", "name": "__hylo_environment" }, { "op": "const", "value": 0 }
                  ] }
                }]
              }],
              "entry": {
                "name": "hylo_entry",
                "statements": [
                  { "op": "let", "name": "initial", "value": {
                    "op": "intrinsic", "intrinsic": "dyn-box-number",
                    "args": [{ "op": "const", "value": 1 }]
                  } },
                  { "op": "let", "name": "cell", "value": {
                    "op": "intrinsic", "intrinsic": "dyn-cell-create",
                    "args": [{ "op": "var", "name": "initial" }]
                  } },
                  { "op": "let", "name": "closure", "value": {
                    "op": "closure-val", "name": "closure_body", "arity": 0,
                    "hyloAbi": true, "receiver": true,
                    "captures": [{ "mode": "cell", "cell": { "op": "var", "name": "cell" } }]
                  } },
                  { "op": "return", "value": { "op": "const", "value": 0 } }
                ]
              }
            }"#,
        )
        .expect("mutable capture P1 JSON parses");

        assert!(export.functions[0].environment[0].mutable);
        let ir = lower_p1_executable_to_ir(&export);
        assert!(matches!(
            &ir.entry.body[2],
            P2IrStmt::Let {
                value: P2IrExpr::ClosureVal { captures, .. },
                ..
            } if matches!(captures.as_slice(), [P2IrClosureCapture::Cell(P2IrExpr::Local(name))] if name == "cell")
        ));
    }
}
