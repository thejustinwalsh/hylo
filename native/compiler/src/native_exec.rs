use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;

use crate::codegen_ir::{
    CODEGEN_IR_VERSION, P2ExecutableIr, P2IrBinaryOp, P2IrExpr, P2IrFunction, P2IrIntrinsic,
    P2IrLogicalOp, P2IrStmt, P2IrValidationError, eval_executable_ir, validate_executable_ir,
};

pub const NATIVE_EXEC_SCHEMA_VERSION: &str = "hylo.native-exec.v0";

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecFixture {
    pub schema_version: String,
    pub name: String,
    pub expected: i64,
    pub expression: Option<NativeExpr>,
    pub program: Option<NativeProgram>,
}

impl NativeExecFixture {
    pub fn summary(&self, result: i64) -> String {
        format!(
            "native-exec schema={} fixture={} result={} expected={}",
            self.schema_version, self.name, result, self.expected,
        )
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum NativeExpr {
    Const {
        value: f64,
    },
    Add {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Sub {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Mul {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Div {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Mod {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Gt {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Gte {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Lt {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Lte {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Eq {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Ne {
        left: Box<NativeExpr>,
        right: Box<NativeExpr>,
    },
    Var {
        name: String,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct NativeProgram {
    pub statements: Vec<NativeStmt>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum NativeStmt {
    Let {
        name: String,
        value: NativeExpr,
    },
    Assign {
        name: String,
        value: NativeExpr,
    },
    Block {
        statements: Vec<NativeStmt>,
    },
    If {
        condition: NativeExpr,
        then_statements: Vec<NativeStmt>,
        else_statements: Vec<NativeStmt>,
    },
    While {
        condition: NativeExpr,
        body_statements: Vec<NativeStmt>,
    },
    DoWhile {
        body_statements: Vec<NativeStmt>,
        condition: NativeExpr,
    },
    Break,
    Continue,
    Return {
        value: NativeExpr,
    },
}

#[derive(Debug)]
pub struct NativeExecJsonError {
    source: serde_json::Error,
}

impl fmt::Display for NativeExecJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse native exec JSON: {}", self.source)
    }
}

impl std::error::Error for NativeExecJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NativeExecValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    EmptyName,
    MissingEntry,
    MultipleEntries,
    Ir(P2IrValidationError),
    ExpectedMismatch {
        expected: i64,
        evaluated: i64,
    },
}

impl fmt::Display for NativeExecValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported native exec schema `{found}`, expected `{expected}`"
                )
            }
            Self::EmptyName => write!(f, "native exec fixture name is empty"),
            Self::MissingEntry => {
                write!(f, "native exec fixture must define expression or program")
            }
            Self::MultipleEntries => write!(
                f,
                "native exec fixture must define exactly one of expression or program"
            ),
            Self::Ir(error) => write!(f, "{error}"),
            Self::ExpectedMismatch {
                expected,
                evaluated,
            } => write!(
                f,
                "native exec fixture expected {expected}, but expression evaluates to {evaluated}",
            ),
        }
    }
}

#[derive(Debug)]
pub enum NativeExecRunError {
    Ir { message: String },
    Io { path: PathBuf, message: String },
    CompilerUnavailable,
    CompileFailed { stderr: String },
    RunFailed { stderr: String },
    InvalidOutput { output: String },
    ResultMismatch { expected: i64, result: i64 },
}

impl fmt::Display for NativeExecRunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Ir { message } => write!(f, "native exec IR lowering failed: {message}"),
            Self::Io { path, message } => {
                write!(f, "failed to write `{}`: {message}", path.display())
            }
            Self::CompilerUnavailable => write!(f, "native exec requires `cc` on PATH"),
            Self::CompileFailed { stderr } => write!(f, "native exec compile failed: {stderr}"),
            Self::RunFailed { stderr } => write!(f, "native exec run failed: {stderr}"),
            Self::InvalidOutput { output } => {
                write!(f, "native exec emitted invalid output `{output}`")
            }
            Self::ResultMismatch { expected, result } => {
                write!(
                    f,
                    "native exec result {result} did not match expected {expected}"
                )
            }
        }
    }
}

pub struct NativeExecResult {
    pub result: i64,
    pub c_path: PathBuf,
    pub binary_path: PathBuf,
}

pub fn parse_native_exec_json(input: &str) -> Result<NativeExecFixture, NativeExecJsonError> {
    serde_json::from_str(input).map_err(|source| NativeExecJsonError { source })
}

pub fn validate_native_exec(
    fixture: &NativeExecFixture,
) -> Result<(), Vec<NativeExecValidationError>> {
    let mut errors = Vec::new();
    if fixture.schema_version != NATIVE_EXEC_SCHEMA_VERSION {
        errors.push(NativeExecValidationError::UnsupportedSchema {
            found: fixture.schema_version.clone(),
            expected: NATIVE_EXEC_SCHEMA_VERSION,
        });
    }
    if fixture.name.trim().is_empty() {
        errors.push(NativeExecValidationError::EmptyName);
    }
    match (&fixture.expression, &fixture.program) {
        (None, None) => errors.push(NativeExecValidationError::MissingEntry),
        (Some(_), Some(_)) => errors.push(NativeExecValidationError::MultipleEntries),
        (Some(_), None) | (None, Some(_)) => {}
    }
    if errors.is_empty() {
        match lower_native_exec_to_ir(fixture) {
            Ok(ir) => {
                if let Err(ir_errors) = validate_executable_ir(&ir) {
                    errors.extend(ir_errors.into_iter().map(NativeExecValidationError::Ir));
                } else {
                    match eval_executable_ir(&ir) {
                        Ok(evaluated) if fixture.expected != evaluated => {
                            errors.push(NativeExecValidationError::ExpectedMismatch {
                                expected: fixture.expected,
                                evaluated,
                            });
                        }
                        Ok(_) => {}
                        Err(error) => errors.push(NativeExecValidationError::Ir(error)),
                    }
                }
            }
            Err(error) => errors.push(error),
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

pub fn lower_native_exec_to_ir(
    fixture: &NativeExecFixture,
) -> Result<P2ExecutableIr, NativeExecValidationError> {
    let body = match (&fixture.expression, &fixture.program) {
        (Some(expr), None) => vec![P2IrStmt::Return {
            value: lower_expr_to_ir(expr),
        }],
        (None, Some(program)) => program.statements.iter().map(lower_stmt_to_ir).collect(),
        (None, None) => return Err(NativeExecValidationError::MissingEntry),
        (Some(_), Some(_)) => return Err(NativeExecValidationError::MultipleEntries),
    };
    Ok(P2ExecutableIr {
        schema_version: CODEGEN_IR_VERSION,
        name: fixture.name.clone(),
        expected: fixture.expected,
        functions: vec![],
        entry: P2IrFunction {
            span: None,
            name: "hylo_entry".to_string(),
            params: vec![],
            body,
        },
    })
}

pub fn emit_c_scaffold_from_ir(ir: &P2ExecutableIr) -> String {
    let helper_functions = ir
        .functions
        .iter()
        .map(emit_ir_function)
        .collect::<Vec<_>>()
        .join("\n");
    // The C scaffold remains diagnostic-only for arena containers, but its
    // dynamic intrinsic declarations must match the linked Zig runtime.
    let helper_functions = format!(
        "extern int64_t hylo_dyn_own_keys_count(uint64_t obj_handle);\nextern double hylo_dyn_own_keys_get(uint64_t obj_handle, int64_t slot);\nextern int64_t hylo_dyn_own_property_names_count(uint64_t obj_handle);\nextern double hylo_dyn_own_property_names_get(uint64_t obj_handle, int64_t slot);\nextern int64_t hylo_dyn_own_property_symbols_count(uint64_t obj_handle);\nextern double hylo_dyn_own_property_symbols_get(uint64_t obj_handle, int64_t slot);\nextern int64_t hylo_dyn_enumerable_property_names_count(uint64_t obj_handle);\nextern double hylo_dyn_enumerable_property_names_get(uint64_t obj_handle, int64_t slot);\nextern int64_t hylo_dyn_has_own(uint64_t obj_handle, double key);\nextern double hylo_typeof(double value);\nextern double hylo_same_value(double left, double right);\n\n{helper_functions}"
    );
    format!(
        "#include <math.h>\n#include <stdio.h>\n#include <stdint.h>\n\nstatic double hylo_js_math_pow(double base, double exponent) {{\n  if (fabs(base) == 1.0 && isinf(exponent)) return NAN;\n  return pow(base, exponent);\n}}\n\nstatic uint32_t hylo_xoshiro256pp_lane(uint32_t lane, uint32_t s0_lo, uint32_t s0_hi, uint32_t s1_lo, uint32_t s1_hi, uint32_t s2_lo, uint32_t s2_hi, uint32_t s3_lo, uint32_t s3_hi) {{\n  uint64_t s0 = ((uint64_t)s0_hi << 32) | s0_lo;\n  uint64_t s1 = ((uint64_t)s1_hi << 32) | s1_lo;\n  uint64_t s2 = ((uint64_t)s2_hi << 32) | s2_lo;\n  uint64_t s3 = ((uint64_t)s3_hi << 32) | s3_lo;\n  uint64_t result = (((s0 + s3) << 23) | ((s0 + s3) >> 41)) + s0;\n  uint64_t t = s1 << 17;\n  s2 ^= s0;\n  s3 ^= s1;\n  s1 ^= s2;\n  s0 ^= s3;\n  s2 ^= t;\n  s3 = (s3 << 45) | (s3 >> 19);\n  switch (lane) {{\n    case 0: return (uint32_t)result;\n    case 1: return (uint32_t)(result >> 32);\n    case 2: return (uint32_t)s0;\n    case 3: return (uint32_t)(s0 >> 32);\n    case 4: return (uint32_t)s1;\n    case 5: return (uint32_t)(s1 >> 32);\n    case 6: return (uint32_t)s2;\n    case 7: return (uint32_t)(s2 >> 32);\n    case 8: return (uint32_t)s3;\n    case 9: return (uint32_t)(s3 >> 32);\n    default: return 0;\n  }}\n}}\n\n{helper_functions}{entry}\nint main(void) {{\n  printf(\"%lld\\n\", (long long)hylo_entry());\n  return 0;\n}}\n",
        entry = emit_ir_function(&ir.entry),
    )
}

pub fn compile_and_run_native_exec(
    fixture: &NativeExecFixture,
    out_dir: &Path,
) -> Result<NativeExecResult, NativeExecRunError> {
    // Diagnostic-only C scaffold execution path for early backend validation.
    // Native product execution is validated through inkwell/CLI native paths.
    fs::create_dir_all(out_dir).map_err(|error| NativeExecRunError::Io {
        path: out_dir.to_path_buf(),
        message: error.to_string(),
    })?;
    let ir = lower_native_exec_to_ir(fixture).map_err(|error| NativeExecRunError::Ir {
        message: error.to_string(),
    })?;
    let c_path = out_dir.join(format!("{}.c", fixture.name));
    let binary_path = out_dir.join(fixture.name.as_str());
    fs::write(&c_path, emit_c_scaffold_from_ir(&ir)).map_err(|error| NativeExecRunError::Io {
        path: c_path.clone(),
        message: error.to_string(),
    })?;

    let compile = Command::new("cc")
        .arg("-std=c11")
        .arg("-O2")
        .arg(&c_path)
        .arg("-o")
        .arg(&binary_path)
        .output()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                NativeExecRunError::CompilerUnavailable
            } else {
                NativeExecRunError::Io {
                    path: binary_path.clone(),
                    message: error.to_string(),
                }
            }
        })?;
    if !compile.status.success() {
        return Err(NativeExecRunError::CompileFailed {
            stderr: String::from_utf8_lossy(&compile.stderr).trim().to_string(),
        });
    }

    let run = Command::new(&binary_path)
        .output()
        .map_err(|error| NativeExecRunError::Io {
            path: binary_path.clone(),
            message: error.to_string(),
        })?;
    if !run.status.success() {
        return Err(NativeExecRunError::RunFailed {
            stderr: String::from_utf8_lossy(&run.stderr).trim().to_string(),
        });
    }
    let stdout = String::from_utf8_lossy(&run.stdout).trim().to_string();
    let result = stdout
        .parse::<i64>()
        .map_err(|_| NativeExecRunError::InvalidOutput { output: stdout })?;
    if result != fixture.expected {
        return Err(NativeExecRunError::ResultMismatch {
            expected: fixture.expected,
            result,
        });
    }
    Ok(NativeExecResult {
        result,
        c_path,
        binary_path,
    })
}

fn lower_stmt_to_ir(statement: &NativeStmt) -> P2IrStmt {
    match statement {
        NativeStmt::Let { name, value } => P2IrStmt::Let {
            name: name.clone(),
            value: lower_expr_to_ir(value),
        },
        NativeStmt::Assign { name, value } => P2IrStmt::Assign {
            name: name.clone(),
            value: lower_expr_to_ir(value),
        },
        NativeStmt::Block { statements } => P2IrStmt::Block {
            body: statements.iter().map(lower_stmt_to_ir).collect(),
        },
        NativeStmt::If {
            condition,
            then_statements,
            else_statements,
        } => P2IrStmt::If {
            condition: lower_expr_to_ir(condition),
            then_body: then_statements.iter().map(lower_stmt_to_ir).collect(),
            else_body: else_statements.iter().map(lower_stmt_to_ir).collect(),
        },
        NativeStmt::While {
            condition,
            body_statements,
        } => P2IrStmt::While {
            condition: lower_expr_to_ir(condition),
            body: body_statements.iter().map(lower_stmt_to_ir).collect(),
            frame_scoped: false,
        },
        NativeStmt::DoWhile {
            body_statements,
            condition,
        } => P2IrStmt::DoWhile {
            body: body_statements.iter().map(lower_stmt_to_ir).collect(),
            condition: lower_expr_to_ir(condition),
        },
        NativeStmt::Break => P2IrStmt::Break,
        NativeStmt::Continue => P2IrStmt::Continue,
        NativeStmt::Return { value } => P2IrStmt::Return {
            value: lower_expr_to_ir(value),
        },
    }
}

fn lower_expr_to_ir(expr: &NativeExpr) -> P2IrExpr {
    match expr {
        NativeExpr::Const { value } => P2IrExpr::Const(*value),
        NativeExpr::Var { name } => P2IrExpr::Local(name.clone()),
        NativeExpr::Add { left, right } => lower_binary_expr(P2IrBinaryOp::Add, left, right),
        NativeExpr::Sub { left, right } => lower_binary_expr(P2IrBinaryOp::Sub, left, right),
        NativeExpr::Mul { left, right } => lower_binary_expr(P2IrBinaryOp::Mul, left, right),
        NativeExpr::Div { left, right } => lower_binary_expr(P2IrBinaryOp::Div, left, right),
        NativeExpr::Mod { left, right } => lower_binary_expr(P2IrBinaryOp::Mod, left, right),
        NativeExpr::Gt { left, right } => lower_binary_expr(P2IrBinaryOp::GreaterThan, left, right),
        NativeExpr::Gte { left, right } => {
            lower_binary_expr(P2IrBinaryOp::GreaterThanOrEqual, left, right)
        }
        NativeExpr::Lt { left, right } => lower_binary_expr(P2IrBinaryOp::LessThan, left, right),
        NativeExpr::Lte { left, right } => {
            lower_binary_expr(P2IrBinaryOp::LessThanOrEqual, left, right)
        }
        NativeExpr::Eq { left, right } => lower_binary_expr(P2IrBinaryOp::Equal, left, right),
        NativeExpr::Ne { left, right } => lower_binary_expr(P2IrBinaryOp::NotEqual, left, right),
    }
}

fn lower_binary_expr(op: P2IrBinaryOp, left: &NativeExpr, right: &NativeExpr) -> P2IrExpr {
    P2IrExpr::Binary {
        op,
        left: Box::new(lower_expr_to_ir(left)),
        right: Box::new(lower_expr_to_ir(right)),
    }
}

fn emit_ir_body(statements: &[P2IrStmt]) -> String {
    let mut body = String::new();
    for statement in statements {
        emit_ir_statement(statement, 1, &mut body);
    }
    body
}

fn emit_ir_function(function: &P2IrFunction) -> String {
    let params = function
        .params
        .iter()
        .map(|param| format!("double {param}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "static double {}({params}) {{\n{}}}\n\n",
        function.name,
        emit_ir_body(&function.body),
    )
}

fn emit_ir_statement(statement: &P2IrStmt, indent_level: usize, body: &mut String) {
    let indent = "  ".repeat(indent_level);
    match statement {
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { name, value } => {
            body.push_str(&format!(
                "{indent}double {name} = {};\n",
                emit_ir_expr(value)
            ));
        }
        P2IrStmt::Assign { name, value } => {
            body.push_str(&format!("{indent}{name} = {};\n", emit_ir_expr(value)));
        }
        P2IrStmt::Call { callee, args } => {
            let args = args.iter().map(emit_ir_expr).collect::<Vec<_>>().join(", ");
            body.push_str(&format!("{indent}{callee}({args});\n"));
        }
        P2IrStmt::AssignField { .. } | P2IrStmt::AssignStructField { .. } => {
            body.push_str(&format!(
                "{indent}/* record field assignment requires native record layout lowering */\n"
            ));
        }
        P2IrStmt::AssignIndex { .. }
        | P2IrStmt::StaticAssignIndex { .. }
        | P2IrStmt::StaticAssignIndexNoLength { .. } => {
            body.push_str(&format!(
                "{indent}/* array element assignment requires native array layout lowering */\n"
            ));
        }
        P2IrStmt::Method { .. }
        | P2IrStmt::StaticArrayPush { .. }
        | P2IrStmt::StructArrayPush { .. }
        | P2IrStmt::StructArrayPushFields { .. } => {
            body.push_str(&format!(
                "{indent}/* container method requires native container lowering */\n"
            ));
        }
        P2IrStmt::Block { body: block_body } => {
            body.push_str(&format!("{indent}{{\n"));
            for statement in block_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!("{indent}}}\n"));
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            body.push_str(&format!("{indent}if ({}) {{\n", emit_ir_expr(condition)));
            for statement in then_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!("{indent}}} else {{\n"));
            for statement in else_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!("{indent}}}\n"));
        }
        P2IrStmt::While {
            condition,
            body: loop_body,
            ..
        } => {
            body.push_str(&format!("{indent}while ({}) {{\n", emit_ir_expr(condition)));
            for statement in loop_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!("{indent}}}\n"));
        }
        P2IrStmt::ParallelFor {
            condition,
            body: loop_body,
            ..
        } => {
            body.push_str(&format!("{indent}/* parallel-for lowered serially */\n"));
            body.push_str(&format!("{indent}while ({}) {{\n", emit_ir_expr(condition)));
            for statement in loop_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!("{indent}}}\n"));
        }
        P2IrStmt::DoWhile {
            body: loop_body,
            condition,
        } => {
            body.push_str(&format!("{indent}do {{\n"));
            for statement in loop_body {
                emit_ir_statement(statement, indent_level + 1, body);
            }
            body.push_str(&format!(
                "{indent}}} while ({});\n",
                emit_ir_expr(condition)
            ));
        }
        P2IrStmt::Break => {
            body.push_str(&format!("{indent}break;\n"));
        }
        P2IrStmt::Continue => {
            body.push_str(&format!("{indent}continue;\n"));
        }
        P2IrStmt::Return { value } => {
            body.push_str(&format!("{indent}return {};\n", emit_ir_expr(value)));
        }
        P2IrStmt::Throw { .. } | P2IrStmt::TryCatch { .. } => {
            body.push_str(&format!(
                "{indent}/* exception-control IR requires native D8 lowering */\n"
            ));
        }
    }
}

fn emit_ir_expr(expr: &P2IrExpr) -> String {
    match expr {
        P2IrExpr::Const(value) => value.to_string(),
        P2IrExpr::Undefined => "/* undefined requires native value lowering */ 0".to_string(),
        P2IrExpr::Tag(value) => format!("/* tag literal {value} requires native tag lowering */ 0"),
        P2IrExpr::PairKey { .. } => {
            "/* pair-key expression requires native map-key lowering */ 0".to_string()
        }
        P2IrExpr::Array { .. }
        | P2IrExpr::HyloArray { .. }
        | P2IrExpr::StructArray { .. }
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::StringTemplate { .. }
        | P2IrExpr::Index { .. }
        | P2IrExpr::StaticArrayIndex { .. }
        | P2IrExpr::HyloIndex { .. }
        | P2IrExpr::HyloArrayLength { .. }
        | P2IrExpr::DynOwnPropertyNames { .. }
        | P2IrExpr::HyloArraySameValue { .. }
        | P2IrExpr::StructIndex { .. }
        | P2IrExpr::StructField { .. }
        | P2IrExpr::Method { .. } => {
            "/* container expression requires native container lowering */ 0".to_string()
        }
        P2IrExpr::Update { .. } => {
            "/* update expression requires native expression-side-effect lowering */ 0".to_string()
        }
        P2IrExpr::Local(name) => name.clone(),
        P2IrExpr::Call { callee, args } => {
            let args = args.iter().map(emit_ir_expr).collect::<Vec<_>>().join(", ");
            format!("{callee}({args})")
        }
        P2IrExpr::Intrinsic { intrinsic, args } => emit_intrinsic_expr(*intrinsic, args),
        P2IrExpr::Record { .. } => {
            "/* record expression requires native record layout lowering */ 0".to_string()
        }
        P2IrExpr::Field { .. } => {
            "/* field expression requires native record layout lowering */ 0".to_string()
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => format!(
            "({} ? {} : {})",
            emit_ir_expr(condition),
            emit_ir_expr(when_true),
            emit_ir_expr(when_false),
        ),
        P2IrExpr::Logical { op, left, right } => {
            let token = match op {
                P2IrLogicalOp::And => "&&",
                P2IrLogicalOp::Or => "||",
            };
            format!("({} {token} {})", emit_ir_expr(left), emit_ir_expr(right))
        }
        P2IrExpr::Not { value } => format!("(!{})", emit_ir_expr(value)),
        P2IrExpr::FnVal { .. } => "/* fn-val requires native LLVM lowering */ 0.0".to_string(),
        P2IrExpr::ClosureVal { .. } => {
            "/* closure-val requires native LLVM lowering */ 0.0".to_string()
        }
        P2IrExpr::Binary { op, left, right } => {
            let token = match op {
                P2IrBinaryOp::Add => "+",
                P2IrBinaryOp::Sub => "-",
                P2IrBinaryOp::Mul => "*",
                P2IrBinaryOp::Div => "/",
                P2IrBinaryOp::Mod | P2IrBinaryOp::PositiveMod | P2IrBinaryOp::PositiveIntMod => "%",
                P2IrBinaryOp::BitAnd | P2IrBinaryOp::PositiveIntBitAnd => {
                    return format!(
                        "((double)((int32_t)({}) & (int32_t)({})))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::BitOr | P2IrBinaryOp::PositiveIntBitOr => {
                    return format!(
                        "((double)((int32_t)({}) | (int32_t)({})))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::BitXor | P2IrBinaryOp::PositiveIntBitXor => {
                    return format!(
                        "((double)((int32_t)({}) ^ (int32_t)({})))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::LeftShift | P2IrBinaryOp::PositiveIntLeftShift => {
                    return format!(
                        "((double)((int32_t)(((uint32_t)(int32_t)({})) << ((uint32_t)({}) & 31u))))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::SignedRightShift | P2IrBinaryOp::PositiveIntSignedRightShift => {
                    return format!(
                        "((double)(((int32_t)({})) >> ((uint32_t)({}) & 31u)))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::UnsignedRightShift | P2IrBinaryOp::PositiveIntUnsignedRightShift => {
                    return format!(
                        "((double)(((uint32_t)(int32_t)({})) >> ((uint32_t)({}) & 31u)))",
                        emit_ir_expr(left),
                        emit_ir_expr(right),
                    );
                }
                P2IrBinaryOp::GreaterThan => ">",
                P2IrBinaryOp::LessThan => "<",
                P2IrBinaryOp::GreaterThanOrEqual => ">=",
                P2IrBinaryOp::LessThanOrEqual => "<=",
                P2IrBinaryOp::Equal => "==",
                P2IrBinaryOp::NotEqual => "!=",
            };
            format!("({} {token} {})", emit_ir_expr(left), emit_ir_expr(right))
        }
    }
}

fn emit_intrinsic_expr(intrinsic: P2IrIntrinsic, args: &[P2IrExpr]) -> String {
    match intrinsic {
        P2IrIntrinsic::MathAbs => format!("fabs({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathAtan2 => format!(
            "atan2({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathCeil => format!("ceil({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathCos => format!("cos({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathFloor => format!("floor({})", emit_ir_expr(&args[0])),
        // Round to nearest f32 with a single rounding, matching JS Math.fround.
        P2IrIntrinsic::MathFround => format!("((double)(float)({}))", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathHypot => format!(
            "hypot({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathImul => format!(
            "((double)((int32_t)({}) * (int32_t)({})))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathMax => format!(
            "fmax({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathMin => format!(
            "fmin({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathPow => format!(
            "hylo_js_math_pow({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::MathRound => format!("floor(({}) + 0.5)", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathSign => {
            // JS Math.sign: -1/0/1 for negative/zero/positive, NaN for NaN.
            // Expressed as (x > 0) - (x < 0) but NaN must propagate:
            //   (x > 0.0) and (x < 0.0) both false for NaN → result 0.0, wrong.
            // Use isnan check: isnan(x) ? x : (double)((x > 0.0) - (x < 0.0))
            format!(
                "(isnan({x}) ? ({x}) : (double)(({x} > 0.0) - ({x} < 0.0)))",
                x = emit_ir_expr(&args[0]),
            )
        }
        P2IrIntrinsic::MathSin => format!("sin({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathSqrt => format!("sqrt({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathTan => format!("tan({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::MathTrunc => format!("trunc({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::NumberIsNan => format!("((double)isnan({}))", emit_ir_expr(&args[0])),
        P2IrIntrinsic::NumberIsFinite | P2IrIntrinsic::GlobalIsFinite => {
            format!("((double)isfinite({}))", emit_ir_expr(&args[0]))
        }
        P2IrIntrinsic::GlobalIsNan => {
            format!("((double)isnan({}))", emit_ir_expr(&args[0]))
        }
        P2IrIntrinsic::RngXoshiro256PlusPlus => format!(
            "((double)hylo_xoshiro256pp_lane((uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({}), (uint32_t)({})))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
            emit_ir_expr(&args[3]),
            emit_ir_expr(&args[4]),
            emit_ir_expr(&args[5]),
            emit_ir_expr(&args[6]),
            emit_ir_expr(&args[7]),
            emit_ir_expr(&args[8]),
        ),
        P2IrIntrinsic::DynObjCreate => "((double)hylo_dyn_obj_create())".to_string(),
        P2IrIntrinsic::DynObjCreateWithProto => format!(
            "((double)hylo_dyn_obj_create_with_proto((uint64_t)({})))",
            emit_ir_expr(&args[0]),
        ),
        P2IrIntrinsic::DynGet => format!(
            "hylo_dyn_get((uint64_t)({}), {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynSlot => format!(
            "((double)hylo_dyn_slot((uint64_t)({}), {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        // Both slot accessors fall back to the generic operation, which can run
        // a getter or a setter, so they carry a completion for the same reason
        // DynGet and DynSet do and belong to the same lowering.
        P2IrIntrinsic::DynSlotGet | P2IrIntrinsic::DynSlotSet => {
            "/* dyn slot access requires completion-aware native LLVM lowering */ 0.0".to_string()
        }
        P2IrIntrinsic::DynGetValue => format!(
            "hylo_dyn_get_value({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynGetOwnPropertyDescriptor => format!(
            "hylo_dyn_get_own_property_descriptor((uint64_t)({}), {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynToNumber => format!("hylo_to_number({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::DynToBoolean => format!("hylo_to_boolean({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::DynTypeof => format!("hylo_typeof({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::DynAdd => {
            "/* dyn-add requires completion-aware native LLVM lowering */ 0.0".to_string()
        }
        P2IrIntrinsic::DynLessThan
        | P2IrIntrinsic::DynLessThanEq
        | P2IrIntrinsic::DynGreaterThan
        | P2IrIntrinsic::DynGreaterThanEq => {
            "/* dynamic relational comparison requires completion-aware native LLVM lowering */ 0.0"
                .to_string()
        }
        P2IrIntrinsic::DynAssumeHylo => emit_ir_expr(&args[0]),
        P2IrIntrinsic::DynSet => format!(
            "((double)(hylo_dyn_set((uint64_t)({}), {}, {}), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
        ),
        P2IrIntrinsic::DynDefineProperty => format!(
            "((double)(hylo_dyn_define_property((uint64_t)({}), {}, {}, (int64_t)({}), (int64_t)({}), (int64_t)({})), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
            emit_ir_expr(&args[3]),
            emit_ir_expr(&args[4]),
            emit_ir_expr(&args[5]),
        ),
        P2IrIntrinsic::DynDefineAccessor => format!(
            "((double)(hylo_dyn_define_accessor((uint64_t)({}), {}, {}, {}, (int64_t)({}), (int64_t)({})), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
            emit_ir_expr(&args[3]),
            emit_ir_expr(&args[4]),
            emit_ir_expr(&args[5]),
        ),
        P2IrIntrinsic::DynIsArray => format!(
            "(hylo_is_array({}))",
            emit_ir_expr(&args[0]),
        ),
        P2IrIntrinsic::DynPrivateGet => format!(
            "(hylo_dyn_private_get((uint64_t)({}), {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynPrivateSet => format!(
            "((double)(hylo_dyn_private_set((uint64_t)({}), {}, {}), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
        ),
        P2IrIntrinsic::DynPrivateDefine => format!(
            "((double)(hylo_dyn_private_define((uint64_t)({}), {}, {}), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
        ),
        P2IrIntrinsic::DynPrivateDefineAccessor => format!(
            "((double)(hylo_dyn_private_define_accessor((uint64_t)({}), {}, {}, {}), 0.0))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
            emit_ir_expr(&args[2]),
            emit_ir_expr(&args[3]),
        ),
        P2IrIntrinsic::DynInvoke => {
            "/* dyn-invoke requires the dynamic call path */ 0.0".to_string()
        }
        P2IrIntrinsic::DynReceiverHandle => format!(
            "(hylo_dyn_receiver_handle({}))",
            emit_ir_expr(&args[0]),
        ),
        P2IrIntrinsic::DynHasOwnValue => format!(
            "((double)hylo_dyn_has_own_value({}, {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynDeleteValue => format!(
            "((double)hylo_dyn_delete_value({}, {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynGetOwnPropertyDescriptorValue => format!(
            "hylo_dyn_get_own_property_descriptor_value({}, {})",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynPrivateHas => format!(
            "((double)(hylo_dyn_private_has((uint64_t)({}), {})))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynDelete => format!(
            "((double)hylo_dyn_delete((uint64_t)({}), {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynHasOwn => format!(
            "((double)hylo_dyn_has_own((uint64_t)({}), {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynHas => format!(
            "((double)hylo_dyn_has((uint64_t)({}), {}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynOwnKeysCount => format!(
            "((double)hylo_dyn_own_keys_count((uint64_t)({})))",
            emit_ir_expr(&args[0]),
        ),
        P2IrIntrinsic::DynOwnKeysGet => format!(
            "hylo_dyn_own_keys_get((uint64_t)({}), (int64_t)({}))",
            emit_ir_expr(&args[0]),
            emit_ir_expr(&args[1]),
        ),
        P2IrIntrinsic::DynBoxTag => {
            // NaN-box a string intern-id f64 into a HyloValue string key.
            // BOX_MASK = 0xFFF9000000000000ULL = NAN_TAG | (TAG_STRING << 48)
            // Use a memcpy-based union idiom for portable C bitcast.
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((union {{ double d; uint64_t u; }}){{.u = ((uint64_t)(int64_t)({inner})) | 0xFFF9000000000000ULL}}).d",
            )
        }
        P2IrIntrinsic::DynBoxNumber => format!("hylo_box_number({})", emit_ir_expr(&args[0])),
        P2IrIntrinsic::DynToPropertyKeyNumber => {
            format!("hylo_to_property_key_number({})", emit_ir_expr(&args[0]))
        }
        P2IrIntrinsic::DynToPropertyKey => {
            format!("hylo_to_property_key({})", emit_ir_expr(&args[0]))
        }
        P2IrIntrinsic::DynBoxObject => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((union {{ double d; uint64_t u; }}){{.u = (((uint64_t)(int64_t)({inner})) & 0x0000FFFFFFFFFFFFULL) | 0xFFF8000000000000ULL}}).d",
            )
        }
        P2IrIntrinsic::DynUnboxObject => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((double)(int64_t)((union {{ double d; uint64_t u; }}){{.d = ({inner})}}.u & 0x0000FFFFFFFFFFFFULL))",
            )
        }
        P2IrIntrinsic::DynBoxArray => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((union {{ double d; uint64_t u; }}){{.u = (((uint64_t)(int64_t)({inner})) & 0x0000FFFFFFFFFFFFULL) | 0xFFFA000000000000ULL}}).d",
            )
        }
        P2IrIntrinsic::DynUnboxArray => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((double)(int64_t)((union {{ double d; uint64_t u; }}){{.d = ({inner})}}.u & 0x0000FFFFFFFFFFFFULL))",
            )
        }
        P2IrIntrinsic::DynBoxBool => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((union {{ double d; uint64_t u; }}){{.u = ((({inner}) != 0.0) ? 1ULL : 0ULL) | 0xFFFC000000000000ULL}}).d",
            )
        }
        P2IrIntrinsic::DynBoxNull => {
            "((union { double d; uint64_t u; }){.u = 0xFFFD000000000000ULL}).d".to_string()
        }
        P2IrIntrinsic::DynBoxUndefined => {
            "((union { double d; uint64_t u; }){.u = 0xFFFE000000000000ULL}).d".to_string()
        }
        P2IrIntrinsic::DynBoxSymbolIterator => {
            "((union { double d; uint64_t u; }){.u = 0xFFFF000000000001ULL}).d".to_string()
        }
        P2IrIntrinsic::DynBoxSymbolToPrimitive => {
            "((union { double d; uint64_t u; }){.u = 0xFFFF000000000002ULL}).d".to_string()
        }
        P2IrIntrinsic::DynBoxStaticSymbol => {
            let inner = emit_ir_expr(&args[0]);
            format!(
                "((union {{ double d; uint64_t u; }}){{.u = 0xFFFF000000001000ULL + ((uint64_t)(int64_t)({inner}))}}).d",
            )
        }
        P2IrIntrinsic::DynStrictEq => {
            format!(
                "hylo_strict_eq({}, {})",
                emit_ir_expr(&args[0]),
                emit_ir_expr(&args[1]),
            )
        }
        P2IrIntrinsic::DynIsUndefined => {
            format!("hylo_is_undefined({})", emit_ir_expr(&args[0]))
        }
        P2IrIntrinsic::DynStrictNe => {
            format!(
                "hylo_strict_ne({}, {})",
                emit_ir_expr(&args[0]),
                emit_ir_expr(&args[1]),
            )
        }
        P2IrIntrinsic::DynSameValue => {
            format!(
                "hylo_same_value({}, {})",
                emit_ir_expr(&args[0]),
                emit_ir_expr(&args[1]),
            )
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
            // native_exec C backend: indirect call through fn-value. Not used for
            // native-exec eval (eval returns NotSupported); here for completeness.
            "/* dyn-call requires native LLVM lowering */ 0.0".to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_validates_and_emits_arithmetic_fixture() {
        let fixture =
            parse_native_exec_json(include_str!("../testdata/native-exec/arithmetic.v0.json"))
                .expect("native exec fixture parses");

        validate_native_exec(&fixture).expect("native exec fixture validates");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers to IR");

        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 47);
        assert!(emit_c_scaffold_from_ir(&ir).contains("return ((2 + (5 * 10)) - 5);"));
    }

    #[test]
    fn parses_validates_and_emits_positive_constant_modulo() {
        let fixture = parse_native_exec_json(
            r#"{
              "schemaVersion": "hylo.native-exec.v0",
              "name": "modulo",
              "expected": 2,
              "expression": {
                "op": "mod",
                "left": { "op": "const", "value": 17 },
                "right": { "op": "const", "value": 5 }
              }
            }"#,
        )
        .expect("native exec modulo fixture parses");

        validate_native_exec(&fixture).expect("native exec modulo validates");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers to IR");

        assert_eq!(eval_executable_ir(&ir).expect("IR evaluates"), 2);
        assert!(emit_c_scaffold_from_ir(&ir).contains("return (17 % 5);"));
    }

    #[test]
    fn parses_validates_and_emits_block_fixture() {
        let fixture = parse_native_exec_json(include_str!("../testdata/native-exec/block.v0.json"))
            .expect("native exec fixture parses");

        validate_native_exec(&fixture).expect("native exec fixture validates");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers to IR");

        assert_eq!(
            ir.summary(),
            "codegen-ir schema=hylo.codegen.ir.v1 entry=hylo_entry locals=3 statements=8 expressions=15 expected=43"
        );
        assert!(emit_c_scaffold_from_ir(&ir).contains("{\n    double factor = 6"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("double factor = 6"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("total = (total + 5);"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("total = (total + factor);"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("return (total - 104);"));
    }

    #[test]
    fn rejects_expected_mismatch() {
        let mut fixture =
            parse_native_exec_json(include_str!("../testdata/native-exec/arithmetic.v0.json"))
                .expect("native exec fixture parses");
        fixture.expected = 99;

        let errors = validate_native_exec(&fixture).expect_err("mismatch is rejected");

        assert!(errors.iter().any(|error| matches!(
            error,
            NativeExecValidationError::ExpectedMismatch {
                expected: 99,
                evaluated: 47,
            }
        )));
    }

    #[test]
    fn rejects_undefined_block_variable() {
        let mut fixture =
            parse_native_exec_json(include_str!("../testdata/native-exec/block.v0.json"))
                .expect("native exec fixture parses");
        fixture.program = Some(NativeProgram {
            statements: vec![NativeStmt::Return {
                value: NativeExpr::Var {
                    name: "missing".to_string(),
                },
            }],
        });

        let errors = validate_native_exec(&fixture).expect_err("undefined variable is rejected");

        assert!(errors.iter().any(|error| matches!(
            error,
            NativeExecValidationError::Ir(P2IrValidationError::UndefinedLocal { name }) if name == "missing"
        )));
    }

    #[test]
    fn parses_validates_and_emits_branch_fixture() {
        let fixture =
            parse_native_exec_json(include_str!("../testdata/native-exec/branch.v0.json"))
                .expect("native exec fixture parses");

        validate_native_exec(&fixture).expect("native exec fixture validates");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers to IR");

        assert!(emit_c_scaffold_from_ir(&ir).contains("if ((input > 4)) {"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("score = (input * 3);"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("return (score + 1);"));
    }

    #[test]
    fn parses_validates_and_emits_loop_fixture() {
        let fixture = parse_native_exec_json(include_str!("../testdata/native-exec/loop.v0.json"))
            .expect("native exec fixture parses");

        validate_native_exec(&fixture).expect("native exec fixture validates");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers to IR");

        assert!(emit_c_scaffold_from_ir(&ir).contains("while ((i < 5)) {"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("sum = (sum + i);"));
        assert!(emit_c_scaffold_from_ir(&ir).contains("return sum;"));
    }

    #[test]
    fn emits_c_scaffold_for_do_while_ir() {
        let ir = P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "do_while".to_string(),
            expected: 1,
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
                    P2IrStmt::DoWhile {
                        body: vec![P2IrStmt::Assign {
                            name: "i".to_string(),
                            value: P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("i".to_string())),
                                right: Box::new(P2IrExpr::Const(1.0)),
                            },
                        }],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("i".to_string()),
                    },
                ],
            },
        };

        let c = emit_c_scaffold_from_ir(&ir);

        assert!(c.contains("do {\n"));
        assert!(c.contains("} while ((i < 1));"));
    }
}
