use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use inkwell::AddressSpace;
use inkwell::FloatPredicate;
use inkwell::attributes::{Attribute, AttributeLoc};
use inkwell::basic_block::BasicBlock;
use inkwell::builder::{Builder, BuilderError};
use inkwell::context::Context;
use inkwell::module::Module;
use inkwell::passes::PassBuilderOptions;
use inkwell::targets::{
    CodeModel, FileType, InitializationConfig, RelocMode, Target, TargetMachine, TargetTriple,
};
use inkwell::types::{BasicMetadataTypeEnum, BasicType, FloatType};
use inkwell::values::{
    BasicMetadataValueEnum, FloatValue, FunctionValue, GlobalValue, InstructionOpcode,
    InstructionValue, IntValue, MetadataValue, Operand, PointerValue,
};

use crate::codegen_ir::{
    DynOwnPropertyNamesMode, P2ExecutableIr, P2IrBinaryOp, P2IrClosureCapture, P2IrExpr,
    P2IrFunction, P2IrIntrinsic, P2IrLogicalOp, P2IrMethod, P2IrRecordField, P2IrStmt,
    P2IrUpdateResult, SimdMarking, SimdPrecision, StringTemplatePart, validate_executable_ir,
};

mod runtime_abi;

use runtime_abi::{
    declare_dyn_call_fn, declare_dyn_cell_create, declare_dyn_cell_get, declare_dyn_cell_set,
    declare_dyn_closure_create, declare_dyn_closure_reset_all, declare_dyn_env_bind_cell,
    declare_dyn_env_cell, declare_dyn_env_create, declare_dyn_env_init_value, declare_dyn_env_load,
    declare_dyn_env_store, declare_dyn_function_create,
};

// Default dense-array capacity. Overflow traps rather than dropping elements, so
// this is a tuning number and not a silent ceiling: raising it buys headroom,
// exceeding it is loud. Growable arrays would remove the constant entirely.
const NATIVE_ARRAY_CAPACITY: u64 = 65_536;
const NATIVE_ARRAY_LITERAL_CAPACITY: u64 = 16;
const NATIVE_MAP_DEFAULT_CAPACITY: u64 = 1024;
const NATIVE_ARRAY_HEADER_SLOTS: u64 = 3;
const NATIVE_MAP_HEADER_SLOTS: u64 = 4;
const NATIVE_MAP_ENTRY_SLOTS: u64 = 4;
const NATIVE_MAP_ORDER_INDEX_SLOTS: u64 = NATIVE_MAP_DEFAULT_CAPACITY;
/// Quiet-NaN box mask/tag, mirroring `native/runtime/src/hylo_value.zig`.
const HYLO_NAN_MASK: u64 = 0xFFF8_0000_0000_0000;
const HYLO_NAN_TAG: u64 = 0xFFF8_0000_0000_0000;
/// `undefined` is the TAG_UNDEFINED (0b110) NaN box, not a finite sentinel.
const NATIVE_UNDEFINED_VALUE: f64 = f64::from_bits(HYLO_NAN_TAG | (0b110 << 48));
const NATIVE_PAIR_KEY_BIAS: f64 = 33_554_432.0;
const NATIVE_PAIR_KEY_SCALE: f64 = 67_108_864.0;
const NATIVE_ARENA_SLOTS: u64 = 67_108_864;
const NATIVE_DIAGNOSTICS_DISABLED_GLOBAL: &str = "hylo_native_diagnostics_disabled";
const NATIVE_MAP_EPOCH_GLOBAL: &str = "hylo_native_map_epoch";

/// Layout sentinel stored in the array header slot 2 for SoA struct arrays.
/// Regular arrays use element_width >= 1; regular struct arrays use element_width >= 2
/// (fields.len()+1, minimum 2). Zero is never a valid element_width, so it is safe as
/// the SoA layout marker.
const NATIVE_SOA_LAYOUT_MARKER: f64 = 0.0;

#[derive(Clone, Debug, Default)]
struct InkwellValueTables {
    /// Compile-time backend diagnostics switch. Defaults on for parity/proxy
    /// runs. Diagnostics-off codegen keeps native semantics but omits hot
    /// allocation/map probe counters so wall-clock benchmark binaries do not
    /// time their own instrumentation.
    diagnostics: bool,
    field_ids: HashMap<String, u64>,
    tag_ids: HashMap<String, u64>,
    record_shape_ids: HashMap<Vec<String>, u64>,
    record_shapes: Vec<InkwellRecordShape>,
    /// When a module assigns a field that is not present in every compact
    /// record shape, records must use the wide shape-0 layout. JavaScript
    /// object fields can be added after construction; compact records cannot
    /// grow safely. The wide layout keeps static S1 records direct while
    /// preserving add-later field semantics for closed workloads with optional
    /// links.
    force_wide_records: bool,
    /// Maps LLVM function name → set of local variable names whose struct arrays
    /// are laid out as Struct-of-Arrays (SoA) rather than Array-of-Structs (AoS).
    /// Built by `collect_soa_arrays` before any code is lowered.
    soa_locals: HashMap<String, HashSet<String>>,
    /// Maps LLVM function name → local variable name → compile-time capacity (u64).
    /// Only populated for SoA locals whose capacity is a static constant
    /// (`capacity_expr: None`).  Used to avoid a runtime header load + fptoui
    /// in the column-base address so the LLVM loop vectorizer sees a clean
    /// affine index.
    soa_capacities: HashMap<String, HashMap<String, u64>>,
    /// Maps LLVM function name → local variable name → compile-time native
    /// Map/Set capacity. Default Map/Set allocations are also static: the
    /// allocator uses NATIVE_MAP_DEFAULT_CAPACITY. Propagating this through
    /// direct helper calls lets hot membership probes use an LLVM constant
    /// instead of reloading the invariant header slot inside loops.
    map_capacities: HashMap<String, HashMap<String, u64>>,
    /// Maps IR function name → set of record-bound local names that are proven
    /// non-escaping and are lowered by aggregate scalarization: each field
    /// becomes its own stack `alloca` (promoted to an SSA register by LLVM's
    /// mem2reg) instead of a heap record allocation. Built by
    /// `collect_non_escaping_records` before any code is lowered.
    scalarized_records: HashMap<String, HashSet<String>>,
    /// Maps IR function name → record-bound local name → SIMD info, for locals
    /// bound to a `Record` carrying a `simd` marking. Lowered to a packed
    /// `<lanes x double>` vector register; component reads are `extractelement`.
    /// Built by `collect_simd_records` before any code is lowered.
    simd_records: HashMap<String, HashMap<String, SimdRecordInfo>>,
    /// Leaf pure-integer functions (e.g. a hash/RNG step): every param is an
    /// integer and the body is integer-safe with a single integer return. These
    /// lower with an i64 ABI so callers pass/receive integers with no f64 round
    /// trip. Built by `collect_integer_functions`.
    integer_functions: HashSet<String>,
    /// Maps IR function name → set of scalar local (and, for integer-pure
    /// functions, param) names proven to stay integer within 2^52, so they are
    /// carried as native i64 instead of f64. Built by `collect_integer_scalars`.
    integer_scalars: HashMap<String, HashSet<String>>,
    /// Functions whose body can throw out to the caller. They use the normal
    /// scalar return plus two hidden out-params: i1 status and f64 payload.
    throwing_functions: HashSet<String>,
    /// S2a/S3 callable bodies referenced by an FnVal descriptor. These use a
    /// distinct ABI with a boxed receiver and completion out-parameters; plain
    /// helpers remain on the direct S1 ABI.
    function_value_functions: HashSet<String>,
    /// Exact whole-IR proof bit: if false, no native Map/Set bucket can be
    /// tombstoned, so membership probes do not need to test the deleted state.
    has_container_delete: bool,
}

#[derive(Clone, Debug)]
struct SimdRecordInfo {
    marking: SimdMarking,
    /// Field names in construction order; the lane of `field` is its index here.
    fields: Vec<String>,
}

impl SimdRecordInfo {
    /// The lane precision of this record's marking. f32 packs to `<N x float>`
    /// (`.4s` NEON, C8); f64 to `<N x double>` (`.2d`).
    fn precision(&self) -> SimdPrecision {
        match self.marking {
            SimdMarking::Vector { precision, .. } => precision,
            SimdMarking::Matrix { precision, .. } => precision,
        }
    }
}

#[derive(Clone, Debug)]
struct InkwellRecordShape {
    id: u64,
    fields: Vec<String>,
    field_offsets: HashMap<String, u64>,
}

#[derive(Debug)]
pub enum InkwellBackendError {
    InvalidIr(String),
    Builder(String),
    Io { path: PathBuf, message: String },
    Target(String),
    LinkFailed(String),
    RunFailed(String),
    MissingExitCode,
    ResultMismatch { expected: i64, result: i64 },
    MissingLocal(String),
    MissingBreakTarget,
    MissingContinueTarget,
}

impl fmt::Display for InkwellBackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidIr(message) => write!(f, "invalid P2 executable IR: {message}"),
            Self::Builder(message) => write!(f, "Inkwell builder error: {message}"),
            Self::Io { path, message } => {
                write!(f, "Inkwell IO failed at `{}`: {message}", path.display())
            }
            Self::Target(message) => write!(f, "Inkwell target error: {message}"),
            Self::LinkFailed(stderr) => write!(f, "Inkwell object link failed: {stderr}"),
            Self::RunFailed(stderr) => write!(f, "Inkwell binary run failed: {stderr}"),
            Self::MissingExitCode => write!(f, "Inkwell binary did not produce an exit code"),
            Self::ResultMismatch { expected, result } => {
                write!(
                    f,
                    "Inkwell binary result {result} did not match expected {expected}"
                )
            }
            Self::MissingLocal(name) => write!(f, "P2 executable IR local `{name}` is missing"),
            Self::MissingBreakTarget => write!(f, "P2 executable IR break is outside a loop"),
            Self::MissingContinueTarget => write!(f, "P2 executable IR continue is outside a loop"),
        }
    }
}

pub struct InkwellBuildResult {
    pub object_path: PathBuf,
    pub binary_path: PathBuf,
    pub native_runtime_summary: String,
}

pub struct InkwellRunResult {
    pub result: i64,
    pub stdout: String,
    pub object_path: PathBuf,
    pub binary_path: PathBuf,
    pub native_runtime_summary: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeCodegenOptions {
    pub target: Option<String>,
    pub cpu: Option<String>,
    pub features: Option<String>,
    pub diagnostics: bool,
}

impl Default for NativeCodegenOptions {
    fn default() -> Self {
        Self {
            target: None,
            cpu: None,
            features: None,
            diagnostics: true,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeCodegenConfig {
    pub target: String,
    pub cpu: String,
    pub features: String,
    pub mode: NativeCodegenMode,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeCodegenMode {
    Host,
    Portable,
    Cross,
}

impl NativeCodegenMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Host => "host",
            Self::Portable => "portable",
            Self::Cross => "cross",
        }
    }
}

impl From<BuilderError> for InkwellBackendError {
    fn from(error: BuilderError) -> Self {
        Self::Builder(error.to_string())
    }
}

pub fn emit_llvm_ir_text(ir: &P2ExecutableIr) -> Result<String, InkwellBackendError> {
    emit_llvm_ir_text_with_options(ir, &NativeCodegenOptions::default())
}

pub fn emit_llvm_ir_text_with_options(
    ir: &P2ExecutableIr,
    options: &NativeCodegenOptions,
) -> Result<String, InkwellBackendError> {
    lower_ir_to_module_text(ir, options, true)
}

fn lower_ir_to_module_text(
    ir: &P2ExecutableIr,
    options: &NativeCodegenOptions,
    optimize: bool,
) -> Result<String, InkwellBackendError> {
    if let Err(errors) = validate_executable_ir(ir) {
        return Err(InkwellBackendError::InvalidIr(
            errors
                .into_iter()
                .map(|error| error.to_string())
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }

    let context = Context::create();
    let module = context.create_module(ir.name.as_str());
    let builder = context.create_builder();
    let f64_type = context.f64_type();
    let value_tables = collect_value_tables_with_options(ir, options);
    if !options.diagnostics {
        mark_native_diagnostics_disabled(&context, &module);
    }
    let functions =
        lower_module_functions(&context, &module, &builder, f64_type, ir, &value_tables)?;
    finalize_debug_info(&context, &module, ir, &functions);
    let (target_machine, _) = native_target_machine(options)?;
    module.set_triple(&target_machine.get_triple());
    lower_main_function(
        &context,
        &module,
        &builder,
        f64_type,
        ir.entry.name.as_str(),
        &functions,
        &value_tables,
        ir_uses_dynamic_runtime(ir),
    )?;
    if optimize {
        optimize_module(&module, &target_machine)?;
    }
    Ok(module.print_to_string().to_string())
}

pub fn inkwell_backend_summary(ir: &P2ExecutableIr) -> Result<String, InkwellBackendError> {
    let llvm_ir = emit_llvm_ir_text(ir)?;
    let has_entry = llvm_ir.contains("@hylo_entry()");
    let has_alloca = llvm_ir.contains("alloca double");
    let has_branch = llvm_ir.contains(" br ");
    Ok(format!(
        "inkwell-backend entry={} alloca={} branch={} bytes={}",
        has_entry,
        has_alloca,
        has_branch,
        llvm_ir.len(),
    ))
}

pub fn inkwell_layout_summary(ir: &P2ExecutableIr) -> String {
    let tables = collect_value_tables(ir);
    let record_access = if tables.force_wide_records || tables.record_shapes.is_empty() {
        "direct-wide"
    } else {
        "shape-dispatch"
    };
    format!(
        "native-layout allocation=arena arena-slots={} arena-bytes={} record-layout=shape-header record-access={} record-fields={} record-shapes={} tags={} array-layout=dense-fixed-capacity array-header-slots={} array-capacity={} array-literal-capacity={} struct-array=inline-record map-layout=hashed-open-addressed map-capacity={} map-header-slots={} map-entry-slots={} map-order-index-slots={} pair-key=encoded",
        NATIVE_ARENA_SLOTS,
        NATIVE_ARENA_SLOTS * 8,
        record_access,
        tables.field_ids.len(),
        tables.record_shapes.len(),
        tables.tag_ids.len(),
        NATIVE_ARRAY_HEADER_SLOTS,
        NATIVE_ARRAY_CAPACITY,
        NATIVE_ARRAY_LITERAL_CAPACITY,
        NATIVE_MAP_DEFAULT_CAPACITY,
        NATIVE_MAP_HEADER_SLOTS,
        NATIVE_MAP_ENTRY_SLOTS,
        NATIVE_MAP_ORDER_INDEX_SLOTS,
    )
}

pub fn inkwell_codegen_summary(
    options: &NativeCodegenOptions,
) -> Result<String, InkwellBackendError> {
    let (_, config) = native_target_machine(options)?;
    Ok(format!(
        "native-codegen target={} cpu={} features={} mode={} diagnostics={} opt=O3 codegen=aggressive reloc=default code-model=default pipeline=default<O3>",
        config.target,
        config.cpu,
        if config.features.is_empty() {
            "none"
        } else {
            config.features.as_str()
        },
        config.mode.as_str(),
        if options.diagnostics { "on" } else { "off" },
    ))
}

/// Emit and link a host binary without starting the program.
pub fn compile_inkwell_ir_with_options(
    ir: &P2ExecutableIr,
    out_dir: &Path,
    options: &NativeCodegenOptions,
) -> Result<InkwellBuildResult, InkwellBackendError> {
    if let Err(errors) = validate_executable_ir(ir) {
        return Err(InkwellBackendError::InvalidIr(
            errors
                .into_iter()
                .map(|error| error.to_string())
                .collect::<Vec<_>>()
                .join("; "),
        ));
    }
    fs::create_dir_all(out_dir).map_err(|error| InkwellBackendError::Io {
        path: out_dir.to_path_buf(),
        message: error.to_string(),
    })?;
    let object_path = out_dir.join(format!("{}.inkwell.o", ir.name));
    let binary_path = out_dir.join(format!("{}.inkwell", ir.name));

    emit_object_file_with_options(ir, &object_path, options)?;
    let (native_runtime_summary, mut link_binary, link_output_path) =
        link_llvm_object_with_runtime(&object_path, &binary_path, options)?;
    let mut link = link_binary
        .output()
        .map_err(|error| InkwellBackendError::Io {
            path: binary_path.clone(),
            message: error.to_string(),
        })?;

    if !link.status.success() {
        let stderr = String::from_utf8_lossy(&link.stderr).trim().to_string();
        if zig_link_failed_missing_cache_object(&stderr) {
            link = link_binary
                .output()
                .map_err(|error| InkwellBackendError::Io {
                    path: binary_path.clone(),
                    message: error.to_string(),
                })?;
            if link.status.success() {
                // Zig 0.15 can occasionally report FileNotFound for its own
                // per-build `.zig-cache/local/tmp/*_zcu.o` object while linking
                // an already-emitted LLVM object. The input IR and runtime source
                // are unchanged; a single immediate retry keeps native benchmark
                // and parity gates from recording a false substrate blocker.
            } else {
                return Err(InkwellBackendError::LinkFailed(
                    String::from_utf8_lossy(&link.stderr).trim().to_string(),
                ));
            }
        } else {
            return Err(InkwellBackendError::LinkFailed(stderr));
        }
    }

    if !link.status.success() {
        return Err(InkwellBackendError::LinkFailed(
            String::from_utf8_lossy(&link.stderr).trim().to_string(),
        ));
    }

    if link_output_path != binary_path {
        if !link_output_path.exists() {
            return Err(InkwellBackendError::LinkFailed(format!(
                "native-runtime link output missing expected artifact `{}`",
                link_output_path.to_string_lossy(),
            )));
        }
        fs::copy(&link_output_path, &binary_path).map_err(|error| InkwellBackendError::Io {
            path: binary_path.clone(),
            message: error.to_string(),
        })?;
    }

    // On Mach-O the DWARF stays in the object file; the linked executable only
    // carries a debug map pointing back at it. `dsymutil` follows that map and
    // produces the .dSYM bundle a debugger actually loads. Best effort: a
    // missing dsymutil must not fail a compile that otherwise succeeded.
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("dsymutil").arg(&binary_path).output();
    }

    Ok(InkwellBuildResult {
        object_path,
        binary_path,
        native_runtime_summary,
    })
}

pub fn compile_and_run_inkwell_ir(
    ir: &P2ExecutableIr,
    out_dir: &Path,
) -> Result<InkwellRunResult, InkwellBackendError> {
    compile_and_run_inkwell_ir_with_options(ir, out_dir, &NativeCodegenOptions::default())
}

pub fn compile_and_run_inkwell_ir_with_options(
    ir: &P2ExecutableIr,
    out_dir: &Path,
    options: &NativeCodegenOptions,
) -> Result<InkwellRunResult, InkwellBackendError> {
    #[cfg(test)]
    let _test_temp_cleanup = InkwellRunTempCleanup::new(out_dir);

    let InkwellBuildResult {
        object_path,
        binary_path,
        native_runtime_summary,
    } = compile_inkwell_ir_with_options(ir, out_dir, options)?;

    let run = Command::new(&binary_path)
        .output()
        .map_err(|error| InkwellBackendError::Io {
            path: binary_path.clone(),
            message: error.to_string(),
        })?;
    let stdout = String::from_utf8_lossy(&run.stdout).trim().to_string();
    let result_line = stdout.lines().next().unwrap_or("").trim();
    let result = if result_line.is_empty() {
        run.status
            .code()
            .ok_or(InkwellBackendError::MissingExitCode)? as i64
    } else {
        result_line.parse::<i64>().map_err(|_| {
            InkwellBackendError::RunFailed(format!(
                "Inkwell binary emitted non-integer result line `{result_line}`"
            ))
        })?
    };
    if result != ir.expected {
        if let Some(capacity_line) = native_capacity_overflow_line(&stdout) {
            return Err(InkwellBackendError::RunFailed(format!(
                "native bridge capacity exceeded: {capacity_line}"
            )));
        }
        if !run.status.success() {
            let stderr = String::from_utf8_lossy(&run.stderr).trim().to_string();
            if !stderr.is_empty() {
                return Err(InkwellBackendError::RunFailed(stderr));
            }
        }
        return Err(InkwellBackendError::ResultMismatch {
            expected: ir.expected,
            result,
        });
    }
    Ok(InkwellRunResult {
        result,
        stdout,
        object_path,
        binary_path,
        native_runtime_summary,
    })
}

#[cfg(test)]
struct InkwellRunTempCleanup {
    path: PathBuf,
}

#[cfg(test)]
impl InkwellRunTempCleanup {
    fn new(path: &Path) -> Self {
        let _ = fs::remove_dir_all(path);
        Self {
            path: path.to_path_buf(),
        }
    }
}

#[cfg(test)]
impl Drop for InkwellRunTempCleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn zig_link_failed_missing_cache_object(stderr: &str) -> bool {
    stderr.contains("FileNotFound")
        && stderr.contains(".zig-cache")
        && stderr.contains("/tmp/")
        && stderr.contains("_zcu.o")
}

fn link_llvm_object_with_runtime(
    object_path: &Path,
    binary_path: &Path,
    options: &NativeCodegenOptions,
) -> Result<(String, Command, PathBuf), InkwellBackendError> {
    let (_, config) = native_target_machine(options)?;
    if let Ok(summary_and_command) = link_llvm_object_with_zig(&config, object_path, binary_path) {
        return Ok(summary_and_command);
    }

    Err(InkwellBackendError::LinkFailed(format!(
        "native runtime linker unavailable: {}",
        &config.target
    )))
}

fn link_llvm_object_with_zig(
    config: &NativeCodegenConfig,
    object_path: &Path,
    binary_path: &Path,
) -> Result<(String, Command, PathBuf), InkwellBackendError> {
    let runtime_source = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("runtime")
        .join("src")
        .join("hylo_host.zig");
    if !runtime_source.exists() {
        return Err(InkwellBackendError::LinkFailed(format!(
            "runtime source missing: {}",
            runtime_source.as_path().to_string_lossy(),
        )));
    }
    let mut runtime_cache = binary_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .to_path_buf();
    runtime_cache.push(".zig-cache");
    let cpu_spec = normalize_zig_cpu_spec(&config.cpu, &config.features);
    let zig_target = normalize_zig_target(&config.target);
    let runtime_binary = binary_path.with_extension("bin");
    let mut link = Command::new("zig");
    let emit_arg = format!("-femit-bin={}", runtime_binary.to_string_lossy());
    // Debug build mode. ReleaseFast lets the linker localize and dead-strip the
    // user functions, so the executable keeps no symbol for them; dsymutil then
    // finds no relocations for the object and drops the whole compile unit,
    // leaving a .dSYM with no user code and a debugger that cannot resolve the
    // source. Debug keeps the symbols and the frames.
    //
    // Gated, because it changes the linked output and S1 is required to be
    // byte-identical. Default builds are unaffected.
    let optimize_mode = if std::env::var_os("HYLO_DEBUG").is_some() {
        "Debug"
    } else {
        "ReleaseFast"
    };
    link.arg("build-exe")
        .arg(object_path)
        .arg(runtime_source)
        .arg("-O")
        .arg(optimize_mode)
        .arg(&emit_arg)
        .arg("-mcpu")
        .arg(cpu_spec);
    if config.mode == NativeCodegenMode::Cross {
        link.arg("-target").arg(zig_target);
    } else if cfg!(target_os = "macos") {
        // Host/portable mode on macOS: without an explicit `-target`, Zig 0.15.1 on
        // a Darwin host infers a target that does not wire up libSystem, so the link
        // fails with `undefined symbol: _atoll` (and the other libc symbols the host
        // wrapper calls: getenv/printf/sigaction). Spelling out the bare `<arch>-macos`
        // tag forces the MachO linker to pull libSystem from the SDK stubs. A version
        // suffix is rejected by Zig 0.15 and is unnecessary, so the bare tag is used.
        let arch = if std::env::consts::ARCH == "x86_64" {
            "x86_64"
        } else {
            "aarch64"
        };
        link.arg("-target").arg(format!("{arch}-macos"));
    }
    link.arg("--cache-dir").arg(runtime_cache.join("local"));
    link.arg("--global-cache-dir")
        .arg(runtime_cache.join("global"));
    Ok((
        format!(
            "build=zig target={} cpu={} features={} mode={} status=linked",
            config.target,
            config.cpu,
            if config.features.is_empty() {
                "none"
            } else {
                &config.features
            },
            config.mode.as_str(),
        ),
        link,
        runtime_binary,
    ))
}

fn normalize_zig_cpu_spec(cpu: &str, features: &str) -> String {
    let normalized_cpu = cpu.replace('-', "_");
    if features.is_empty() {
        return normalized_cpu;
    }

    let normalized = features
        .split(',')
        .filter_map(|feature| {
            let feature = feature.trim();
            if feature.is_empty() {
                return None;
            }
            if feature.starts_with('+') || feature.starts_with('-') {
                return Some(feature);
            }
            None
        })
        .collect::<Vec<_>>()
        .join("");

    if normalized.is_empty() {
        normalized_cpu
    } else {
        format!("{normalized_cpu}{normalized}")
    }
}

fn normalize_zig_target(llvm_target: &str) -> String {
    let normalized = llvm_target.trim();
    if normalized.is_empty() {
        return normalized.to_string();
    }
    let parts = normalized.split('-').collect::<Vec<_>>();
    if parts.is_empty() {
        return normalized.to_string();
    }

    let arch = map_zig_arch(parts[0]);
    let mut normalized_parts: Vec<&str> = Vec::new();
    normalized_parts.push(arch);

    let mut index = 1;
    while index < parts.len() && matches!(parts[index], "apple" | "unknown" | "pc") {
        index += 1;
    }

    if index < parts.len() {
        if parts[index].starts_with("darwin") {
            normalized_parts.push("macos");
        } else {
            normalized_parts.push(parts[index]);
        }

        if index + 1 < parts.len() {
            normalized_parts.push(parts[index + 1]);
        }
    }

    normalized_parts.join("-")
}

fn map_zig_arch(arch: &str) -> &str {
    match arch {
        "arm64" => "aarch64",
        _ => arch,
    }
}

fn native_capacity_overflow_line(stdout: &str) -> Option<String> {
    stdout
        .lines()
        .map(str::trim)
        .find(|line| {
            line.starts_with("native-capacity ")
                && (!line.contains("array-overflows=0") || !line.contains("map-overflows=0"))
        })
        .map(str::to_string)
}

pub fn emit_object_file(
    ir: &P2ExecutableIr,
    object_path: &Path,
) -> Result<(), InkwellBackendError> {
    emit_object_file_with_options(ir, object_path, &NativeCodegenOptions::default())
}

pub fn emit_object_file_with_options(
    ir: &P2ExecutableIr,
    object_path: &Path,
    options: &NativeCodegenOptions,
) -> Result<(), InkwellBackendError> {
    let context = Context::create();
    let module = context.create_module(ir.name.as_str());
    let builder = context.create_builder();
    let f64_type = context.f64_type();
    let value_tables = collect_value_tables_with_options(ir, options);
    if !options.diagnostics {
        mark_native_diagnostics_disabled(&context, &module);
    }
    let functions =
        lower_module_functions(&context, &module, &builder, f64_type, ir, &value_tables)?;
    finalize_debug_info(&context, &module, ir, &functions);
    let (target_machine, _) = native_target_machine(options)?;
    module.set_triple(&target_machine.get_triple());
    lower_main_function(
        &context,
        &module,
        &builder,
        f64_type,
        ir.entry.name.as_str(),
        &functions,
        &value_tables,
        ir_uses_dynamic_runtime(ir),
    )?;
    optimize_module(&module, &target_machine)?;
    module
        .verify()
        .map_err(|error| InkwellBackendError::Target(error.to_string()))?;
    target_machine
        .write_to_file(&module, FileType::Object, object_path)
        .map_err(|error| InkwellBackendError::Target(error.to_string()))?;
    Ok(())
}

fn native_target_machine(
    options: &NativeCodegenOptions,
) -> Result<(TargetMachine, NativeCodegenConfig), InkwellBackendError> {
    Target::initialize_all(&InitializationConfig::default());
    let host_triple = TargetMachine::get_default_triple();
    let requested_triple = options
        .target
        .as_deref()
        .map(TargetTriple::create)
        .unwrap_or_else(TargetMachine::get_default_triple);
    let triple = TargetMachine::normalize_triple(&requested_triple);
    let host_triple = TargetMachine::normalize_triple(&host_triple);
    let target_text = triple.as_str().to_string_lossy().into_owned();
    let host_target_text = host_triple.as_str().to_string_lossy().into_owned();
    let is_host_target = target_text == host_target_text;
    let requested_cpu =
        options
            .cpu
            .as_deref()
            .unwrap_or(if is_host_target { "native" } else { "generic" });
    let cpu = if requested_cpu == "native" {
        if is_host_target {
            TargetMachine::get_host_cpu_name().to_string()
        } else {
            return Err(InkwellBackendError::Target(
                "`--native-cpu native` requires the host target triple".to_string(),
            ));
        }
    } else {
        requested_cpu.to_string()
    };
    let features = match options.features.as_deref() {
        Some(features) => features.to_string(),
        None if is_host_target && requested_cpu == "native" => {
            TargetMachine::get_host_cpu_features().to_string()
        }
        None => String::new(),
    };
    let mode = if is_host_target && requested_cpu == "native" && options.features.is_none() {
        NativeCodegenMode::Host
    } else if is_host_target {
        NativeCodegenMode::Portable
    } else {
        NativeCodegenMode::Cross
    };
    let target = Target::from_triple(&triple)
        .map_err(|error| InkwellBackendError::Target(error.to_string()))?;
    let target_machine = target
        .create_target_machine(
            &triple,
            cpu.as_str(),
            features.as_str(),
            // Debug build mode. At Aggressive, LLVM inlines the generated
            // functions into the entry wrapper before Zig ever links, so the
            // symbol survives but no code remains at its address and a
            // breakpoint on a source line never fires. None keeps each function
            // as real code a debugger can stop in.
            //
            // Gated: this changes generated code, and S1 is required to be
            // byte-identical. Default builds stay at Aggressive.
            if std::env::var_os("HYLO_DEBUG").is_some() {
                inkwell::OptimizationLevel::None
            } else {
                inkwell::OptimizationLevel::Aggressive
            },
            RelocMode::Default,
            CodeModel::Default,
        )
        .ok_or_else(|| {
            InkwellBackendError::Target("failed to create target machine".to_string())
        })?;
    Ok((
        target_machine,
        NativeCodegenConfig {
            target: target_text,
            cpu,
            features,
            mode,
        },
    ))
}

fn optimize_module(
    module: &Module<'_>,
    target_machine: &TargetMachine,
) -> Result<(), InkwellBackendError> {
    let options = PassBuilderOptions::create();
    options.set_verify_each(false);
    options.set_loop_interleaving(true);
    options.set_loop_vectorization(true);
    options.set_loop_slp_vectorization(true);
    options.set_loop_unrolling(true);
    module
        .run_passes(
            // Debug build mode: the O3 pipeline inlines the generated functions
            // into the entry wrapper, so a breakpoint on a source line has no
            // code left to stop in. O0 keeps each function intact.
            if std::env::var_os("HYLO_DEBUG").is_some() {
                "default<O0>"
            } else {
                "default<O3>"
            },
            target_machine,
            options,
        )
        .map_err(|error| InkwellBackendError::Target(error.to_string()))
}

fn collect_value_tables(ir: &P2ExecutableIr) -> InkwellValueTables {
    collect_value_tables_with_options(ir, &NativeCodegenOptions::default())
}

fn collect_value_tables_with_options(
    ir: &P2ExecutableIr,
    options: &NativeCodegenOptions,
) -> InkwellValueTables {
    let mut tables = InkwellValueTables::default();
    tables.diagnostics = options.diagnostics;
    for function in &ir.functions {
        collect_function_values(function, &mut tables);
    }
    collect_function_values(&ir.entry, &mut tables);
    tables.force_wide_records = requires_wide_record_layout(ir, &tables);
    tables.soa_locals = collect_soa_arrays(ir);
    tables.soa_capacities = collect_soa_capacities(ir, &tables.soa_locals);
    tables.map_capacities = collect_map_capacities(ir);
    tables.scalarized_records = collect_non_escaping_records(ir);
    tables.simd_records = collect_simd_records(ir);
    tables.integer_functions = collect_integer_functions(ir);
    tables
        .integer_functions
        .retain(|name| !tables.function_value_functions.contains(name));
    tables.integer_scalars = collect_integer_scalars(ir, &tables.integer_functions);
    tables.throwing_functions = collect_throwing_functions(ir);
    {
        let total_int: usize = tables.integer_scalars.values().map(|s| s.len()).sum();
        if !tables.integer_functions.is_empty() || total_int > 0 {
            let mut fns: Vec<&str> = tables
                .integer_functions
                .iter()
                .map(|s| s.as_str())
                .collect();
            fns.sort_unstable();
            let mut scalars: Vec<String> = tables
                .integer_scalars
                .iter()
                .filter(|(_, s)| !s.is_empty())
                .map(|(f, s)| {
                    let mut v: Vec<&str> = s.iter().map(|x| x.as_str()).collect();
                    v.sort_unstable();
                    format!("{f}:[{}]", v.join(","))
                })
                .collect();
            scalars.sort();
            eprintln!(
                "native-integer-rep functions=[{}] scalars={}",
                fns.join(","),
                scalars.join(" ")
            );
        }
    }
    // Emit an audit line so the SoA decision is visible in the native pipeline log.
    let total_soa: usize = tables.soa_locals.values().map(|s| s.len()).sum();
    if total_soa > 0 {
        let summary: Vec<String> = tables
            .soa_locals
            .iter()
            .filter_map(|(fn_name, vars)| {
                if vars.is_empty() {
                    None
                } else {
                    let mut sorted: Vec<&str> = vars.iter().map(|s| s.as_str()).collect();
                    sorted.sort_unstable();
                    Some(format!("{fn_name}:[{}]", sorted.join(",")))
                }
            })
            .collect();
        eprintln!("native-soa-layout arrays={total_soa} {}", summary.join(" "));
    }
    tables
}

fn collect_throwing_functions(ir: &P2ExecutableIr) -> HashSet<String> {
    let mut functions_by_name: HashMap<&str, &P2IrFunction> = HashMap::new();
    for function in &ir.functions {
        functions_by_name.insert(function.name.as_str(), function);
    }

    let mut throwing = HashSet::new();
    let mut changed = true;
    while changed {
        changed = false;
        for (name, function) in &functions_by_name {
            if throwing.contains(*name) {
                continue;
            }
            if statements_can_throw_out(&function.body, &throwing) {
                throwing.insert((*name).to_string());
                changed = true;
            }
        }
    }
    throwing
}

fn statements_can_throw_out(statements: &[P2IrStmt], throwing_functions: &HashSet<String>) -> bool {
    statements
        .iter()
        .any(|statement| statement_can_throw_out(statement, throwing_functions))
}

fn statement_can_throw_out(statement: &P2IrStmt, throwing_functions: &HashSet<String>) -> bool {
    match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Throw { .. } => true,
        P2IrStmt::Call { callee, args } => {
            throwing_functions.contains(callee)
                || args
                    .iter()
                    .any(|arg| expr_can_throw_out(arg, throwing_functions))
        }
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value } => expr_can_throw_out(value, throwing_functions),
        P2IrStmt::AssignField { target, value, .. } => {
            expr_can_throw_out(target, throwing_functions)
                || expr_can_throw_out(value, throwing_functions)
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
            expr_can_throw_out(target, throwing_functions)
                || expr_can_throw_out(index, throwing_functions)
                || expr_can_throw_out(value, throwing_functions)
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            expr_can_throw_out(target, throwing_functions)
                || expr_can_throw_out(index, throwing_functions)
                || expr_can_throw_out(value, throwing_functions)
        }
        P2IrStmt::Method { target, args, .. } => {
            expr_can_throw_out(target, throwing_functions)
                || args
                    .iter()
                    .any(|arg| expr_can_throw_out(arg, throwing_functions))
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            expr_can_throw_out(target, throwing_functions)
                || expr_can_throw_out(value, throwing_functions)
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            expr_can_throw_out(target, throwing_functions)
                || values
                    .iter()
                    .any(|field| expr_can_throw_out(&field.value, throwing_functions))
        }
        P2IrStmt::Block { body } => statements_can_throw_out(body, throwing_functions),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            expr_can_throw_out(condition, throwing_functions)
                || statements_can_throw_out(then_body, throwing_functions)
                || statements_can_throw_out(else_body, throwing_functions)
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            expr_can_throw_out(condition, throwing_functions)
                || statements_can_throw_out(body, throwing_functions)
        }
        P2IrStmt::DoWhile { body, condition } => {
            statements_can_throw_out(body, throwing_functions)
                || expr_can_throw_out(condition, throwing_functions)
        }
        P2IrStmt::TryCatch {
            catch_body,
            try_body: _,
            ..
        } => {
            // Throws from the try body are caught by this statement. Throws from
            // the catch body escape to the outer target.
            statements_can_throw_out(catch_body, throwing_functions)
        }
        P2IrStmt::Break | P2IrStmt::Continue => false,
    }
}

fn expr_can_throw_out(expr: &P2IrExpr, throwing_functions: &HashSet<String>) -> bool {
    match expr {
        P2IrExpr::Call { callee, args } => {
            throwing_functions.contains(callee)
                || args
                    .iter()
                    .any(|arg| expr_can_throw_out(arg, throwing_functions))
        }
        P2IrExpr::Intrinsic { intrinsic, args } => {
            matches!(
                intrinsic,
                P2IrIntrinsic::DynToNumber
                    | P2IrIntrinsic::DynAdd
                    | P2IrIntrinsic::DynLessThan
                    | P2IrIntrinsic::DynLessThanEq
                    | P2IrIntrinsic::DynGreaterThan
                    | P2IrIntrinsic::DynGreaterThanEq
                    | P2IrIntrinsic::DynCallFn
                    | P2IrIntrinsic::DynCallHylo
            ) || args
                .iter()
                .any(|arg| expr_can_throw_out(arg, throwing_functions))
        }
        P2IrExpr::Method { args, .. } => args
            .iter()
            .any(|arg| expr_can_throw_out(arg, throwing_functions)),
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .any(|field| expr_can_throw_out(&field.value, throwing_functions)),
        P2IrExpr::Field { target, .. }
        | P2IrExpr::StructIndex { target, .. }
        | P2IrExpr::Index { target, .. }
        | P2IrExpr::StaticArrayIndex { target, .. }
        | P2IrExpr::HyloIndex { target, .. }
        | P2IrExpr::HyloArrayLength { target }
        | P2IrExpr::DynOwnPropertyNames { target, .. }
        | P2IrExpr::Not { value: target } => expr_can_throw_out(target, throwing_functions),
        P2IrExpr::StructField { target, index, .. } => {
            expr_can_throw_out(target, throwing_functions)
                || expr_can_throw_out(index, throwing_functions)
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            expr_can_throw_out(left, throwing_functions)
                || expr_can_throw_out(right, throwing_functions)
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
            elements
                .iter()
                .any(|element| expr_can_throw_out(element, throwing_functions))
                || capacity_expr
                    .as_deref()
                    .map_or(false, |expr| expr_can_throw_out(expr, throwing_functions))
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_deref()
            .map_or(false, |expr| expr_can_throw_out(expr, throwing_functions)),
        P2IrExpr::ClosureVal { captures, .. } => captures
            .iter()
            .any(|capture| expr_can_throw_out(capture.expr(), throwing_functions)),
        P2IrExpr::Update { .. }
        | P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::StringTemplate { .. }
        | P2IrExpr::FnVal { .. } => false,
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_can_throw_out(condition, throwing_functions)
                || expr_can_throw_out(when_true, throwing_functions)
                || expr_can_throw_out(when_false, throwing_functions)
        }
    }
}

/// Upper bound, in bits, on a non-negative integer's magnitude.
fn int_bits_of(value: f64) -> u32 {
    let m = value.abs().floor();
    if m < 1.0 {
        1
    } else {
        (m.log2().floor() as u32) + 1
    }
}

fn exact_integer_const(value: f64) -> Option<f64> {
    (value.is_finite()
        && value.fract() == 0.0
        // Negative zero is integral by every test above, but an integer slot
        // cannot hold it and ECMAScript observes the sign: Math.pow(-0, -1) is
        // -Infinity where Math.pow(0, -1) is +Infinity.
        && !(value == 0.0 && value.is_sign_negative())
        && value.abs() < 4_503_599_627_370_496.0)
        .then_some(value)
}

fn const_integer_expr_value(expr: &P2IrExpr) -> Option<f64> {
    match expr {
        P2IrExpr::Const(c) => exact_integer_const(*c),
        P2IrExpr::Binary { op, left, right }
            if matches!(
                op,
                P2IrBinaryOp::Add | P2IrBinaryOp::Sub | P2IrBinaryOp::Mul
            ) =>
        {
            let left = const_integer_expr_value(left)?;
            let right = const_integer_expr_value(right)?;
            let value = match op {
                P2IrBinaryOp::Add => left + right,
                P2IrBinaryOp::Sub => left - right,
                P2IrBinaryOp::Mul => left * right,
                _ => unreachable!("guard admits only add/sub/mul"),
            };
            exact_integer_const(value)
        }
        _ => None,
    }
}

/// Largest carried-integer width: leaves margin below 2^53 (the f64 exact-integer
/// limit) so an integer add of two carried values can never silently diverge from
/// the f64 path.
const INT_CARRY_MAX_BITS: u32 = 52;

/// Conservative bit-width upper bound for an integer-safe expression, or `None`
/// if it is not provably an integer staying within `INT_CARRY_MAX_BITS`. Bit-ops,
/// `Math.imul`, and `PositiveIntMod` self-bound to 32 bits regardless of their
/// operands (JS `ToInt32`/`ToUint32`); add/sub/mul require integer-safe operands
/// and track the growing bound; loads use the carried scalar's current bound or a
/// loop counter's proven constant bound.
fn expr_int_width(
    expr: &P2IrExpr,
    widths: &HashMap<String, u32>,
    iv_bounds: &HashMap<String, u32>,
    int_fns: &HashSet<String>,
) -> Option<u32> {
    match expr {
        P2IrExpr::Const(c) if c.fract() == 0.0 && !(*c == 0.0 && c.is_sign_negative()) && c.abs() < 4_503_599_627_370_496.0 => {
            Some(int_bits_of(*c))
        }
        P2IrExpr::Local(name) => widths
            .get(name)
            .copied()
            .or_else(|| iv_bounds.get(name).copied()),
        P2IrExpr::Binary { op, left, right } if is_int_bitwise_op(*op) => {
            // Both operands must themselves be integer-width-safe before the
            // bitwise op's ToInt32 result can be carried as i64.  Without this
            // check, `(float_expr)|0` — where `float_expr` has no integer-width
            // proof — would incorrectly be classified as integer-carry-safe and
            // lowered via integer arithmetic instead of fptosi.  The fix: require
            // expr_int_width to succeed on both children; return None otherwise so
            // the variable is excluded from integer-scalar promotion.
            expr_int_width(left, widths, iv_bounds, int_fns)?;
            expr_int_width(right, widths, iv_bounds, int_fns)?;
            Some(32)
        }
        P2IrExpr::Binary {
            op: P2IrBinaryOp::PositiveIntMod,
            left,
            ..
        } => expr_int_width(left, widths, iv_bounds, int_fns).map(|w| w.min(32)),
        P2IrExpr::Binary { op, left, right }
            if matches!(op, P2IrBinaryOp::Add | P2IrBinaryOp::Sub) =>
        {
            let a = expr_int_width(left, widths, iv_bounds, int_fns)?;
            let b = expr_int_width(right, widths, iv_bounds, int_fns)?;
            let w = a.max(b) + 1;
            (w <= INT_CARRY_MAX_BITS).then_some(w)
        }
        P2IrExpr::Binary {
            op: P2IrBinaryOp::Mul,
            left,
            right,
        } => {
            let a = expr_int_width(left, widths, iv_bounds, int_fns)?;
            let b = expr_int_width(right, widths, iv_bounds, int_fns)?;
            let w = a + b;
            (w <= INT_CARRY_MAX_BITS).then_some(w)
        }
        P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathImul,
            args,
        } if args.len() == 2 => {
            expr_int_width(&args[0], widths, iv_bounds, int_fns)?;
            expr_int_width(&args[1], widths, iv_bounds, int_fns)?;
            Some(32)
        }
        P2IrExpr::Call { callee, args } if int_fns.contains(callee) => {
            for a in args {
                expr_int_width(a, widths, iv_bounds, int_fns)?;
            }
            Some(32)
        }
        _ => None,
    }
}

/// Verify each occurrence of a parameter sits directly under a bit-op or
/// `Math.imul`, which `ToInt32`/`ToUint32` their operand. Then receiving the param
/// as i64 (`fptosi` of the caller's f64 arg) is exactly what the body would have
/// computed, so the i64 ABI is sound for ANY caller, matching native bit-op
/// semantics. A param flowing into add/sub/mul, a call, or a bare return is NOT
/// guarded and keeps the function on the f64 ABI.
fn expr_param_uses_guarded(
    expr: &P2IrExpr,
    params: &HashSet<String>,
    guarded: bool,
    ok: &mut bool,
) {
    if !*ok {
        return;
    }
    match expr {
        P2IrExpr::Local(name) => {
            if params.contains(name) && !guarded {
                *ok = false;
            }
        }
        P2IrExpr::Binary { op, left, right } if is_int_bitwise_op(*op) => {
            expr_param_uses_guarded(left, params, true, ok);
            expr_param_uses_guarded(right, params, true, ok);
        }
        P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathImul,
            args,
        } => {
            for a in args {
                expr_param_uses_guarded(a, params, true, ok);
            }
        }
        P2IrExpr::Binary { left, right, .. } => {
            expr_param_uses_guarded(left, params, false, ok);
            expr_param_uses_guarded(right, params, false, ok);
        }
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            for a in args {
                expr_param_uses_guarded(a, params, false, ok);
            }
        }
        _ => {}
    }
}

/// A leaf pure-integer function: its body is a run of integer-safe `Let`s ending
/// in a single integer-safe `Return`, with no loops, branches, or side effects,
/// and every parameter truncation-guarded so the i64 ABI is sound for any caller.
fn function_is_integer_pure(f: &P2IrFunction, int_fns: &HashSet<String>) -> bool {
    let mut widths: HashMap<String, u32> = HashMap::new();
    for p in &f.params {
        widths.insert(p.clone(), 32);
    }
    let empty_iv: HashMap<String, u32> = HashMap::new();
    let mut returned = false;
    for stmt in &f.body {
        if returned {
            return false;
        }
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, value } => {
                match expr_int_width(value, &widths, &empty_iv, int_fns) {
                    Some(w) => {
                        widths.insert(name.clone(), w);
                    }
                    None => return false,
                }
            }
            P2IrStmt::Return { value } => {
                if expr_int_width(value, &widths, &empty_iv, int_fns).is_none() {
                    return false;
                }
                returned = true;
            }
            _ => return false,
        }
    }
    if !returned {
        return false;
    }
    // Soundness of the i64 ABI for arbitrary callers: every parameter must be
    // truncation-guarded.
    let params: HashSet<String> = f.params.iter().cloned().collect();
    let mut ok = true;
    for stmt in &f.body {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { value, .. } | P2IrStmt::Return { value } => {
                expr_param_uses_guarded(value, &params, false, &mut ok);
            }
            _ => {}
        }
    }
    ok
}

fn collect_integer_functions(ir: &P2ExecutableIr) -> HashSet<String> {
    // The entry function is excluded: its caller is the C `main` wrapper, which
    // expects an f64 return. Only callable helpers take the i64 ABI.
    let mut int_fns: HashSet<String> = HashSet::new();
    loop {
        let mut changed = false;
        for f in &ir.functions {
            if int_fns.contains(&f.name) {
                continue;
            }
            if function_is_integer_pure(f, &int_fns) {
                int_fns.insert(f.name.clone());
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    int_fns
}

fn body_has_parallel_for(body: &[P2IrStmt]) -> bool {
    body.iter().any(|stmt| match stmt {
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::ParallelFor { .. } => true,
        P2IrStmt::Block { body }
        | P2IrStmt::While { body, .. }
        | P2IrStmt::DoWhile { body, .. } => body_has_parallel_for(body),
        P2IrStmt::If {
            then_body,
            else_body,
            ..
        } => body_has_parallel_for(then_body) || body_has_parallel_for(else_body),
        _ => false,
    })
}

/// Record a loop counter's proven constant upper bound from a `while (iv < C)` or
/// `iv <= C` condition, recursing through nested loops/blocks/branches. The
/// bound may be an exact integer constant expression such as `64 - 2`; runtime
/// values and floating expressions remain outside the proof.
fn collect_iv_bounds(body: &[P2IrStmt], out: &mut HashMap<String, u32>) {
    fn note(condition: &P2IrExpr, out: &mut HashMap<String, u32>) {
        if let P2IrExpr::Binary {
            op: P2IrBinaryOp::LessThan | P2IrBinaryOp::LessThanOrEqual,
            left,
            right,
        } = condition
        {
            if let P2IrExpr::Local(iv) = left.as_ref() {
                if let Some(c) = const_integer_expr_value(right).filter(|c| *c >= 0.0) {
                    let bound = int_bits_of(c);
                    out.entry(iv.clone())
                        .and_modify(|b| *b = (*b).max(bound))
                        .or_insert(bound);
                }
            }
        }
    }
    for stmt in body {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::While {
                condition, body, ..
            }
            | P2IrStmt::DoWhile { condition, body } => {
                note(condition, out);
                collect_iv_bounds(body, out);
            }
            P2IrStmt::Block { body } => collect_iv_bounds(body, out),
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_iv_bounds(then_body, out);
                collect_iv_bounds(else_body, out);
            }
            _ => {}
        }
    }
}

/// Gather, per scalar local, the expressions assigned to it (`Let` init + every
/// `Assign` rhs), recursing into nested bodies.
fn collect_scalar_defs(body: &[P2IrStmt], defs: &mut HashMap<String, Vec<P2IrExpr>>) {
    for stmt in body {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, value } | P2IrStmt::Assign { name, value } => {
                defs.entry(name.clone()).or_default().push(value.clone());
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::DoWhile { body, .. }
            | P2IrStmt::ParallelFor { body, .. } => collect_scalar_defs(body, defs),
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_scalar_defs(then_body, defs);
                collect_scalar_defs(else_body, defs);
            }
            _ => {}
        }
    }
}

/// Collect every name targeted by an `Update` (`x++`, `x += n`) anywhere in an
/// expression tree. These mutations are not lowered through the i64 shadow, so a
/// name updated this way must be excluded from integer carrying (its shadow would
/// go stale). `Update` commonly hides inside a call argument, e.g. `f(nextId++)`.
fn collect_update_targets_in_expr(expr: &P2IrExpr, out: &mut HashSet<String>) {
    match expr {
        P2IrExpr::Update { name, .. } => {
            out.insert(name.clone());
        }
        P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            collect_update_targets_in_expr(left, out);
            collect_update_targets_in_expr(right, out);
        }
        P2IrExpr::Not { value } => collect_update_targets_in_expr(value, out),
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            for a in args {
                collect_update_targets_in_expr(a, out);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_update_targets_in_expr(target, out);
            for a in args {
                collect_update_targets_in_expr(a, out);
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            collect_update_targets_in_expr(target, out);
            collect_update_targets_in_expr(index, out);
        }
        P2IrExpr::StructField { target, index, .. } => {
            collect_update_targets_in_expr(target, out);
            collect_update_targets_in_expr(index, out);
        }
        P2IrExpr::Field { target, .. } => collect_update_targets_in_expr(target, out),
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_update_targets_in_expr(condition, out);
            collect_update_targets_in_expr(when_true, out);
            collect_update_targets_in_expr(when_false, out);
        }
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                collect_update_targets_in_expr(&field.value, out);
            }
        }
        P2IrExpr::Array {
            elements,
            capacity_expr,
            ..
        } => {
            for e in elements {
                collect_update_targets_in_expr(e, out);
            }
            if let Some(c) = capacity_expr {
                collect_update_targets_in_expr(c, out);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(c) = capacity_expr {
                collect_update_targets_in_expr(c, out);
            }
        }
        _ => {}
    }
}

/// Walk every expression in every statement collecting `Update` targets, so a
/// scalar mutated by `x++` in any position is excluded from integer carrying.
fn collect_update_targets(body: &[P2IrStmt], out: &mut HashSet<String>) {
    for stmt in body {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { value, .. }
            | P2IrStmt::Assign { value, .. }
            | P2IrStmt::Return { value }
            | P2IrStmt::Throw { value } => collect_update_targets_in_expr(value, out),
            P2IrStmt::Call { args, .. } => {
                for a in args {
                    collect_update_targets_in_expr(a, out);
                }
            }
            P2IrStmt::AssignField { target, value, .. } => {
                collect_update_targets_in_expr(target, out);
                collect_update_targets_in_expr(value, out);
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
                collect_update_targets_in_expr(target, out);
                collect_update_targets_in_expr(index, out);
                collect_update_targets_in_expr(value, out);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                value,
                ..
            } => {
                collect_update_targets_in_expr(target, out);
                collect_update_targets_in_expr(index, out);
                collect_update_targets_in_expr(value, out);
            }
            P2IrStmt::Method { target, args, .. } => {
                collect_update_targets_in_expr(target, out);
                for a in args {
                    collect_update_targets_in_expr(a, out);
                }
            }
            P2IrStmt::StaticArrayPush { target, value }
            | P2IrStmt::StructArrayPush { target, value, .. } => {
                collect_update_targets_in_expr(target, out);
                collect_update_targets_in_expr(value, out);
            }
            P2IrStmt::StructArrayPushFields { target, values, .. } => {
                collect_update_targets_in_expr(target, out);
                for v in values {
                    collect_update_targets_in_expr(&v.value, out);
                }
            }
            P2IrStmt::Block { body } => collect_update_targets(body, out),
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                collect_update_targets_in_expr(condition, out);
                collect_update_targets(then_body, out);
                collect_update_targets(else_body, out);
            }
            P2IrStmt::While {
                condition, body, ..
            }
            | P2IrStmt::ParallelFor {
                condition, body, ..
            } => {
                collect_update_targets_in_expr(condition, out);
                collect_update_targets(body, out);
            }
            P2IrStmt::DoWhile { body, condition } => {
                collect_update_targets(body, out);
                collect_update_targets_in_expr(condition, out);
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_body,
                ..
            } => {
                collect_update_targets(try_body, out);
                collect_update_targets(catch_body, out);
            }
            P2IrStmt::Break | P2IrStmt::Continue => {}
        }
    }
}

/// The set of scalar locals in `f` proven to stay integer within 2^52, carried as
/// native i64. Conservative: bails on functions containing a `parallel-for` (chunk
/// captures read the f64 slot), skips loop counters (handled via `iv_bounds`) and
/// `+=`-mutated names, and demotes any scalar whose width could exceed the cap.
fn carried_scalars_in_function(f: &P2IrFunction, int_fns: &HashSet<String>) -> HashSet<String> {
    if body_has_parallel_for(&f.body) {
        return HashSet::new();
    }
    let mut iv_bounds: HashMap<String, u32> = HashMap::new();
    collect_iv_bounds(&f.body, &mut iv_bounds);

    let mut defs: HashMap<String, Vec<P2IrExpr>> = HashMap::new();
    collect_scalar_defs(&f.body, &mut defs);
    let mut excluded: HashSet<String> = HashSet::new();
    collect_update_targets(&f.body, &mut excluded);

    let integer_pure = function_is_integer_pure(f, int_fns);

    let mut widths: HashMap<String, u32> = HashMap::new();
    if integer_pure {
        for p in &f.params {
            widths.insert(p.clone(), 32);
        }
    }
    let mut candidates: Vec<String> = Vec::new();
    for name in defs.keys() {
        if excluded.contains(name) || iv_bounds.contains_key(name) {
            continue;
        }
        candidates.push(name.clone());
        widths.entry(name.clone()).or_insert(0);
    }
    candidates.sort();

    let mut demoted: HashSet<String> = HashSet::new();
    loop {
        let mut changed = false;
        for name in &candidates {
            if demoted.contains(name) {
                continue;
            }
            let mut new_bound = widths.get(name).copied().unwrap_or(0);
            let mut ok = true;
            for def in &defs[name] {
                match expr_int_width(def, &widths, &iv_bounds, int_fns) {
                    Some(w) => new_bound = new_bound.max(w),
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if !ok || new_bound > INT_CARRY_MAX_BITS {
                demoted.insert(name.clone());
                widths.remove(name);
                changed = true;
            } else if Some(new_bound) != widths.get(name).copied() {
                widths.insert(name.clone(), new_bound);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }

    let mut carried: HashSet<String> = HashSet::new();
    for name in candidates {
        if !demoted.contains(&name) {
            carried.insert(name);
        }
    }
    if integer_pure {
        for p in &f.params {
            if !demoted.contains(p) {
                carried.insert(p.clone());
            }
        }
    }
    carried
}

fn collect_integer_scalars(
    ir: &P2ExecutableIr,
    int_fns: &HashSet<String>,
) -> HashMap<String, HashSet<String>> {
    let mut out: HashMap<String, HashSet<String>> = HashMap::new();
    for f in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        let carried = carried_scalars_in_function(f, int_fns);
        if !carried.is_empty() {
            out.insert(f.name.clone(), carried);
        }
    }
    out
}

fn collect_function_values(function: &P2IrFunction, tables: &mut InkwellValueTables) {
    for statement in &function.body {
        collect_statement_values(statement, tables);
    }
}

/// Analyse the whole IR to determine which struct-array locals are eligible for
/// Struct-of-Arrays (SoA) layout.  Returns a map from IR function name to the
/// set of local variable names in that function whose arrays should be SoA.
///
/// Eligibility rules (conservative; all must hold):
///   1. The local is bound to a `StructArray` allocation.
///   2. No `StructIndex` access (whole-element materialisation) touches it in
///      any function that receives the array (transitively through call chains).
///   3. Every call that passes the array only passes it to functions whose
///      corresponding parameter is also SoA-eligible.
///
/// The analysis runs to a fixed point so propagation through call chains
/// terminates correctly even with mutual recursion (which would cause both
/// endpoints to be AoS via the incoherence rule).
fn collect_soa_arrays(ir: &P2ExecutableIr) -> HashMap<String, HashSet<String>> {
    // Build a map from function name to the P2IrFunction for lookup.
    let all_functions: HashMap<&str, &P2IrFunction> = std::iter::once(("__entry__", &ir.entry))
        .chain(std::iter::once(ir.entry.name.as_str()).zip(std::iter::once(&ir.entry)))
        .chain(ir.functions.iter().map(|f| (f.name.as_str(), f)))
        .collect();

    // Phase 1: seed candidates.  For each function, find all `Let` bindings
    // of `StructArray` expressions.  These start as SoA candidates.
    let mut candidates: HashMap<String, HashSet<String>> = HashMap::new();
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        let cands = collect_struct_array_let_names(&func.body);
        if !cands.is_empty() {
            candidates.insert(func.name.clone(), cands);
        }
    }

    // Phase 2: mark incoherent locals.  Any local that is the target of a
    // `StructIndex` expression cannot be SoA.  Remove it from candidates.
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        if let Some(set) = candidates.get_mut(&func.name) {
            remove_struct_index_targets(&func.body, set);
        }
    }

    // Phase 2.5: remove locals that escape via return value.
    // A local returned from its function reaches callers that have no SoA
    // annotation, so they would access it using the AoS slot formula.  The
    // layout would be incoherent: strip those locals here.
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        if let Some(set) = candidates.get_mut(&func.name) {
            remove_returned_locals(&func.body, set);
        }
    }

    // Phase 3: joint fixed-point — propagate SoA eligibility through call sites
    // AND through intra-function let-alias chains in each iteration.
    //
    // The two propagations are interleaved because call-site propagation can
    // introduce new candidates in callee functions (e.g., a `bodies` parameter
    // becomes SoA after the caller's `bodies` local is confirmed SoA), and
    // those new candidates in turn may have let-aliases that must also inherit
    // SoA status.  A separate pre-pass for aliases would miss aliases introduced
    // by cross-function propagation.
    loop {
        let mut added = false;

        // 3a: propagate through call sites.
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let soa_set: HashSet<String> = candidates.get(&func.name).cloned().unwrap_or_default();
            if soa_set.is_empty() {
                continue;
            }
            // Walk the body looking for Call statements / expressions that pass
            // SoA locals to another function.
            for (callee_name, param_idx) in collect_soa_call_edges(&func.body, &soa_set) {
                if let Some(callee_func) = all_functions.get(callee_name.as_str()) {
                    if let Some(param_name) = callee_func.params.get(param_idx) {
                        let entry = candidates.entry(callee_name.clone()).or_default();
                        if entry.insert(param_name.clone()) {
                            added = true;
                        }
                    }
                }
            }
        }

        // 3b: propagate through intra-function let-alias chains.
        // The IR emits `let alias = local(soa_var)` patterns; each such alias
        // holds the same SoA pointer and must use SoA slot arithmetic.
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let fn_candidates: HashSet<String> =
                candidates.get(&func.name).cloned().unwrap_or_default();
            if fn_candidates.is_empty() {
                continue;
            }
            let new_aliases = collect_let_aliases(&func.body, &fn_candidates);
            if !new_aliases.is_empty() {
                let entry = candidates.entry(func.name.clone()).or_default();
                for alias in new_aliases {
                    if entry.insert(alias) {
                        added = true;
                    }
                }
            }
        }

        if !added {
            break;
        }
        // After adding new candidates, run the incoherence check on any newly
        // added entries so we don't propagate bad SoA status forward.
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            if let Some(set) = candidates.get_mut(&func.name) {
                remove_struct_index_targets(&func.body, set);
            }
        }
    }

    // Phase 4: profitability filter. Phases 1-3 establish which arrays *can* be
    // SoA without breaking layout coherence; this phase decides which *should*
    // be, demoting any whose access pattern is not vectorizable streaming.
    demote_non_profitable_soa(ir, &mut candidates);

    candidates
}

/// Profitability gate over the coherence-proven SoA candidates. SoA columns pay
/// off only when the hot loop streams them unit-stride (`arr[i]`), so the
/// vectorizer can form a packed column load. A computed index (`arr[(i+k)%n]`,
/// the zoo `stepCombat` gather) gets no packed load and the AoS interleaved
/// layout — where SLP packs an element's adjacent fields — wins instead. So any
/// array reached by a computed-index access is demoted to AoS.
///
/// Physical layout is a property of the underlying array object, shared across
/// every function and alias that touches it, so demotion must cover the whole
/// flow group or the allocation and an access would disagree on the slot
/// formula and corrupt results. Group membership is the same call-edge plus
/// let-alias relation phase 3 used to *grant* SoA; here a single computed access
/// taints its group and the taint propagates across those edges to a fixed
/// point. The filter only ever removes candidates, so it can never make a
/// non-SoA array SoA — the worst case is conceding a streaming win, never a
/// correctness regression.
fn demote_non_profitable_soa(
    ir: &P2ExecutableIr,
    candidates: &mut HashMap<String, HashSet<String>>,
) {
    let funcs: Vec<&P2IrFunction> = ir
        .functions
        .iter()
        .chain(std::iter::once(&ir.entry))
        .collect();
    let func_by_name: HashMap<&str, &P2IrFunction> =
        funcs.iter().map(|f| (f.name.as_str(), *f)).collect();

    // Nodes are (function, local). Seed the tainted set from computed-index
    // accesses; collect the undirected edges that bind a flow group together.
    let mut tainted: HashSet<(String, String)> = HashSet::new();
    let mut edges: Vec<((String, String), (String, String))> = Vec::new();

    for func in &funcs {
        let Some(set) = candidates.get(&func.name) else {
            continue;
        };
        let mut facts = SoaFnFacts::default();
        scan_soa_facts_in_stmts(&func.body, &mut facts);

        for (local, index) in &facts.accesses {
            if set.contains(local) && index_is_computed_gather(index, &facts.let_values, 0) {
                tainted.insert((func.name.clone(), local.clone()));
            }
        }
        for (alias, src) in &facts.aliases {
            if set.contains(alias) && set.contains(src) {
                edges.push((
                    (func.name.clone(), alias.clone()),
                    (func.name.clone(), src.clone()),
                ));
            }
        }
        for (caller_local, param_idx, callee) in &facts.call_edges {
            if !set.contains(caller_local) {
                continue;
            }
            if let Some(callee_func) = func_by_name.get(callee.as_str()) {
                if let Some(param) = callee_func.params.get(*param_idx) {
                    if candidates.get(callee).map_or(false, |s| s.contains(param)) {
                        edges.push((
                            (func.name.clone(), caller_local.clone()),
                            (callee.clone(), param.clone()),
                        ));
                    }
                }
            }
        }
    }

    // Spread the taint across the flow group until it stops growing.
    loop {
        let mut changed = false;
        for (a, b) in &edges {
            match (tainted.contains(a), tainted.contains(b)) {
                (true, false) => {
                    tainted.insert(b.clone());
                    changed = true;
                }
                (false, true) => {
                    tainted.insert(a.clone());
                    changed = true;
                }
                _ => {}
            }
        }
        if !changed {
            break;
        }
    }

    for (fname, local) in &tainted {
        if let Some(set) = candidates.get_mut(fname) {
            set.remove(local);
        }
    }
}

/// Per-function facts the SoA profitability gate needs: the value bound to each
/// `Let` (so a hoisted index temp can be resolved back to its definition), every
/// struct-array field access as `(target_local, index_expr)`, the call argument
/// edges as `(caller_local, param_idx, callee)`, and the `let alias = local`
/// pairs. One walk collects all four.
#[derive(Default)]
struct SoaFnFacts {
    let_values: HashMap<String, P2IrExpr>,
    accesses: Vec<(String, P2IrExpr)>,
    call_edges: Vec<(String, usize, String)>,
    aliases: Vec<(String, String)>,
}

/// Decide whether an access index is a computed gather rather than a unit-stride
/// loop index. The frontend hoists every index into a temp (`__hylo_x_index_0 =
/// i` or `= (i + k) % n`), so the index node itself is always a bare `Local`;
/// the real shape is in its binding. Follow `Local -> Local` alias chains through
/// the `Let` map: bottoming out at a plain variable or a constant (the loop
/// counter, a parameter, a loop-invariant constant index) is unit-stride; a
/// binding to any arithmetic expression is a gather. An unbound name is a
/// parameter or loop variable, also unit-stride.
fn index_is_computed_gather(
    index: &P2IrExpr,
    let_values: &HashMap<String, P2IrExpr>,
    depth: usize,
) -> bool {
    if depth > 64 {
        // Pathological alias chain — treat as a gather, which only costs a
        // streaming win, never correctness.
        return true;
    }
    match index {
        P2IrExpr::Local(name) => match let_values.get(name) {
            Some(value) => index_is_computed_gather(value, let_values, depth + 1),
            None => false,
        },
        P2IrExpr::Const(_) => false,
        _ => true,
    }
}

fn scan_soa_facts_in_stmts(stmts: &[P2IrStmt], facts: &mut SoaFnFacts) {
    for stmt in stmts {
        scan_soa_facts_in_stmt(stmt, facts);
    }
}

fn scan_soa_facts_in_stmt(stmt: &P2IrStmt, facts: &mut SoaFnFacts) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { name, value } => {
            if let P2IrExpr::Local(src) = value {
                facts.aliases.push((name.clone(), src.clone()));
            }
            facts.let_values.insert(name.clone(), value.clone());
            scan_soa_facts_in_expr(value, facts);
        }
        // Assign is deliberately *not* recorded in `let_values`: the induction
        // step `i = i + 1` must not redefine `i` as a computed expression, or
        // every unit-stride access through `i` would look like a gather.
        P2IrStmt::Assign { value, .. } => scan_soa_facts_in_expr(value, facts),
        P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
            scan_soa_facts_in_expr(value, facts)
        }
        P2IrStmt::Call { callee, args } => {
            record_soa_call_edges(callee, args, facts);
            for arg in args {
                scan_soa_facts_in_expr(arg, facts);
            }
        }
        P2IrStmt::AssignField { target, value, .. } => {
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(value, facts);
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
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(index, facts);
            scan_soa_facts_in_expr(value, facts);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            if let P2IrExpr::Local(name) = target {
                facts.accesses.push((name.clone(), index.clone()));
            }
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(index, facts);
            scan_soa_facts_in_expr(value, facts);
        }
        P2IrStmt::Method { target, args, .. } => {
            scan_soa_facts_in_expr(target, facts);
            for arg in args {
                scan_soa_facts_in_expr(arg, facts);
            }
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(value, facts);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            scan_soa_facts_in_expr(target, facts);
            for v in values {
                scan_soa_facts_in_expr(&v.value, facts);
            }
        }
        P2IrStmt::Block { body } => scan_soa_facts_in_stmts(body, facts),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            scan_soa_facts_in_expr(condition, facts);
            scan_soa_facts_in_stmts(then_body, facts);
            scan_soa_facts_in_stmts(else_body, facts);
        }
        P2IrStmt::While {
            condition, body, ..
        } => {
            scan_soa_facts_in_expr(condition, facts);
            scan_soa_facts_in_stmts(body, facts);
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            scan_soa_facts_in_expr(condition, facts);
            scan_soa_facts_in_stmts(body, facts);
        }
        P2IrStmt::DoWhile { body, condition } => {
            scan_soa_facts_in_stmts(body, facts);
            scan_soa_facts_in_expr(condition, facts);
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            scan_soa_facts_in_stmts(try_body, facts);
            scan_soa_facts_in_stmts(catch_body, facts);
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

fn scan_soa_facts_in_expr(expr: &P2IrExpr, facts: &mut SoaFnFacts) {
    match expr {
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::Update { .. } => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    scan_soa_facts_in_expr(expr, facts);
                }
            }
        }
        P2IrExpr::Call { callee, args } => {
            record_soa_call_edges(callee, args, facts);
            for arg in args {
                scan_soa_facts_in_expr(arg, facts);
            }
        }
        P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                scan_soa_facts_in_expr(arg, facts);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for f in fields {
                scan_soa_facts_in_expr(&f.value, facts);
            }
        }
        P2IrExpr::Field { target, .. } => scan_soa_facts_in_expr(target, facts),
        P2IrExpr::StructField { target, index, .. } => {
            if let P2IrExpr::Local(name) = target.as_ref() {
                facts.accesses.push((name.clone(), (**index).clone()));
            }
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(index, facts);
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            scan_soa_facts_in_expr(left, facts);
            scan_soa_facts_in_expr(right, facts);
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
            for e in elements {
                scan_soa_facts_in_expr(e, facts);
            }
            if let Some(cap) = capacity_expr {
                scan_soa_facts_in_expr(cap, facts);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                scan_soa_facts_in_expr(cap, facts);
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            scan_soa_facts_in_expr(target, facts);
            scan_soa_facts_in_expr(index, facts);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            scan_soa_facts_in_expr(target, facts);
        }
        P2IrExpr::Method { target, args, .. } => {
            scan_soa_facts_in_expr(target, facts);
            for arg in args {
                scan_soa_facts_in_expr(arg, facts);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            scan_soa_facts_in_expr(condition, facts);
            scan_soa_facts_in_expr(when_true, facts);
            scan_soa_facts_in_expr(when_false, facts);
        }
        P2IrExpr::Not { value } => scan_soa_facts_in_expr(value, facts),
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                scan_soa_facts_in_expr(capture.expr(), facts);
            }
        }
        P2IrExpr::FnVal { .. } => {}
    }
}

fn record_soa_call_edges(callee: &str, args: &[P2IrExpr], facts: &mut SoaFnFacts) {
    for (idx, arg) in args.iter().enumerate() {
        if let P2IrExpr::Local(name) = arg {
            facts
                .call_edges
                .push((name.clone(), idx, callee.to_string()));
        }
    }
}

/// Aggregate scalarization: find record-bound locals that never escape, so their
/// fields can be lowered to individual stack `alloca`s (which LLVM mem2reg
/// promotes to SSA registers) instead of a heap record allocation. This is the
/// AOT-proven counterpart to V8's speculative escape-analysis + scalar
/// replacement — same payoff, no deopt guard.
///
/// Soundness invariant: a local `L` bound by `Let { L, Record { .. } }` is
/// scalarizable iff *every* occurrence of `Local(L)` in the function is the
/// immediate `target` of a `Field` or `AssignField` (a field read or write).
/// Any other occurrence — returned, passed to a call, stored into an aggregate,
/// aliased, or compared by identity — observes the record's identity or lets it
/// outlive the frame, so it must stay a heap allocation. This single invariant
/// subsumes every escape path, because all of them require `Local(L)` to appear
/// somewhere other than a field-access target.
/// Key under which a scalarized record's field alloca is stored in the `locals`
/// map. The `\u{1}` separator cannot occur in a source identifier or a
/// `__hylo_*` temp, so these keys never collide with real locals — which lets
/// scalarized fields ride the existing `locals` threading instead of a new
/// parameter on every lowering entry point.
fn scalar_field_key(local: &str, field: &str) -> String {
    format!("{local}\u{1}{field}")
}

fn is_scalarized_record(fn_name: &str, local: &str, value_tables: &InkwellValueTables) -> bool {
    value_tables
        .scalarized_records
        .get(fn_name)
        .map_or(false, |set| set.contains(local))
}

/// Find record-bound locals carrying a SIMD marking (C7), per function. Each is
/// lowered to a packed vector register instead of a heap record.
fn collect_simd_records(ir: &P2ExecutableIr) -> HashMap<String, HashMap<String, SimdRecordInfo>> {
    let mut result = HashMap::new();
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        let mut locals = HashMap::new();
        collect_simd_records_in_stmts(&func.body, &mut locals);
        if !locals.is_empty() {
            result.insert(func.name.clone(), locals);
        }
    }
    result
}

/// Right-hand operand of a recognized packed component-wise SIMD binary op.
enum SimdPackedRhs {
    /// Another same-precision simd vector local — the op is vector-vector.
    Vector(String),
    /// Per-lane constants — f32 constants are proven f32-exact, f64 constants
    /// are the source f64 constants.
    Constants(Vec<f64>),
}

struct SimdPackedBinary {
    op: P2IrBinaryOp,
    left: String,
    rhs: SimdPackedRhs,
}

/// Recognize a component-wise SIMD binary op (C8): a record whose every field i
/// is `Field(a, name_i) OP Field(b, name_i)` (vector-vector) or
/// `Field(a, name_i) OP Const(k_i)` (vector-constant), with OP the same
/// add/sub/mul across all lanes and `a` (and `b`) same-precision simd records
/// whose field order matches `c_fields` so lanes align. f32 records may wrap
/// each lane in `Math.fround`; add/sub/mul of two f32 values is exact in f64, so
/// one packed `<N x float>` op plus the existing f32 lane read widening is
/// bit-identical to the scalar frounded-f64 form. f64 records lower to one
/// packed `<N x double>` op, bit-identical to per-lane scalar f64 arithmetic.
/// Division is excluded for both precisions. f32 constant operands must be
/// exactly representable as f32; f64 constants keep the source double. Returning
/// None falls back to the safe per-lane scalar build.
fn match_simd_packed_binary(
    fields: &[P2IrRecordField],
    c_fields: &[String],
    simd_records: &HashMap<String, SimdRecordInfo>,
    precision: SimdPrecision,
) -> Option<SimdPackedBinary> {
    if fields.is_empty() || fields.len() != c_fields.len() {
        return None;
    }

    fn unwrap_fround(expr: &P2IrExpr) -> &P2IrExpr {
        if let P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathFround,
            args,
        } = expr
        {
            if args.len() == 1 {
                return &args[0];
            }
        }
        expr
    }
    fn simd_field(expr: &P2IrExpr) -> Option<(&str, &str)> {
        if let P2IrExpr::Field { target, field } = expr {
            if let P2IrExpr::Local(name) = target.as_ref() {
                return Some((name.as_str(), field.as_str()));
            }
        }
        None
    }

    let mut op: Option<P2IrBinaryOp> = None;
    let mut left_local: Option<String> = None;
    let mut right_local: Option<String> = None;
    let mut constants: Vec<f64> = Vec::new();
    let mut constant_mode: Option<bool> = None;

    for (i, field) in fields.iter().enumerate() {
        let P2IrExpr::Binary {
            op: lane_op,
            left,
            right,
        } = unwrap_fround(&field.value)
        else {
            return None;
        };
        if !matches!(
            lane_op,
            P2IrBinaryOp::Add | P2IrBinaryOp::Sub | P2IrBinaryOp::Mul
        ) {
            return None;
        }
        match op {
            None => op = Some(*lane_op),
            Some(prev) if prev == *lane_op => {}
            _ => return None,
        }
        let (la, lf) = simd_field(left)?;
        if lf != c_fields[i] {
            return None;
        }
        match &left_local {
            None => left_local = Some(la.to_string()),
            Some(prev) if prev == la => {}
            _ => return None,
        }
        match right.as_ref() {
            P2IrExpr::Const(k) => {
                if constant_mode == Some(false) {
                    return None;
                }
                constant_mode = Some(true);
                if precision == SimdPrecision::F32 {
                    let kf = *k as f32;
                    if kf as f64 != *k {
                        return None; // constant not exactly representable in f32
                    }
                }
                constants.push(*k);
            }
            other => {
                if constant_mode == Some(true) {
                    return None;
                }
                constant_mode = Some(false);
                let (rb, rf) = simd_field(other)?;
                if rf != c_fields[i] {
                    return None;
                }
                match &right_local {
                    None => right_local = Some(rb.to_string()),
                    Some(prev) if prev == rb => {}
                    _ => return None,
                }
            }
        }
    }

    let op = op?;
    let left = left_local?;
    let left_info = simd_records.get(&left)?;
    if left_info.precision() != precision || left_info.fields.as_slice() != c_fields {
        return None;
    }
    let rhs = if constant_mode == Some(true) {
        SimdPackedRhs::Constants(constants)
    } else {
        let rb = right_local?;
        let right_info = simd_records.get(&rb)?;
        if right_info.precision() != precision || right_info.fields.as_slice() != c_fields {
            return None;
        }
        SimdPackedRhs::Vector(rb)
    };
    Some(SimdPackedBinary { op, left, rhs })
}

fn collect_simd_records_in_stmts(stmts: &[P2IrStmt], out: &mut HashMap<String, SimdRecordInfo>) {
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value:
                    P2IrExpr::Record {
                        fields,
                        simd: Some(marking),
                    },
            } => {
                out.insert(
                    name.clone(),
                    SimdRecordInfo {
                        marking: *marking,
                        fields: fields.iter().map(|f| f.name.clone()).collect(),
                    },
                );
            }
            P2IrStmt::Block { body } => collect_simd_records_in_stmts(body, out),
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_simd_records_in_stmts(then_body, out);
                collect_simd_records_in_stmts(else_body, out);
            }
            P2IrStmt::While { body, .. } | P2IrStmt::ParallelFor { body, .. } => {
                collect_simd_records_in_stmts(body, out);
            }
            P2IrStmt::DoWhile { body, .. } => collect_simd_records_in_stmts(body, out),
            _ => {}
        }
    }
}

fn collect_non_escaping_records(ir: &P2ExecutableIr) -> HashMap<String, HashSet<String>> {
    let mut result = HashMap::new();
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        let mut facts = RecordScalarFacts::default();
        scan_record_scalar_facts_in_stmts(&func.body, &mut facts);
        let scalarizable: HashSet<String> = facts
            .candidates
            .iter()
            .filter(|name| !facts.disqualified.contains(*name))
            .filter(|name| {
                // Lowering totality: every field touched on this record must be
                // one the record literal declared, so the scalar field alloca
                // always exists. (Type-checked input guarantees this; the guard
                // keeps the lowering total regardless.)
                let declared = facts.declared.get(*name);
                match facts.accessed.get(*name) {
                    Some(used) => {
                        declared.map_or(false, |decl| used.iter().all(|f| decl.contains(f)))
                    }
                    None => true,
                }
            })
            .cloned()
            .collect();
        if !scalarizable.is_empty() {
            result.insert(func.name.clone(), scalarizable);
        }
    }
    result
}

/// Facts the scalarization analysis collects in one walk of a function body.
/// `candidates` are locals bound by `Let { name, Record { .. } }`; `disqualified`
/// are locals that are reassigned, rebound to a non-record, re-`Let` (shadowed),
/// or whose `Local` appears anywhere other than as a `Field`/`AssignField`
/// target (the escape invariant). `declared` records each candidate's literal
/// field names and `accessed` the fields actually read/written, so the caller
/// can require `accessed ⊆ declared` for lowering totality. A record is
/// scalarizable iff it is a candidate, not disqualified, and field-coherent.
#[derive(Default)]
struct RecordScalarFacts {
    candidates: HashSet<String>,
    disqualified: HashSet<String>,
    declared: HashMap<String, HashSet<String>>,
    accessed: HashMap<String, HashSet<String>>,
}

fn scan_record_scalar_facts_in_stmts(stmts: &[P2IrStmt], facts: &mut RecordScalarFacts) {
    for stmt in stmts {
        scan_record_scalar_facts_in_stmt(stmt, facts);
    }
}

fn scan_record_scalar_facts_in_stmt(stmt: &P2IrStmt, facts: &mut RecordScalarFacts) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { name, value } => {
            if let P2IrExpr::Record { fields, .. } = value {
                if facts.candidates.contains(name) {
                    // Re-`Let` of the same name (shadowing): two record literals
                    // with possibly different shapes — disqualify rather than
                    // guess which fields the allocas should carry.
                    facts.disqualified.insert(name.clone());
                } else {
                    facts.candidates.insert(name.clone());
                    facts.declared.insert(
                        name.clone(),
                        fields.iter().map(|f| f.name.clone()).collect(),
                    );
                }
            } else {
                // A non-record binding of this name means it is not a stable
                // record local; disqualify it.
                facts.disqualified.insert(name.clone());
            }
            scan_record_scalar_facts_in_expr(value, facts);
        }
        P2IrStmt::Assign { name, value } => {
            // Reassignment muddies the record's identity across the body; the
            // conservative v1 keeps such locals on the heap path.
            facts.disqualified.insert(name.clone());
            scan_record_scalar_facts_in_expr(value, facts);
        }
        P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
            scan_record_scalar_facts_in_expr(value, facts)
        }
        P2IrStmt::Call { args, .. } => {
            for arg in args {
                scan_record_scalar_facts_in_expr(arg, facts);
            }
        }
        P2IrStmt::AssignField {
            target,
            field,
            value,
        } => {
            // `local.field = value` is an allowed field write: record the
            // accessed field and skip the bare `Local` target; scan the rest.
            if let P2IrExpr::Local(l) = target {
                facts
                    .accessed
                    .entry(l.clone())
                    .or_default()
                    .insert(field.clone());
            } else {
                scan_record_scalar_facts_in_expr(target, facts);
            }
            scan_record_scalar_facts_in_expr(value, facts);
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
            scan_record_scalar_facts_in_expr(target, facts);
            scan_record_scalar_facts_in_expr(index, facts);
            scan_record_scalar_facts_in_expr(value, facts);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            scan_record_scalar_facts_in_expr(target, facts);
            scan_record_scalar_facts_in_expr(index, facts);
            scan_record_scalar_facts_in_expr(value, facts);
        }
        P2IrStmt::Method { target, args, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            for arg in args {
                scan_record_scalar_facts_in_expr(arg, facts);
            }
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            scan_record_scalar_facts_in_expr(value, facts);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            for v in values {
                scan_record_scalar_facts_in_expr(&v.value, facts);
            }
        }
        P2IrStmt::Block { body } => scan_record_scalar_facts_in_stmts(body, facts),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            scan_record_scalar_facts_in_expr(condition, facts);
            scan_record_scalar_facts_in_stmts(then_body, facts);
            scan_record_scalar_facts_in_stmts(else_body, facts);
        }
        P2IrStmt::While {
            condition, body, ..
        } => {
            scan_record_scalar_facts_in_expr(condition, facts);
            scan_record_scalar_facts_in_stmts(body, facts);
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            scan_record_scalar_facts_in_expr(condition, facts);
            scan_record_scalar_facts_in_stmts(body, facts);
        }
        P2IrStmt::DoWhile { body, condition } => {
            scan_record_scalar_facts_in_stmts(body, facts);
            scan_record_scalar_facts_in_expr(condition, facts);
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            scan_record_scalar_facts_in_stmts(try_body, facts);
            scan_record_scalar_facts_in_stmts(catch_body, facts);
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

fn scan_record_scalar_facts_in_expr(expr: &P2IrExpr, facts: &mut RecordScalarFacts) {
    match expr {
        // The one allowed occurrence: a `Local` that is the target of a field
        // read. Record the accessed field and skip the bare `Local` (it is not
        // an escape); scan any non-`Local` target (a nested field chain).
        P2IrExpr::Field { target, field } => {
            if let P2IrExpr::Local(l) = target.as_ref() {
                facts
                    .accessed
                    .entry(l.clone())
                    .or_default()
                    .insert(field.clone());
            } else {
                scan_record_scalar_facts_in_expr(target, facts);
            }
        }
        // A bare `Local` reached anywhere else is an escape (returned, passed,
        // stored, aliased, compared). Disqualify it; harmless for non-records.
        P2IrExpr::Local(name) => {
            facts.disqualified.insert(name.clone());
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::Update { .. } => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    scan_record_scalar_facts_in_expr(expr, facts);
                }
            }
        }
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                scan_record_scalar_facts_in_expr(arg, facts);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for f in fields {
                scan_record_scalar_facts_in_expr(&f.value, facts);
            }
        }
        P2IrExpr::StructField { target, index, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            scan_record_scalar_facts_in_expr(index, facts);
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            scan_record_scalar_facts_in_expr(left, facts);
            scan_record_scalar_facts_in_expr(right, facts);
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
            for e in elements {
                scan_record_scalar_facts_in_expr(e, facts);
            }
            if let Some(cap) = capacity_expr {
                scan_record_scalar_facts_in_expr(cap, facts);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                scan_record_scalar_facts_in_expr(cap, facts);
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            scan_record_scalar_facts_in_expr(index, facts);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
        }
        P2IrExpr::Method { target, args, .. } => {
            scan_record_scalar_facts_in_expr(target, facts);
            for arg in args {
                scan_record_scalar_facts_in_expr(arg, facts);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            scan_record_scalar_facts_in_expr(condition, facts);
            scan_record_scalar_facts_in_expr(when_true, facts);
            scan_record_scalar_facts_in_expr(when_false, facts);
        }
        P2IrExpr::Not { value } => scan_record_scalar_facts_in_expr(value, facts),
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                scan_record_scalar_facts_in_expr(capture.expr(), facts);
            }
        }
        P2IrExpr::FnVal { .. } => {}
    }
}

/// For each SoA-eligible local, record the compile-time capacity so the
/// column-base address can be computed from an LLVM constant rather than a
/// runtime header load.  Only `capacity_expr: None` arrays carry a static
/// capacity; the dynamic-capacity case stays on the existing header-load path.
///
/// Phase 1: walk every function body collecting Let-bound StructArray capacities.
/// Phase 2: propagate known capacities through call edges (the same edges that
///          `collect_soa_arrays` used to propagate SoA eligibility).  A callee
///          parameter that receives a SoA local with a known capacity inherits
///          that capacity, so accesses inside the callee also use the constant path.
fn collect_soa_capacities(
    ir: &P2ExecutableIr,
    soa_locals: &HashMap<String, HashSet<String>>,
) -> HashMap<String, HashMap<String, u64>> {
    // Build a function-name → function map for parameter-index lookup.
    let all_functions: HashMap<&str, &P2IrFunction> = std::iter::once(("__entry__", &ir.entry))
        .chain(std::iter::once(ir.entry.name.as_str()).zip(std::iter::once(&ir.entry)))
        .chain(ir.functions.iter().map(|f| (f.name.as_str(), f)))
        .collect();

    // Phase 1: seed from Let-bound StructArray expressions.
    let mut result: HashMap<String, HashMap<String, u64>> = HashMap::new();
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        let Some(soa_set) = soa_locals.get(&func.name) else {
            continue;
        };
        collect_soa_capacities_in_stmts(&func.body, soa_set, &func.name, &mut result);
    }

    // Phase 2: propagate through call edges until stable.
    // For each function with known capacities, find calls where a capacity-known
    // SoA local is passed to a callee, and record the same capacity for the
    // callee's corresponding parameter.
    loop {
        let mut added = false;
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let Some(cap_map) = result.get(&func.name).cloned() else {
                continue;
            };
            if cap_map.is_empty() {
                continue;
            }
            // Walk this function's body collecting (callee, param_idx, local_name)
            // triples where the local_name has a known capacity.
            let mut call_triples: Vec<(String, usize, String)> = Vec::new();
            collect_soa_cap_call_triples(&func.body, &cap_map, &mut call_triples);
            for (callee_name, param_idx, local_name) in call_triples {
                let Some(&cap) = cap_map.get(local_name.as_str()) else {
                    continue;
                };
                if let Some(callee_func) = all_functions.get(callee_name.as_str()) {
                    if let Some(param_name) = callee_func.params.get(param_idx) {
                        let entry = result.entry(callee_name.clone()).or_default();
                        if !entry.contains_key(param_name.as_str()) {
                            entry.insert(param_name.clone(), cap);
                            added = true;
                        }
                    }
                }
            }
        }
        // Phase 2b: propagate through intra-function let-alias chains.
        // `let alias = local(src)` where `src` has a known capacity ⇒ alias inherits it.
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let cap_map = match result.get(&func.name).cloned() {
                Some(m) if !m.is_empty() => m,
                _ => continue,
            };
            let alias_caps = collect_soa_cap_aliases(&func.body, &cap_map);
            if !alias_caps.is_empty() {
                let entry = result.entry(func.name.clone()).or_default();
                for (alias, cap) in alias_caps {
                    if !entry.contains_key(alias.as_str()) {
                        entry.insert(alias, cap);
                        added = true;
                    }
                }
            }
        }

        if !added {
            break;
        }
    }

    result
}

/// Collect compile-time native Map/Set capacities and propagate them across
/// direct helper-call parameter edges. Unlike SoA arrays, every Map/Set
/// allocation has a static capacity: plain `Map`/`Set` use the native default,
/// and `MapWithCapacity`/`SetWithCapacity` carry an explicit power-of-two
/// capacity from the frontend proof.
fn collect_map_capacities(ir: &P2ExecutableIr) -> HashMap<String, HashMap<String, u64>> {
    let all_functions: HashMap<&str, &P2IrFunction> = std::iter::once(("__entry__", &ir.entry))
        .chain(std::iter::once(ir.entry.name.as_str()).zip(std::iter::once(&ir.entry)))
        .chain(ir.functions.iter().map(|f| (f.name.as_str(), f)))
        .collect();

    let mut result: HashMap<String, HashMap<String, u64>> = HashMap::new();
    for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
        collect_map_capacities_in_stmts(&func.body, &func.name, &mut result);
    }

    loop {
        let mut added = false;
        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let cap_map = match result.get(&func.name).cloned() {
                Some(map) if !map.is_empty() => map,
                _ => continue,
            };
            let mut call_triples: Vec<(String, usize, String)> = Vec::new();
            collect_soa_cap_call_triples(&func.body, &cap_map, &mut call_triples);
            for (callee_name, param_idx, local_name) in call_triples {
                let Some(&cap) = cap_map.get(local_name.as_str()) else {
                    continue;
                };
                if let Some(callee_func) = all_functions.get(callee_name.as_str()) {
                    if let Some(param_name) = callee_func.params.get(param_idx) {
                        let entry = result.entry(callee_name.clone()).or_default();
                        if !entry.contains_key(param_name.as_str()) {
                            entry.insert(param_name.clone(), cap);
                            added = true;
                        }
                    }
                }
            }
        }

        for func in ir.functions.iter().chain(std::iter::once(&ir.entry)) {
            let cap_map = match result.get(&func.name).cloned() {
                Some(map) if !map.is_empty() => map,
                _ => continue,
            };
            let alias_caps = collect_soa_cap_aliases(&func.body, &cap_map);
            if !alias_caps.is_empty() {
                let entry = result.entry(func.name.clone()).or_default();
                for (alias, cap) in alias_caps {
                    if !entry.contains_key(alias.as_str()) {
                        entry.insert(alias, cap);
                        added = true;
                    }
                }
            }
        }

        if !added {
            break;
        }
    }

    result
}

fn collect_map_capacities_in_stmts(
    stmts: &[P2IrStmt],
    fn_name: &str,
    result: &mut HashMap<String, HashMap<String, u64>>,
) {
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value: P2IrExpr::Map | P2IrExpr::Set,
            } => {
                result
                    .entry(fn_name.to_owned())
                    .or_default()
                    .insert(name.clone(), NATIVE_MAP_DEFAULT_CAPACITY);
            }
            P2IrStmt::Let {
                name,
                value:
                    P2IrExpr::MapWithCapacity { capacity } | P2IrExpr::SetWithCapacity { capacity },
            } => {
                result
                    .entry(fn_name.to_owned())
                    .or_default()
                    .insert(name.clone(), *capacity);
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                collect_map_capacities_in_stmts(body, fn_name, result);
            }
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_map_capacities_in_stmts(then_body, fn_name, result);
                collect_map_capacities_in_stmts(else_body, fn_name, result);
            }
            _ => {}
        }
    }
}

/// Walk `stmts` and return `(alias_name, capacity)` for every
/// `let alias = local(src)` binding where `src` is in `cap_map`.
fn collect_soa_cap_aliases(
    stmts: &[P2IrStmt],
    cap_map: &HashMap<String, u64>,
) -> Vec<(String, u64)> {
    let mut out = Vec::new();
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value: P2IrExpr::Local(src),
            } => {
                if let Some(&cap) = cap_map.get(src.as_str()) {
                    if !cap_map.contains_key(name.as_str()) {
                        out.push((name.clone(), cap));
                    }
                }
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                out.extend(collect_soa_cap_aliases(body, cap_map));
            }
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                out.extend(collect_soa_cap_aliases(then_body, cap_map));
                out.extend(collect_soa_cap_aliases(else_body, cap_map));
            }
            _ => {}
        }
    }
    out
}

/// Collect `(callee_name, arg_index, local_name)` triples for every call site
/// in `stmts` where the argument at `arg_index` is a `Local` whose name appears
/// in `cap_map` (meaning the caller knows the compile-time capacity for that
/// local).
fn collect_soa_cap_call_triples(
    stmts: &[P2IrStmt],
    cap_map: &HashMap<String, u64>,
    out: &mut Vec<(String, usize, String)>,
) {
    for stmt in stmts {
        collect_soa_cap_call_triples_in_stmt(stmt, cap_map, out);
    }
}

fn collect_soa_cap_call_triples_in_stmt(
    stmt: &P2IrStmt,
    cap_map: &HashMap<String, u64>,
    out: &mut Vec<(String, usize, String)>,
) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Call { callee, args } => {
            for (idx, arg) in args.iter().enumerate() {
                if let P2IrExpr::Local(name) = arg {
                    if cap_map.contains_key(name.as_str()) {
                        out.push((callee.clone(), idx, name.clone()));
                    }
                }
            }
        }
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => {
            collect_soa_cap_call_triples_in_expr(value, cap_map, out);
        }
        P2IrStmt::Block { body }
        | P2IrStmt::While { body, .. }
        | P2IrStmt::ParallelFor { body, .. }
        | P2IrStmt::DoWhile { body, .. } => {
            collect_soa_cap_call_triples(body, cap_map, out);
        }
        P2IrStmt::If {
            then_body,
            else_body,
            ..
        } => {
            collect_soa_cap_call_triples(then_body, cap_map, out);
            collect_soa_cap_call_triples(else_body, cap_map, out);
        }
        _ => {}
    }
}

fn collect_soa_cap_call_triples_in_expr(
    expr: &P2IrExpr,
    cap_map: &HashMap<String, u64>,
    out: &mut Vec<(String, usize, String)>,
) {
    if let P2IrExpr::Call { callee, args } = expr {
        for (idx, arg) in args.iter().enumerate() {
            if let P2IrExpr::Local(name) = arg {
                if cap_map.contains_key(name.as_str()) {
                    out.push((callee.clone(), idx, name.clone()));
                }
            }
        }
    }
}

fn collect_soa_capacities_in_stmts(
    stmts: &[P2IrStmt],
    soa_set: &HashSet<String>,
    fn_name: &str,
    result: &mut HashMap<String, HashMap<String, u64>>,
) {
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value:
                    P2IrExpr::StructArray {
                        capacity,
                        capacity_expr: None,
                        ..
                    },
            } if soa_set.contains(name.as_str()) => {
                if let Some(cap) = capacity {
                    result
                        .entry(fn_name.to_owned())
                        .or_default()
                        .insert(name.clone(), *cap);
                } else {
                    // No explicit capacity: the allocator uses NATIVE_ARRAY_CAPACITY.
                    result
                        .entry(fn_name.to_owned())
                        .or_default()
                        .insert(name.clone(), NATIVE_ARRAY_CAPACITY);
                }
            }
            P2IrStmt::Block { body } => {
                collect_soa_capacities_in_stmts(body, soa_set, fn_name, result);
            }
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_soa_capacities_in_stmts(then_body, soa_set, fn_name, result);
                collect_soa_capacities_in_stmts(else_body, soa_set, fn_name, result);
            }
            P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                collect_soa_capacities_in_stmts(body, soa_set, fn_name, result);
            }
            _ => {}
        }
    }
}

/// Collect the names of all `Let` bindings that directly bind a `StructArray`
/// expression with no dynamic capacity expression.  The SoA allocation intercept
/// only fires for `capacity_expr: None`; arrays with a runtime-computed capacity
/// fall through to the AoS path, so they must not be treated as SoA.
fn collect_struct_array_let_names(stmts: &[P2IrStmt]) -> HashSet<String> {
    let mut names = HashSet::new();
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value:
                    P2IrExpr::StructArray {
                        capacity_expr: None,
                        ..
                    },
            } => {
                names.insert(name.clone());
            }
            P2IrStmt::Block { body } => {
                names.extend(collect_struct_array_let_names(body));
            }
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                names.extend(collect_struct_array_let_names(then_body));
                names.extend(collect_struct_array_let_names(else_body));
            }
            P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                names.extend(collect_struct_array_let_names(body));
            }
            _ => {}
        }
    }
    names
}

/// Remove from `candidates` any names that appear as the target of a
/// `StructIndex` expression (whole-element materialisation).  Recurses fully.
fn remove_struct_index_targets(stmts: &[P2IrStmt], candidates: &mut HashSet<String>) {
    for stmt in stmts {
        remove_struct_index_targets_in_stmt(stmt, candidates);
    }
}

fn remove_struct_index_targets_in_stmt(stmt: &P2IrStmt, candidates: &mut HashSet<String>) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => {
            remove_struct_index_targets_in_expr(value, candidates);
        }
        P2IrStmt::Call { args, .. } => {
            for arg in args {
                remove_struct_index_targets_in_expr(arg, candidates);
            }
        }
        P2IrStmt::AssignField { target, value, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(value, candidates);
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
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(index, candidates);
            remove_struct_index_targets_in_expr(value, candidates);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(index, candidates);
            remove_struct_index_targets_in_expr(value, candidates);
        }
        P2IrStmt::Method { target, args, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            for arg in args {
                remove_struct_index_targets_in_expr(arg, candidates);
            }
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(value, candidates);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            for v in values {
                remove_struct_index_targets_in_expr(&v.value, candidates);
            }
        }
        P2IrStmt::Block { body } => {
            remove_struct_index_targets(body, candidates);
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            remove_struct_index_targets_in_expr(condition, candidates);
            remove_struct_index_targets(then_body, candidates);
            remove_struct_index_targets(else_body, candidates);
        }
        P2IrStmt::While {
            condition, body, ..
        } => {
            remove_struct_index_targets_in_expr(condition, candidates);
            remove_struct_index_targets(body, candidates);
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            remove_struct_index_targets_in_expr(condition, candidates);
            remove_struct_index_targets(body, candidates);
        }
        P2IrStmt::DoWhile { body, condition } => {
            remove_struct_index_targets(body, candidates);
            remove_struct_index_targets_in_expr(condition, candidates);
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            remove_struct_index_targets(try_body, candidates);
            remove_struct_index_targets(catch_body, candidates);
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

fn remove_struct_index_targets_in_expr(expr: &P2IrExpr, candidates: &mut HashSet<String>) {
    match expr {
        // This is the incoherence trigger: a StructIndex on a candidate array
        // means we cannot SoA-layout it.
        P2IrExpr::StructIndex { target, index, .. } => {
            if let P2IrExpr::Local(name) = target.as_ref() {
                candidates.remove(name);
            }
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(index, candidates);
        }
        P2IrExpr::StructField { target, index, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(index, candidates);
        }
        P2IrExpr::Field { target, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            remove_struct_index_targets_in_expr(left, candidates);
            remove_struct_index_targets_in_expr(right, candidates);
        }
        P2IrExpr::Not { value } => {
            remove_struct_index_targets_in_expr(value, candidates);
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            remove_struct_index_targets_in_expr(condition, candidates);
            remove_struct_index_targets_in_expr(when_true, candidates);
            remove_struct_index_targets_in_expr(when_false, candidates);
        }
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                remove_struct_index_targets_in_expr(arg, candidates);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
            for arg in args {
                remove_struct_index_targets_in_expr(arg, candidates);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for f in fields {
                remove_struct_index_targets_in_expr(&f.value, candidates);
            }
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
            for e in elements {
                remove_struct_index_targets_in_expr(e, candidates);
            }
            if let Some(cap) = capacity_expr {
                remove_struct_index_targets_in_expr(cap, candidates);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                remove_struct_index_targets_in_expr(cap, candidates);
            }
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            remove_struct_index_targets_in_expr(target, candidates);
            remove_struct_index_targets_in_expr(index, candidates);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            remove_struct_index_targets_in_expr(target, candidates);
        }
        P2IrExpr::Update { .. }
        | P2IrExpr::Local(_)
        | P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    remove_struct_index_targets_in_expr(expr, candidates);
                }
            }
        }
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                remove_struct_index_targets_in_expr(capture.expr(), candidates);
            }
        }
        P2IrExpr::FnVal { .. } => {}
    }
}

/// Collect names that are let-bound to an existing SoA candidate local
/// (`let alias = local(soa_name)`).  Returns the new alias names to add.
fn collect_let_aliases(stmts: &[P2IrStmt], soa_set: &HashSet<String>) -> Vec<String> {
    let mut aliases = Vec::new();
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let {
                name,
                value: P2IrExpr::Local(src),
            } => {
                if soa_set.contains(src.as_str()) && !soa_set.contains(name.as_str()) {
                    aliases.push(name.clone());
                }
            }
            P2IrStmt::Block { body } => {
                aliases.extend(collect_let_aliases(body, soa_set));
            }
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                aliases.extend(collect_let_aliases(then_body, soa_set));
                aliases.extend(collect_let_aliases(else_body, soa_set));
            }
            P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                aliases.extend(collect_let_aliases(body, soa_set));
            }
            _ => {}
        }
    }
    aliases
}

/// Remove from `candidates` any name that appears as the direct value of a
/// `Return` statement (i.e., the array escapes the function via return).  A
/// caller that receives the return value has no SoA annotation and would use
/// the AoS slot formula, producing an incoherent access.
fn remove_returned_locals(stmts: &[P2IrStmt], candidates: &mut HashSet<String>) {
    for stmt in stmts {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Return {
                value: P2IrExpr::Local(name),
            } => {
                candidates.remove(name);
            }
            P2IrStmt::Block { body } => remove_returned_locals(body, candidates),
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                remove_returned_locals(then_body, candidates);
                remove_returned_locals(else_body, candidates);
            }
            P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => {
                remove_returned_locals(body, candidates);
            }
            _ => {}
        }
    }
}

/// Walk the body and collect `(callee_name, arg_index)` pairs for calls where
/// one of the arguments is a SoA local from `soa_set`.
fn collect_soa_call_edges(stmts: &[P2IrStmt], soa_set: &HashSet<String>) -> Vec<(String, usize)> {
    let mut edges = Vec::new();
    for stmt in stmts {
        collect_soa_call_edges_in_stmt(stmt, soa_set, &mut edges);
    }
    edges
}

fn collect_soa_call_edges_in_stmt(
    stmt: &P2IrStmt,
    soa_set: &HashSet<String>,
    edges: &mut Vec<(String, usize)>,
) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => {
            collect_soa_call_edges_in_expr(value, soa_set, edges);
        }
        P2IrStmt::Call { callee, args } => {
            for (idx, arg) in args.iter().enumerate() {
                if let P2IrExpr::Local(name) = arg {
                    if soa_set.contains(name) {
                        edges.push((callee.clone(), idx));
                    }
                }
                collect_soa_call_edges_in_expr(arg, soa_set, edges);
            }
        }
        P2IrStmt::AssignField { target, value, .. }
        | P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            collect_soa_call_edges_in_expr(value, soa_set, edges);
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
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            collect_soa_call_edges_in_expr(index, soa_set, edges);
            collect_soa_call_edges_in_expr(value, soa_set, edges);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            collect_soa_call_edges_in_expr(index, soa_set, edges);
            collect_soa_call_edges_in_expr(value, soa_set, edges);
        }
        P2IrStmt::Method { target, args, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            for arg in args {
                collect_soa_call_edges_in_expr(arg, soa_set, edges);
            }
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            for v in values {
                collect_soa_call_edges_in_expr(&v.value, soa_set, edges);
            }
        }
        P2IrStmt::Block { body } => {
            for s in body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            collect_soa_call_edges_in_expr(condition, soa_set, edges);
            for s in then_body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
            for s in else_body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            collect_soa_call_edges_in_expr(condition, soa_set, edges);
            for s in body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
        }
        P2IrStmt::DoWhile { body, condition } => {
            for s in body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
            collect_soa_call_edges_in_expr(condition, soa_set, edges);
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            for s in try_body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
            for s in catch_body {
                collect_soa_call_edges_in_stmt(s, soa_set, edges);
            }
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

fn collect_soa_call_edges_in_expr(
    expr: &P2IrExpr,
    soa_set: &HashSet<String>,
    edges: &mut Vec<(String, usize)>,
) {
    match expr {
        P2IrExpr::Call { callee, args } => {
            for (idx, arg) in args.iter().enumerate() {
                if let P2IrExpr::Local(name) = arg {
                    if soa_set.contains(name) {
                        edges.push((callee.clone(), idx));
                    }
                }
                collect_soa_call_edges_in_expr(arg, soa_set, edges);
            }
        }
        P2IrExpr::Intrinsic { args, .. }
        | P2IrExpr::Array { elements: args, .. }
        | P2IrExpr::HyloArray { elements: args, .. } => {
            for arg in args {
                collect_soa_call_edges_in_expr(arg, soa_set, edges);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            for arg in args {
                collect_soa_call_edges_in_expr(arg, soa_set, edges);
            }
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            collect_soa_call_edges_in_expr(left, soa_set, edges);
            collect_soa_call_edges_in_expr(right, soa_set, edges);
        }
        P2IrExpr::Not { value } | P2IrExpr::Field { target: value, .. } => {
            collect_soa_call_edges_in_expr(value, soa_set, edges);
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_soa_call_edges_in_expr(condition, soa_set, edges);
            collect_soa_call_edges_in_expr(when_true, soa_set, edges);
            collect_soa_call_edges_in_expr(when_false, soa_set, edges);
        }
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
            collect_soa_call_edges_in_expr(index, soa_set, edges);
        }
        P2IrExpr::Record { fields, .. } => {
            for f in fields {
                collect_soa_call_edges_in_expr(&f.value, soa_set, edges);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                collect_soa_call_edges_in_expr(cap, soa_set, edges);
            }
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            collect_soa_call_edges_in_expr(target, soa_set, edges);
        }
        P2IrExpr::Update { .. }
        | P2IrExpr::Local(_)
        | P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    collect_soa_call_edges_in_expr(expr, soa_set, edges);
                }
            }
        }
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                collect_soa_call_edges_in_expr(capture.expr(), soa_set, edges);
            }
        }
        P2IrExpr::FnVal { .. } => {}
    }
}

/// Return true if the expression is a local variable marked SoA in the given
/// function's SoA set.
fn is_soa_target(expr: &P2IrExpr, fn_name: &str, tables: &InkwellValueTables) -> bool {
    if let P2IrExpr::Local(name) = expr {
        tables
            .soa_locals
            .get(fn_name)
            .map_or(false, |set| set.contains(name.as_str()))
    } else {
        false
    }
}

/// Return the compile-time capacity for a SoA local, or `None` if the local is
/// not SoA or has a runtime-computed capacity.  When `Some(cap)` is returned
/// the column-base address can be expressed as an LLVM constant instead of a
/// header load + fptoui, which keeps the address chain affine and lets the loop
/// vectorizer inline the trip count.
fn soa_cap_for_target(expr: &P2IrExpr, fn_name: &str, tables: &InkwellValueTables) -> Option<u64> {
    if let P2IrExpr::Local(name) = expr {
        tables
            .soa_capacities
            .get(fn_name)
            .and_then(|m| m.get(name.as_str()))
            .copied()
    } else {
        None
    }
}

fn map_cap_for_target(expr: &P2IrExpr, fn_name: &str, tables: &InkwellValueTables) -> Option<u64> {
    if let P2IrExpr::Local(name) = expr {
        tables
            .map_capacities
            .get(fn_name)
            .and_then(|m| m.get(name.as_str()))
            .copied()
    } else {
        None
    }
}

fn collect_statement_values(statement: &P2IrStmt, tables: &mut InkwellValueTables) {
    match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { value, .. } | P2IrStmt::Assign { value, .. } => {
            collect_expr_values(value, tables);
        }
        P2IrStmt::Call { args, .. } => {
            for arg in args {
                collect_expr_values(arg, tables);
            }
        }
        P2IrStmt::AssignField {
            target,
            field,
            value,
        } => {
            intern_field(tables, field);
            collect_expr_values(target, tables);
            collect_expr_values(value, tables);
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
            collect_expr_values(target, tables);
            collect_expr_values(index, tables);
            collect_expr_values(value, tables);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            field,
            fields,
            value,
        } => {
            intern_field(tables, field);
            collect_expr_values(target, tables);
            collect_expr_values(index, tables);
            collect_expr_values(value, tables);
            for field in fields {
                intern_field(tables, field);
            }
        }
        P2IrStmt::Method {
            target,
            method,
            args,
        } => {
            if *method == P2IrMethod::ContainerDelete {
                tables.has_container_delete = true;
            }
            collect_expr_values(target, tables);
            for arg in args {
                collect_expr_values(arg, tables);
            }
        }
        P2IrStmt::StaticArrayPush { target, value } => {
            collect_expr_values(target, tables);
            collect_expr_values(value, tables);
        }
        P2IrStmt::StructArrayPush {
            target,
            fields,
            value,
        } => {
            collect_expr_values(target, tables);
            for field in fields {
                intern_field(tables, field);
            }
            collect_expr_values(value, tables);
        }
        P2IrStmt::StructArrayPushFields {
            target,
            fields,
            values,
        } => {
            collect_expr_values(target, tables);
            for field in fields {
                intern_field(tables, field);
            }
            for value in values {
                intern_field(tables, &value.name);
                collect_expr_values(&value.value, tables);
            }
        }
        P2IrStmt::Block { body }
        | P2IrStmt::While { body, .. }
        | P2IrStmt::ParallelFor { body, .. }
        | P2IrStmt::DoWhile { body, .. } => {
            for statement in body {
                collect_statement_values(statement, tables);
            }
            match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
                P2IrStmt::While { condition, .. }
                | P2IrStmt::ParallelFor { condition, .. }
                | P2IrStmt::DoWhile { condition, .. } => collect_expr_values(condition, tables),
                _ => {}
            }
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            collect_expr_values(condition, tables);
            for statement in then_body {
                collect_statement_values(statement, tables);
            }
            for statement in else_body {
                collect_statement_values(statement, tables);
            }
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
        P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
            collect_expr_values(value, tables)
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            for statement in try_body {
                collect_statement_values(statement, tables);
            }
            for statement in catch_body {
                collect_statement_values(statement, tables);
            }
        }
    }
}

fn collect_expr_values(expr: &P2IrExpr, tables: &mut InkwellValueTables) {
    match expr {
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    collect_expr_values(expr, tables);
                }
            }
        }
        P2IrExpr::Tag(value) => {
            intern_tag(tables, value);
        }
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                collect_expr_values(arg, tables);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            intern_record_shape(tables, fields);
            for field in fields {
                intern_field(tables, &field.name);
                collect_expr_values(&field.value, tables);
            }
        }
        P2IrExpr::Field { target, field } => {
            intern_field(tables, field);
            collect_expr_values(target, tables);
        }
        P2IrExpr::StructField {
            target,
            index,
            field,
            fields,
        } => {
            intern_field(tables, field);
            collect_expr_values(target, tables);
            collect_expr_values(index, tables);
            for field in fields {
                intern_field(tables, field);
            }
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Index {
            target: left,
            index: right,
        }
        | P2IrExpr::StaticArrayIndex {
            target: left,
            index: right,
        }
        | P2IrExpr::HyloIndex {
            target: left,
            index: right,
        }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            collect_expr_values(left, tables);
            collect_expr_values(right, tables);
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
                collect_expr_values(element, tables);
            }
            if let Some(capacity_expr) = capacity_expr {
                collect_expr_values(capacity_expr, tables);
            }
        }
        P2IrExpr::StructArray {
            fields,
            capacity_expr,
            ..
        } => {
            for field in fields {
                intern_field(tables, field);
            }
            if let Some(capacity_expr) = capacity_expr {
                collect_expr_values(capacity_expr, tables);
            }
        }
        P2IrExpr::StructIndex {
            target,
            index,
            fields,
        } => {
            collect_expr_values(target, tables);
            collect_expr_values(index, tables);
            for field in fields {
                intern_field(tables, field);
            }
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            collect_expr_values(target, tables);
        }
        P2IrExpr::Method {
            target,
            method,
            args,
        } => {
            if *method == P2IrMethod::ContainerDelete {
                tables.has_container_delete = true;
            }
            collect_expr_values(target, tables);
            for arg in args {
                collect_expr_values(arg, tables);
            }
        }
        P2IrExpr::Update { .. } => {}
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_expr_values(condition, tables);
            collect_expr_values(when_true, tables);
            collect_expr_values(when_false, tables);
        }
        P2IrExpr::Not { value } => collect_expr_values(value, tables),
        P2IrExpr::FnVal { name, .. } => {
            tables.function_value_functions.insert(name.clone());
        }
        P2IrExpr::ClosureVal { name, arity, captures, .. } => {
            tables.function_value_functions.insert(name.clone());
            for capture in captures {
                collect_expr_values(capture.expr(), tables);
            }
        }
    }
}

fn requires_wide_record_layout(ir: &P2ExecutableIr, tables: &InkwellValueTables) -> bool {
    if tables.record_shapes.is_empty() {
        return false;
    }
    let mut assigned_fields = HashSet::new();
    for function in &ir.functions {
        collect_assigned_record_fields(&function.body, &mut assigned_fields);
    }
    collect_assigned_record_fields(&ir.entry.body, &mut assigned_fields);
    if assigned_fields.is_empty() {
        return false;
    }
    tables.record_shapes.iter().any(|shape| {
        assigned_fields
            .iter()
            .any(|field| !shape.field_offsets.contains_key(field))
    })
}

fn collect_assigned_record_fields(statements: &[P2IrStmt], out: &mut HashSet<String>) {
    for statement in statements {
        match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::AssignField {
                field,
                target,
                value,
            } => {
                out.insert(field.clone());
                collect_assigned_record_fields_in_expr(target, out);
                collect_assigned_record_fields_in_expr(value, out);
            }
            P2IrStmt::Let { value, .. }
            | P2IrStmt::Assign { value, .. }
            | P2IrStmt::Return { value }
            | P2IrStmt::Throw { value } => collect_assigned_record_fields_in_expr(value, out),
            P2IrStmt::Call { args, .. } | P2IrStmt::Method { args, .. } => {
                for arg in args {
                    collect_assigned_record_fields_in_expr(arg, out);
                }
                if let P2IrStmt::Method { target, .. } = statement {
                    collect_assigned_record_fields_in_expr(target, out);
                }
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
                collect_assigned_record_fields_in_expr(target, out);
                collect_assigned_record_fields_in_expr(index, out);
                collect_assigned_record_fields_in_expr(value, out);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                value,
                ..
            } => {
                collect_assigned_record_fields_in_expr(target, out);
                collect_assigned_record_fields_in_expr(index, out);
                collect_assigned_record_fields_in_expr(value, out);
            }
            P2IrStmt::StaticArrayPush { target, value }
            | P2IrStmt::StructArrayPush { target, value, .. } => {
                collect_assigned_record_fields_in_expr(target, out);
                collect_assigned_record_fields_in_expr(value, out);
            }
            P2IrStmt::StructArrayPushFields { target, values, .. } => {
                collect_assigned_record_fields_in_expr(target, out);
                for value in values {
                    collect_assigned_record_fields_in_expr(&value.value, out);
                }
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => collect_assigned_record_fields(body, out),
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                collect_assigned_record_fields_in_expr(condition, out);
                collect_assigned_record_fields(then_body, out);
                collect_assigned_record_fields(else_body, out);
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_body,
                ..
            } => {
                collect_assigned_record_fields(try_body, out);
                collect_assigned_record_fields(catch_body, out);
            }
            P2IrStmt::Break | P2IrStmt::Continue => {}
        }
    }
}

fn collect_assigned_record_fields_in_expr(expr: &P2IrExpr, out: &mut HashSet<String>) {
    match expr {
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                collect_assigned_record_fields_in_expr(arg, out);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                collect_assigned_record_fields_in_expr(&field.value, out);
            }
        }
        P2IrExpr::Field { target, .. }
        | P2IrExpr::HyloArrayLength { target }
        | P2IrExpr::DynOwnPropertyNames { target, .. }
        | P2IrExpr::Not { value: target } => collect_assigned_record_fields_in_expr(target, out),
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::StructIndex { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            collect_assigned_record_fields_in_expr(target, out);
            collect_assigned_record_fields_in_expr(index, out);
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            collect_assigned_record_fields_in_expr(left, out);
            collect_assigned_record_fields_in_expr(right, out);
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
                collect_assigned_record_fields_in_expr(element, out);
            }
            if let Some(capacity_expr) = capacity_expr {
                collect_assigned_record_fields_in_expr(capacity_expr, out);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(capacity_expr) = capacity_expr {
                collect_assigned_record_fields_in_expr(capacity_expr, out);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_assigned_record_fields_in_expr(target, out);
            for arg in args {
                collect_assigned_record_fields_in_expr(arg, out);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_assigned_record_fields_in_expr(condition, out);
            collect_assigned_record_fields_in_expr(when_true, out);
            collect_assigned_record_fields_in_expr(when_false, out);
        }
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    collect_assigned_record_fields_in_expr(expr, out);
                }
            }
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::Update { .. }
        | P2IrExpr::FnVal { .. } => {}
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                collect_assigned_record_fields_in_expr(capture.expr(), out);
            }
        }
    }
}

fn intern_field(tables: &mut InkwellValueTables, field: &str) {
    let next = tables.field_ids.len() as u64;
    tables.field_ids.entry(field.to_string()).or_insert(next);
}

fn intern_tag(tables: &mut InkwellValueTables, value: &str) {
    let next = tables.tag_ids.len() as u64 + 1;
    tables.tag_ids.entry(value.to_string()).or_insert(next);
}

fn intern_record_shape(tables: &mut InkwellValueTables, fields: &[P2IrRecordField]) -> u64 {
    if fields.is_empty() {
        return 0;
    }
    let shape_fields = fields
        .iter()
        .map(|field| field.name.clone())
        .collect::<Vec<_>>();
    if let Some(id) = tables.record_shape_ids.get(&shape_fields) {
        return *id;
    }
    let id = tables.record_shapes.len() as u64 + 1;
    let field_offsets = shape_fields
        .iter()
        .enumerate()
        .map(|(index, field)| (field.clone(), index as u64 + 1))
        .collect::<HashMap<_, _>>();
    tables.record_shape_ids.insert(shape_fields.clone(), id);
    tables.record_shapes.push(InkwellRecordShape {
        id,
        fields: shape_fields,
        field_offsets,
    });
    id
}

/// Emit DWARF describing where each function came from in the original TypeScript.
///
/// This runs after bodies are lowered, which imposes a hard requirement: LLVM
/// rejects a module where a function carrying a DISubprogram contains an
/// inlinable call with no `!dbg` location. Attaching subprograms alone produces
/// invalid IR and the verifier refuses it outright -- the dynamic-cycle checksum
/// probe caught exactly that. So every instruction in a described function gets
/// a location here, defaulting to the function's own declaration line.
///
/// That default is function-granular, and it is a FLOOR, not the resolution a
/// debugger sees. `P2IrStmt::DebugLine` moves the builder's current location
/// ahead of every statement that carries a span, so instructions built after it
/// attribute to their own source line and stepping advances one TypeScript
/// statement at a time. The default here only covers instructions no statement
/// marker precedes.
fn attach_subprograms<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    ir: &P2ExecutableIr,
    functions: &HashMap<String, FunctionValue<'ctx>>,
) {
    use inkwell::debug_info::{
        AsDIScope, DIFlagsConstants, DWARFEmissionKind, DWARFSourceLanguage,
    };
    use std::path::Path;

    let Some(span) = std::iter::once(&ir.entry)
        .chain(ir.functions.iter())
        .find_map(|function| function.span.as_ref())
    else {
        return;
    };
    let path = Path::new(&span.file);
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(span.file.as_str());
    let directory = path.parent().and_then(|parent| parent.to_str()).unwrap_or("");

    // LLVM drops every debug node unless the module declares the metadata
    // version it speaks; without this the .debug_info section emits empty.
    module.add_basic_value_flag(
        "Debug Info Version",
        inkwell::module::FlagBehavior::Warning,
        context.i32_type().const_int(3, false),
    );

    let (debug, compile_unit) = module.create_debug_info_builder(
        true,
        DWARFSourceLanguage::C,
        filename,
        directory,
        "hylo",
        false,
        "",
        0,
        "",
        DWARFEmissionKind::Full,
        0,
        false,
        false,
        "",
        "",
    );
    let file = debug.create_file(filename, directory);
    let subroutine_type = debug.create_subroutine_type(file, None, &[], DIFlagsConstants::PUBLIC);

    for function in std::iter::once(&ir.entry).chain(ir.functions.iter()) {
        let (Some(function_span), Some(llvm_function)) =
            (function.span.as_ref(), functions.get(&function.name))
        else {
            continue;
        };
        let subprogram = debug.create_function(
            compile_unit.as_debug_info_scope(),
            &function.name,
            None,
            file,
            function_span.line,
            subroutine_type,
            false,
            true,
            function_span.line,
            DIFlagsConstants::PUBLIC,
            false,
        );
        llvm_function.set_subprogram(subprogram);

    }
    debug.finalize();
}

/// After bodies are lowered, any instruction still lacking a location gets its
/// function's declaration line. LLVM rejects a described function containing an
/// inlinable call with no `!dbg`, and instructions built before the first
/// DebugLine marker -- prologue, allocas -- have none.
fn finalize_debug_info<'ctx>(
    context: &'ctx Context,
    _module: &Module<'ctx>,
    ir: &P2ExecutableIr,
    functions: &HashMap<String, FunctionValue<'ctx>>,
) {
    use inkwell::context::AsContextRef;
    use inkwell::debug_info::{AsDIScope, DILocation};
    use inkwell::llvm_sys::debuginfo::LLVMDIBuilderCreateDebugLocation;

    for function in std::iter::once(&ir.entry).chain(ir.functions.iter()) {
        let (Some(function_span), Some(llvm_function)) =
            (function.span.as_ref(), functions.get(&function.name))
        else {
            continue;
        };
        let Some(subprogram) = llvm_function.get_subprogram() else {
            continue;
        };
        let raw = unsafe {
            LLVMDIBuilderCreateDebugLocation(
                context.as_ctx_ref(),
                function_span.line,
                function_span.column,
                subprogram.as_debug_info_scope().as_mut_ptr(),
                std::ptr::null_mut(),
            )
        };
        let fallback: DILocation<'ctx> = unsafe { std::mem::transmute(raw) };
        let mut block = llvm_function.get_first_basic_block();
        while let Some(current) = block {
            let mut instruction = current.get_first_instruction();
            while let Some(value) = instruction {
                if value.get_debug_location().is_none() {
                    value.set_debug_location(Some(fallback));
                }
                instruction = value.get_next_instruction();
            }
            block = current.get_next_basic_block();
        }
    }
}

fn lower_module_functions<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    ir: &P2ExecutableIr,
    value_tables: &InkwellValueTables,
) -> Result<HashMap<String, FunctionValue<'ctx>>, InkwellBackendError> {
    let mut functions = HashMap::new();
    declare_function(
        module,
        f64_type,
        &mut functions,
        &ir.entry,
        &value_tables.integer_functions,
        &value_tables.throwing_functions,
        &value_tables.function_value_functions,
    )?;
    for function in &ir.functions {
        declare_function(
            module,
            f64_type,
            &mut functions,
            function,
            &value_tables.integer_functions,
            &value_tables.throwing_functions,
            &value_tables.function_value_functions,
        )?;
    }
    // Subprograms must exist before any body is lowered: a DILocation carries a
    // scope, and the scope is the enclosing function's subprogram. Attaching them
    // afterwards leaves every in-body location without one.
    attach_subprograms(context, module, ir, &functions);
    for function in &ir.functions {
        lower_ir_function(
            context,
            module,
            builder,
            f64_type,
            &functions,
            value_tables,
            function,
        )?;
    }
    lower_ir_function(
        context,
        module,
        builder,
        f64_type,
        &functions,
        value_tables,
        &ir.entry,
    )?;
    Ok(functions)
}

fn declare_function<'ctx>(
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
    functions: &mut HashMap<String, FunctionValue<'ctx>>,
    function_ir: &P2IrFunction,
    integer_functions: &HashSet<String>,
    throwing_functions: &HashSet<String>,
    function_value_functions: &HashSet<String>,
) -> Result<(), InkwellBackendError> {
    // Integer-pure leaf helpers take and return native i64, so callers pass and
    // receive integers with no f64 round trip. Every other function keeps the
    // uniform f64 ABI.
    let is_function_value = function_value_functions.contains(&function_ir.name);
    let is_integer = integer_functions.contains(&function_ir.name) && !is_function_value;
    let abi_type: BasicMetadataTypeEnum = if is_integer {
        module.get_context().i64_type().into()
    } else {
        f64_type.into()
    };
    let param_types = function_ir
        .params
        .iter()
        .map(|_| abi_type)
        .collect::<Vec<_>>();
    let mut param_types = param_types;
    if is_function_value || throwing_functions.contains(&function_ir.name) {
        let ptr_type = module.get_context().ptr_type(AddressSpace::default());
        param_types.push(ptr_type.into());
        param_types.push(ptr_type.into());
    }
    let fn_type = if is_integer {
        module.get_context().i64_type().fn_type(&param_types, false)
    } else {
        f64_type.fn_type(&param_types, false)
    };
    let function = module.add_function(function_ir.name.as_str(), fn_type, None);
    if function_ir_is_pure_for_metadata(function_ir) {
        apply_readonly_function_attribute(function, module);
    }
    functions.insert(function_ir.name.clone(), function);
    Ok(())
}

fn function_ir_is_pure_for_metadata(function_ir: &P2IrFunction) -> bool {
    function_ir.body.iter().all(statement_is_pure_for_metadata)
}

fn apply_readonly_function_attribute<'ctx>(function: FunctionValue<'ctx>, module: &Module<'ctx>) {
    let context = module.get_context();
    function.add_attribute(
        AttributeLoc::Function,
        context.create_string_attribute("readnone", ""),
    );
    function.add_attribute(
        AttributeLoc::Function,
        context.create_string_attribute("nounwind", ""),
    );
    function.add_attribute(
        AttributeLoc::Function,
        context.create_string_attribute("memory", "none"),
    );
}

fn statement_is_pure_for_metadata(statement: &P2IrStmt) -> bool {
    match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Let { value, .. } => expr_is_pure_for_metadata(value),
        P2IrStmt::Return { value } => expr_is_pure_for_metadata(value),
        P2IrStmt::Assign { .. }
        | P2IrStmt::AssignField { .. }
        | P2IrStmt::AssignIndex { .. }
        | P2IrStmt::StaticAssignIndex { .. }
        | P2IrStmt::StaticAssignIndexNoLength { .. }
        | P2IrStmt::AssignStructField { .. }
        | P2IrStmt::Call { .. }
        | P2IrStmt::Method { .. }
        | P2IrStmt::StaticArrayPush { .. }
        | P2IrStmt::StructArrayPush { .. }
        | P2IrStmt::StructArrayPushFields { .. }
        | P2IrStmt::While { .. }
        | P2IrStmt::ParallelFor { .. }
        | P2IrStmt::DoWhile { .. }
        | P2IrStmt::Break
        | P2IrStmt::Continue
        | P2IrStmt::Throw { .. }
        | P2IrStmt::TryCatch { .. } => false,
        P2IrStmt::Block { body } => body.iter().all(statement_is_pure_for_metadata),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            expr_is_pure_for_metadata(condition)
                && then_body.iter().all(statement_is_pure_for_metadata)
                && else_body.iter().all(statement_is_pure_for_metadata)
        }
    }
}

fn expr_is_pure_for_metadata(expression: &P2IrExpr) -> bool {
    match expression {
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => true,
        P2IrExpr::StringTemplate { parts } => parts.iter().all(|part| {
            if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                expr_is_pure_for_metadata(expr)
            } else {
                true
            }
        }),
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .all(|field| expr_is_pure_for_metadata(&field.value)),
        P2IrExpr::Field { target, .. } => expr_is_pure_for_metadata(target),
        P2IrExpr::StructField { target, index, .. } => {
            expr_is_pure_for_metadata(target) && expr_is_pure_for_metadata(index)
        }
        P2IrExpr::HyloArraySameValue { left, right } | P2IrExpr::PairKey { left, right } => {
            expr_is_pure_for_metadata(left) && expr_is_pure_for_metadata(right)
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            expr_is_pure_for_metadata(target) && expr_is_pure_for_metadata(index)
        }
        P2IrExpr::HyloArrayLength { target } => expr_is_pure_for_metadata(target),
        P2IrExpr::StructIndex { target, index, .. } => {
            expr_is_pure_for_metadata(target) && expr_is_pure_for_metadata(index)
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
            elements.iter().all(expr_is_pure_for_metadata)
                && capacity_expr
                    .as_deref()
                    .map_or(true, expr_is_pure_for_metadata)
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_deref()
            .map_or(true, expr_is_pure_for_metadata),
        P2IrExpr::Intrinsic { intrinsic, args } => {
            intrinsic_is_pure_for_metadata(*intrinsic) && args.iter().all(expr_is_pure_for_metadata)
        }
        P2IrExpr::DynOwnPropertyNames { .. }
        | P2IrExpr::Call { .. }
        | P2IrExpr::Method { .. }
        | P2IrExpr::Update { .. } => false,
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_is_pure_for_metadata(condition)
                && expr_is_pure_for_metadata(when_true)
                && expr_is_pure_for_metadata(when_false)
        }
        P2IrExpr::Logical { left, right, .. } | P2IrExpr::Binary { left, right, .. } => {
            expr_is_pure_for_metadata(left) && expr_is_pure_for_metadata(right)
        }
        P2IrExpr::Not { value } => expr_is_pure_for_metadata(value),
        P2IrExpr::ClosureVal { .. } => false,
        P2IrExpr::FnVal { .. } => false,
    }
}

fn intrinsic_is_pure_for_metadata(intrinsic: P2IrIntrinsic) -> bool {
    matches!(
        intrinsic,
        P2IrIntrinsic::MathFround
            | P2IrIntrinsic::MathImul
            | P2IrIntrinsic::MathSign
            | P2IrIntrinsic::NumberIsNan
            | P2IrIntrinsic::GlobalIsNan
    )
}

fn lower_ir_function<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    function_ir: &P2IrFunction,
) -> Result<(), InkwellBackendError> {
    let function = *functions.get(&function_ir.name).ok_or_else(|| {
        InkwellBackendError::Target(format!("missing function `{}`", function_ir.name))
    })?;
    // The builder's debug location survives across functions. Left set, the first
    // instructions of this body inherit the previous function's scope, and LLVM
    // rejects that: "!dbg attachment points at wrong subprogram". Clear it here;
    // the first DebugLine marker sets this function's own scope, and anything
    // built before it is filled by the fallback pass.
    builder.unset_current_debug_location();
    let entry = context.append_basic_block(function, "entry");
    builder.position_at_end(entry);

    let is_integer = value_tables.integer_functions.contains(&function_ir.name);
    let integer_scalars = value_tables.integer_scalars.get(function_ir.name.as_str());
    let i64_type = context.i64_type();
    let mut locals = HashMap::new();
    // Integer-pure functions arrive with i64 params: store each into an i64 shadow
    // (in `int_ivs`) — its carried representation — with no f64 slot.
    // Non-integer-ABI functions can still carry a proven integer parameter inside
    // the body. Those parameters arrive as f64, so keep the normal f64 slot and
    // seed a synchronized i64 shadow for the integer lane.
    let mut param_ivs: HashMap<String, PointerValue<'ctx>> = HashMap::new();
    for (index, param_name) in function_ir.params.iter().enumerate() {
        let param = function.get_nth_param(index as u32).ok_or_else(|| {
            InkwellBackendError::Target(format!(
                "missing parameter `{param_name}` on `{}`",
                function_ir.name
            ))
        })?;
        if is_integer {
            let value = param.into_int_value();
            let shadow = builder.build_alloca(i64_type, param_name.as_str())?;
            builder.build_store(shadow, value)?;
            param_ivs.insert(param_name.clone(), shadow);
        } else {
            let value = param.into_float_value();
            let slot = builder.build_alloca(f64_type, param_name.as_str())?;
            builder.build_store(slot, value)?;
            locals.insert(param_name.clone(), slot);
            if integer_scalars.map_or(false, |s| s.contains(param_name.as_str())) {
                let shadow = builder.build_alloca(i64_type, &format!("{param_name}.int"))?;
                let int_value =
                    builder.build_float_to_signed_int(value, i64_type, "param_int_in")?;
                builder.build_store(shadow, int_value)?;
                param_ivs.insert(param_name.clone(), shadow);
            }
        }
    }
    let exception_return_target = if value_tables
        .throwing_functions
        .contains(function_ir.name.as_str())
        || value_tables
            .function_value_functions
            .contains(function_ir.name.as_str())
    {
        let status = function
            .get_nth_param(function_ir.params.len() as u32)
            .ok_or_else(|| {
                InkwellBackendError::Target(format!(
                    "missing exception status parameter on `{}`",
                    function_ir.name
                ))
            })?
            .into_pointer_value();
        let payload = function
            .get_nth_param(function_ir.params.len() as u32 + 1)
            .ok_or_else(|| {
                InkwellBackendError::Target(format!(
                    "missing exception payload parameter on `{}`",
                    function_ir.name
                ))
            })?
            .into_pointer_value();
        Some(ExceptionReturnTarget { status, payload })
    } else {
        None
    };
    // Every function with the hidden completion ABI gets one ambient native
    // exception target. Dynamic abstract operations branch here when they are
    // not enclosed by a source-level try/catch; the block writes the caller's
    // status/payload pair and returns the ordinary scalar placeholder.
    let exception_return_block = exception_return_target
        .map(|_| context.append_basic_block(function, "function.throw.return"));
    let ambient_exception_target = match (exception_return_target, exception_return_block) {
        (Some(target), Some(catch_block)) => Some(ExceptionTarget {
            catch_block,
            payload: target.payload,
        }),
        _ => None,
    };
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        &function_ir.body,
        &mut locals,
        None,
        None,
        ambient_exception_target,
        &param_ivs,
        None,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        if is_integer {
            builder.build_return(Some(&i64_type.const_zero()))?;
        } else {
            builder.build_return(Some(&f64_type.const_zero()))?;
        }
    }
    if let (Some(target), Some(return_block)) = (exception_return_target, exception_return_block) {
        builder.position_at_end(return_block);
        builder.build_store(target.status, context.bool_type().const_int(1, false))?;
        if is_integer {
            builder.build_return(Some(&i64_type.const_zero()))?;
        } else {
            builder.build_return(Some(&f64_type.const_zero()))?;
        }
    }
    Ok(())
}

fn lower_main_function<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    entry_name: &str,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    uses_dynamic_runtime: bool,
) -> Result<(), InkwellBackendError> {
    let i32_type = context.i32_type();
    let i64_type = context.i64_type();
    let ptr_type = context.ptr_type(AddressSpace::default());
    let fn_type = i32_type.fn_type(&[], false);
    let function = module.add_function("hylo_native_main", fn_type, None);
    let block = context.append_basic_block(function, "entry");
    builder.position_at_end(block);
    let entry = functions
        .get(entry_name)
        .copied()
        .or_else(|| module.get_function(entry_name))
        .ok_or_else(|| {
            InkwellBackendError::Target(format!("missing entry function `{entry_name}`"))
        })?;
    let repeat_slot = builder.build_alloca(i64_type, "repeat")?;
    let index_slot = builder.build_alloca(i64_type, "repeat_index")?;
    let result_slot = builder.build_alloca(i64_type, "last_result")?;
    builder.build_store(repeat_slot, i64_type.const_int(1, false))?;
    builder.build_store(index_slot, i64_type.const_zero())?;
    builder.build_store(result_slot, i64_type.const_zero())?;
    let arena = allocate_bridge_arena(context, module, builder, f64_type)?;
    builder.build_store(
        native_arena_pointer_global(context, module).as_pointer_value(),
        arena,
    )?;

    let getenv = module.get_function("getenv").unwrap_or_else(|| {
        module.add_function("getenv", ptr_type.fn_type(&[ptr_type.into()], false), None)
    });
    let atoll = module.get_function("atoll").unwrap_or_else(|| {
        module.add_function("atoll", i64_type.fn_type(&[ptr_type.into()], false), None)
    });
    let repeat_name = builder.build_global_string_ptr("HYLO_NATIVE_REPEAT", "repeat_env_name")?;
    let repeat_value = builder
        .build_call(
            getenv,
            &[repeat_name.as_pointer_value().into()],
            "repeat_env",
        )?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("getenv returned void".to_string()))?
        .into_pointer_value();
    let parse_repeat_block = context.append_basic_block(function, "repeat.parse");
    let repeat_ready_block = context.append_basic_block(function, "repeat.ready");
    let has_repeat = builder.build_is_not_null(repeat_value, "has_repeat")?;
    builder.build_conditional_branch(has_repeat, parse_repeat_block, repeat_ready_block)?;

    builder.position_at_end(parse_repeat_block);
    let parsed_repeat = builder
        .build_call(atoll, &[repeat_value.into()], "repeat_parsed")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("atoll returned void".to_string()))?
        .into_int_value();
    let positive_repeat = builder.build_int_compare(
        inkwell::IntPredicate::SGT,
        parsed_repeat,
        i64_type.const_zero(),
        "repeat_positive",
    )?;
    let normalized_repeat = builder
        .build_select(
            positive_repeat,
            parsed_repeat,
            i64_type.const_int(1, false),
            "repeat_normalized",
        )?
        .into_int_value();
    builder.build_store(repeat_slot, normalized_repeat)?;
    builder.build_unconditional_branch(repeat_ready_block)?;

    builder.position_at_end(repeat_ready_block);
    let loop_condition = context.append_basic_block(function, "repeat.condition");
    let loop_body = context.append_basic_block(function, "repeat.body");
    let after_loop = context.append_basic_block(function, "repeat.after");
    builder.build_unconditional_branch(loop_condition)?;

    builder.position_at_end(loop_condition);
    let index = builder
        .build_load(i64_type, index_slot, "repeat_index_load")?
        .into_int_value();
    let repeat = builder
        .build_load(i64_type, repeat_slot, "repeat_load")?
        .into_int_value();
    let should_run = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        index,
        repeat,
        "repeat_should_run",
    )?;
    builder.build_conditional_branch(should_run, loop_body, after_loop)?;

    builder.position_at_end(loop_body);
    builder.build_store(
        native_arena_offset_global(context, module).as_pointer_value(),
        i64_type.const_zero(),
    )?;
    if value_tables.diagnostics {
        reset_native_allocation_counters(context, module, builder)?;
    }
    // Reset all string-map state so repeat iterations start clean.
    {
        let reset_all_fn = module
            .get_function("hylo_smap_reset_all")
            .unwrap_or_else(|| {
                let void_type = context.void_type();
                module.add_function("hylo_smap_reset_all", void_type.fn_type(&[], false), None)
            });
        builder.build_call(reset_all_fn, &[], "smap_reset_all")?;
    }
    seed_runtime_tags(context, module, builder, value_tables)?;
    // A statically proven module must not pay for, or even reference, the
    // dynamic runtime. Dynamic modules reset their ordinary-object state
    // between repeat iterations so every run starts from the same heap.
    if uses_dynamic_runtime {
        let dyn_reset_fn = module
            .get_function("hylo_dyn_reset_all")
            .unwrap_or_else(|| {
                let void_type = context.void_type();
                module.add_function("hylo_dyn_reset_all", void_type.fn_type(&[], false), None)
            });
        builder.build_call(dyn_reset_fn, &[], "dyn_reset_all")?;
        let closure_reset_fn = declare_dyn_closure_reset_all(context, module);
        builder.build_call(closure_reset_fn, &[], "dyn_closure_reset_all")?;
    }
    let value = builder
        .build_call(entry, &[], "entry_result")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("entry function returned void".to_string()))?
        .into_float_value();
    let result = builder.build_float_to_signed_int(value, i64_type, "print_result")?;
    builder.build_store(result_slot, result)?;
    let next_index = builder.build_int_add(index, i64_type.const_int(1, false), "repeat_next")?;
    builder.build_store(index_slot, next_index)?;
    builder.build_unconditional_branch(loop_condition)?;

    builder.position_at_end(after_loop);
    let result = builder
        .build_load(i64_type, result_slot, "last_result_load")?
        .into_int_value();
    let printf = module.get_function("printf").unwrap_or_else(|| {
        module.add_function("printf", i32_type.fn_type(&[ptr_type.into()], true), None)
    });
    let format = builder.build_global_string_ptr("%lld\n", "result_format")?;
    builder.build_call(
        printf,
        &[format.as_pointer_value().into(), result.into()],
        "printf_result",
    )?;
    if !value_tables.diagnostics {
        builder.build_return(Some(&i32_type.const_zero()))?;
        return Ok(());
    }
    let arena_used = builder
        .build_load(
            i64_type,
            native_arena_offset_global(context, module).as_pointer_value(),
            "native_arena_used",
        )?
        .into_int_value();
    let arena_used_bytes = builder.build_int_mul(
        arena_used,
        i64_type.const_int(8, false),
        "native_arena_used_bytes",
    )?;
    let arena_format = builder.build_global_string_ptr(
        "native-arena used-slots=%llu used-bytes=%llu capacity-slots=%llu capacity-bytes=%llu\n",
        "arena_format",
    )?;
    builder.build_call(
        printf,
        &[
            arena_format.as_pointer_value().into(),
            arena_used.into(),
            arena_used_bytes.into(),
            i64_type.const_int(NATIVE_ARENA_SLOTS, false).into(),
            i64_type.const_int(NATIVE_ARENA_SLOTS * 8, false).into(),
        ],
        "printf_arena",
    )?;
    let allocation_format = builder.build_global_string_ptr(
        "native-allocation record-count=%llu record-slots=%llu array-count=%llu array-slots=%llu map-count=%llu map-slots=%llu\n",
        "allocation_format",
    )?;
    builder.build_call(
        printf,
        &[
            allocation_format.as_pointer_value().into(),
            load_native_allocation_counter(context, module, builder, "record_count")?.into(),
            load_native_allocation_counter(context, module, builder, "record_slots")?.into(),
            load_native_allocation_counter(context, module, builder, "array_count")?.into(),
            load_native_allocation_counter(context, module, builder, "array_slots")?.into(),
            load_native_allocation_counter(context, module, builder, "map_count")?.into(),
            load_native_allocation_counter(context, module, builder, "map_slots")?.into(),
        ],
        "printf_allocation",
    )?;
    let occupancy_format = builder.build_global_string_ptr(
        "native-occupancy array-peak-length=%llu map-peak-entries=%llu\n",
        "occupancy_format",
    )?;
    builder.build_call(
        printf,
        &[
            occupancy_format.as_pointer_value().into(),
            load_native_allocation_counter(context, module, builder, "array_peak_length")?.into(),
            load_native_allocation_counter(context, module, builder, "map_peak_entries")?.into(),
        ],
        "printf_occupancy",
    )?;
    let capacity_format = builder.build_global_string_ptr(
        "native-capacity array-capacity=%llu array-peak-capacity=%llu array-overflows=%llu map-capacity=%llu map-overflows=%llu\n",
        "capacity_format",
    )?;
    builder.build_call(
        printf,
        &[
            capacity_format.as_pointer_value().into(),
            load_native_allocation_counter(context, module, builder, "array_capacity")?.into(),
            load_native_allocation_counter(context, module, builder, "array_capacity")?.into(),
            load_native_allocation_counter(context, module, builder, "array_overflow_count")?
                .into(),
            load_native_allocation_counter(context, module, builder, "map_capacity")?.into(),
            load_native_allocation_counter(context, module, builder, "map_overflow_count")?.into(),
        ],
        "printf_capacity",
    )?;
    let map_get_calls = load_native_allocation_counter(context, module, builder, "map_get_calls")?;
    let map_get_found = load_native_allocation_counter(context, module, builder, "map_get_found")?;
    let map_get_misses = builder.build_int_sub(map_get_calls, map_get_found, "map_get_misses")?;
    let map_lookup_format = builder.build_global_string_ptr(
        "native-map-lookup calls=%llu probes=%llu found=%llu misses=%llu\n",
        "map_lookup_format",
    )?;
    builder.build_call(
        printf,
        &[
            map_lookup_format.as_pointer_value().into(),
            map_get_calls.into(),
            load_native_allocation_counter(context, module, builder, "map_get_probes")?.into(),
            map_get_found.into(),
            map_get_misses.into(),
        ],
        "printf_map_lookup",
    )?;
    builder.build_return(Some(&i32_type.const_zero()))?;
    Ok(())
}

/// A conservative whole-module check used to keep the static main loop free
/// of dynamic-runtime calls.  False is a proof that no P2 dynamic operation is
/// present; true merely keeps the reset, which is harmless for dynamic code.
fn ir_uses_dynamic_runtime(ir: &P2ExecutableIr) -> bool {
    function_uses_dynamic_runtime(&ir.entry)
        || ir.functions.iter().any(function_uses_dynamic_runtime)
}

fn function_uses_dynamic_runtime(function: &P2IrFunction) -> bool {
    statements_use_dynamic_runtime(&function.body)
}

fn statements_use_dynamic_runtime(statements: &[P2IrStmt]) -> bool {
    statements.iter().any(|statement| match statement {
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => expr_uses_dynamic_runtime(value),
        P2IrStmt::Call { args, .. } => args.iter().any(expr_uses_dynamic_runtime),
        P2IrStmt::AssignField { target, value, .. } => {
            expr_uses_dynamic_runtime(target) || expr_uses_dynamic_runtime(value)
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
        }
        | P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            expr_uses_dynamic_runtime(target)
                || expr_uses_dynamic_runtime(index)
                || expr_uses_dynamic_runtime(value)
        }
        P2IrStmt::Method { target, args, .. } => {
            expr_uses_dynamic_runtime(target) || args.iter().any(expr_uses_dynamic_runtime)
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            expr_uses_dynamic_runtime(target) || expr_uses_dynamic_runtime(value)
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            expr_uses_dynamic_runtime(target)
                || values
                    .iter()
                    .any(|field| expr_uses_dynamic_runtime(&field.value))
        }
        P2IrStmt::Block { body } => statements_use_dynamic_runtime(body),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            expr_uses_dynamic_runtime(condition)
                || statements_use_dynamic_runtime(then_body)
                || statements_use_dynamic_runtime(else_body)
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::DoWhile {
            body, condition, ..
        } => expr_uses_dynamic_runtime(condition) || statements_use_dynamic_runtime(body),
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => expr_uses_dynamic_runtime(condition) || statements_use_dynamic_runtime(body),
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => statements_use_dynamic_runtime(try_body) || statements_use_dynamic_runtime(catch_body),
        P2IrStmt::Break | P2IrStmt::Continue => false,
    })
}

fn expr_uses_dynamic_runtime(expr: &P2IrExpr) -> bool {
    match expr {
        P2IrExpr::Intrinsic { intrinsic, args } => {
            is_dynamic_runtime_intrinsic(*intrinsic) || args.iter().any(expr_uses_dynamic_runtime)
        }
        P2IrExpr::DynOwnPropertyNames { .. } => true,
        P2IrExpr::Call { args, .. } => args.iter().any(expr_uses_dynamic_runtime),
        P2IrExpr::Method { target, args, .. } => {
            expr_uses_dynamic_runtime(target) || args.iter().any(expr_uses_dynamic_runtime)
        }
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .any(|field| expr_uses_dynamic_runtime(&field.value)),
        P2IrExpr::Field { target, .. }
        | P2IrExpr::HyloArrayLength { target }
        | P2IrExpr::Not { value: target } => expr_uses_dynamic_runtime(target),
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            expr_uses_dynamic_runtime(target) || expr_uses_dynamic_runtime(index)
        }
        P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::PairKey { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            expr_uses_dynamic_runtime(left) || expr_uses_dynamic_runtime(right)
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
            elements.iter().any(expr_uses_dynamic_runtime)
                || capacity_expr
                    .as_deref()
                    .is_some_and(expr_uses_dynamic_runtime)
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_deref()
            .is_some_and(expr_uses_dynamic_runtime),
        P2IrExpr::ClosureVal { .. } => true,
        P2IrExpr::StringTemplate { parts } => parts.iter().any(|part| match part {
            StringTemplatePart::Literal(_) => false,
            StringTemplatePart::Number(value) => expr_uses_dynamic_runtime(value),
        }),
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_uses_dynamic_runtime(condition)
                || expr_uses_dynamic_runtime(when_true)
                || expr_uses_dynamic_runtime(when_false)
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::Update { .. } => false,
        P2IrExpr::FnVal { .. } => true,
    }
}

fn is_dynamic_runtime_intrinsic(intrinsic: P2IrIntrinsic) -> bool {
    matches!(
        intrinsic,
        P2IrIntrinsic::DynObjCreate
            | P2IrIntrinsic::DynObjCreateWithProto
            | P2IrIntrinsic::DynGet
            | P2IrIntrinsic::DynSlot
            | P2IrIntrinsic::DynSlotGet
            | P2IrIntrinsic::DynSlotSet
            | P2IrIntrinsic::DynGetValue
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
            | P2IrIntrinsic::DynPrivateDefineAccessor
            | P2IrIntrinsic::DynHasOwnValue
            | P2IrIntrinsic::DynDeleteValue
            | P2IrIntrinsic::DynGetOwnPropertyDescriptorValue
            | P2IrIntrinsic::DynReceiverHandle
            | P2IrIntrinsic::DynPrivateHas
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
            | P2IrIntrinsic::DynCallFn
            | P2IrIntrinsic::DynCallHylo
            | P2IrIntrinsic::DynEnvGet
            | P2IrIntrinsic::DynEnvGetNumber
            | P2IrIntrinsic::DynEnvSet
            | P2IrIntrinsic::DynStrictEq
            | P2IrIntrinsic::DynStrictNe
            | P2IrIntrinsic::DynSameValue
    )
}

/// P2 tag literals are compile-time intern IDs for fast native key comparison.
/// Seed the runtime's byte table in that same ID order before each execution so
/// abstract operations such as ToNumber can recover the original string bytes.
fn seed_runtime_tags<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    value_tables: &InkwellValueTables,
) -> Result<(), InkwellBackendError> {
    if value_tables.tag_ids.is_empty() {
        return Ok(());
    }
    let i64_type = context.i64_type();
    let ptr_type = context.ptr_type(AddressSpace::default());
    let intern_fn = module.get_function("hylo_str_intern").unwrap_or_else(|| {
        module.add_function(
            "hylo_str_intern",
            i64_type.fn_type(&[ptr_type.into(), i64_type.into()], false),
            None,
        )
    });
    let mut tags = value_tables.tag_ids.iter().collect::<Vec<_>>();
    tags.sort_unstable_by_key(|(_, id)| **id);
    for (value, id) in tags {
        let literal = builder.build_global_string_ptr(value, &format!("tag_literal_{id}"))?;
        builder.build_call(
            intern_fn,
            &[
                literal.as_pointer_value().into(),
                i64_type.const_int(value.len() as u64, false).into(),
            ],
            &format!("intern_tag_{id}"),
        )?;
    }
    Ok(())
}

fn lower_statements<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    statements: &[P2IrStmt],
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    break_target: Option<BasicBlock<'ctx>>,
    continue_target: Option<BasicBlock<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    // Clone the incoming int_ivs so we can extend it within this scope as
    // we encounter Let statements that copy proven integer IVs.  Each nested
    // call to lower_statements starts fresh from the caller's snapshot, which
    // is correct: scopes cannot see bindings introduced in sibling scopes.
    let mut local_ivs: HashMap<String, PointerValue<'ctx>> = int_ivs.clone();
    let static_index_shadow_locals = collect_static_index_shadow_locals(statements);
    for statement in statements {
        if current_block_is_terminated(builder) {
            break;
        }
        match statement {
        // Metadata only: no instruction, no operand, no local.
            // Move the builder's current debug location. Instructions built
            // after this attribute to this source line, which is what a
            // debugger steps through. No instruction is emitted, so generated
            // code is unchanged and the S1 byte-identical contract holds.
            P2IrStmt::DebugLine { line, column } => {
                if let Some(subprogram) = builder
                    .get_insert_block()
                    .and_then(|block| block.get_parent())
                    .and_then(|function| function.get_subprogram())
                {
                    use inkwell::context::AsContextRef;
                    use inkwell::debug_info::{AsDIScope, DILocation};
                    use inkwell::llvm_sys::debuginfo::LLVMDIBuilderCreateDebugLocation;
                    let raw = unsafe {
                        LLVMDIBuilderCreateDebugLocation(
                            context.as_ctx_ref(),
                            *line,
                            *column,
                            subprogram.as_debug_info_scope().as_mut_ptr(),
                            std::ptr::null_mut(),
                        )
                    };
                    let location: DILocation<'ctx> = unsafe { std::mem::transmute(raw) };
                    builder.set_current_debug_location(location);
                }
            }
            P2IrStmt::Let { name, value } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                // Integer-carried scalar: lower the rhs in integer mode and store
                // it as a native i64 in the shadow map. No f64 slot is created;
                // f64-context reads convert from the shadow on demand.
                if value_tables
                    .integer_scalars
                    .get(fn_name)
                    .map_or(false, |s| s.contains(name.as_str()))
                {
                    let v = lower_int_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        value,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    // A `let` is a fresh declaration: always allocate new shadow and
                    // slot, shadowing any same-named binding from an outer scope.
                    // (Reusing the outer alloca would stomp the outer scope's value.)
                    let shadow = builder.build_alloca(context.i64_type(), name.as_str())?;
                    local_ivs.insert(name.clone(), shadow);
                    builder.build_store(shadow, v)?;
                    // f64 safety-net slot, kept in sync: any access path that does
                    // not route through the shadow (e.g. a reflective or capture
                    // path) still finds the local. LLVM eliminates it when every
                    // read goes through the i64 shadow.
                    let slot = builder.build_alloca(f64_type, name.as_str())?;
                    locals.insert(name.clone(), slot);
                    let f = builder.build_signed_int_to_float(v, f64_type, name.as_str())?;
                    builder.build_store(slot, f)?;
                    continue;
                }
                // SIMD-vector intercept (C7): a marked record is built as a packed
                // `<lanes x double>` vector in a vector-typed alloca, not a heap
                // record; component reads extractelement. Takes priority over
                // scalarization (the frontend routes SIMD records off that path).
                if let P2IrExpr::Record {
                    fields,
                    simd: Some(_),
                } = value
                {
                    if let Some(info) = value_tables
                        .simd_records
                        .get(fn_name)
                        .and_then(|m| m.get(name))
                    {
                        let lanes = info.fields.len() as u32;
                        let is_f32 = info.precision() == SimdPrecision::F32;
                        // f32 packs to `<N x float>` (.4s); f64 to `<N x double>` (.2d).
                        let vec_ty = if is_f32 {
                            context.f32_type().vec_type(lanes)
                        } else {
                            f64_type.vec_type(lanes)
                        };
                        // Packed component-wise op (C8): if every lane is the
                        // same add/sub/mul over two same-precision SIMD vectors
                        // (or a vector and a safe constant vector), emit one
                        // vector op instead of N scalar lane ops.
                        let simd_map = value_tables
                            .simd_records
                            .get(fn_name)
                            .expect("fn has simd records");
                        if let Some(packed) = match_simd_packed_binary(
                            fields,
                            &info.fields,
                            simd_map,
                            info.precision(),
                        ) {
                            let left_slot = *locals.get(&packed.left).ok_or_else(|| {
                                InkwellBackendError::MissingLocal(packed.left.clone())
                            })?;
                            let left_vec = builder
                                .build_load(vec_ty, left_slot, "simd_lhs")?
                                .into_vector_value();
                            let right_vec = match &packed.rhs {
                                SimdPackedRhs::Vector(rb) => {
                                    let rs = *locals.get(rb).ok_or_else(|| {
                                        InkwellBackendError::MissingLocal(rb.clone())
                                    })?;
                                    builder
                                        .build_load(vec_ty, rs, "simd_rhs")?
                                        .into_vector_value()
                                }
                                SimdPackedRhs::Constants(ks) => {
                                    let mut v = vec_ty.get_undef();
                                    for (lane, k) in ks.iter().enumerate() {
                                        let constant = if is_f32 {
                                            context.f32_type().const_float(*k)
                                        } else {
                                            f64_type.const_float(*k)
                                        };
                                        v = builder.build_insert_element(
                                            v,
                                            constant,
                                            context.i32_type().const_int(lane as u64, false),
                                            "simd_const_lane",
                                        )?;
                                    }
                                    v
                                }
                            };
                            let result = match packed.op {
                                P2IrBinaryOp::Add => {
                                    builder.build_float_add(left_vec, right_vec, "simd_vadd")?
                                }
                                P2IrBinaryOp::Sub => {
                                    builder.build_float_sub(left_vec, right_vec, "simd_vsub")?
                                }
                                P2IrBinaryOp::Mul => {
                                    builder.build_float_mul(left_vec, right_vec, "simd_vmul")?
                                }
                                _ => unreachable!("matcher admits only add/sub/mul"),
                            };
                            let slot = build_entry_alloca(builder, function, vec_ty, name)?;
                            builder.build_store(slot, result)?;
                            locals.insert(name.clone(), slot);
                            continue;
                        }
                        let mut current = vec_ty.get_undef();
                        for (lane, field) in fields.iter().enumerate() {
                            let field_value = lower_expr(
                                context,
                                module,
                                builder,
                                f64_type,
                                function,
                                &field.value,
                                locals,
                                functions,
                                value_tables,
                                &local_ivs,
                                worker_arena,
                                exception_target,
                            )?;
                            // Native IR values are f64; truncate each lane to float
                            // for an f32 vector. This single rounding per store is
                            // what the Math.fround golden mirrors.
                            let lane_value = if is_f32 {
                                builder.build_float_trunc(
                                    field_value,
                                    context.f32_type(),
                                    "simd_f32_lane",
                                )?
                            } else {
                                field_value
                            };
                            current = builder.build_insert_element(
                                current,
                                lane_value,
                                context.i32_type().const_int(lane as u64, false),
                                "simd_init",
                            )?;
                        }
                        let slot = build_entry_alloca(builder, function, vec_ty, name)?;
                        builder.build_store(slot, current)?;
                        locals.insert(name.clone(), slot);
                        continue;
                    }
                }
                // Aggregate scalarization intercept: a proven non-escaping record
                // is lowered to one stack alloca per field (which LLVM mem2reg
                // promotes to an SSA register) instead of a heap record. No slot
                // for a record handle is created — every use of this local is a
                // field read/write that resolves to its field alloca.
                if let P2IrExpr::Record { fields, .. } = value {
                    if is_scalarized_record(fn_name, name, value_tables) {
                        for field in fields {
                            let field_value = lower_expr(
                                context,
                                module,
                                builder,
                                f64_type,
                                function,
                                &field.value,
                                locals,
                                functions,
                                value_tables,
                                &local_ivs,
                                worker_arena,
                                exception_target,
                            )?;
                            let field_slot = builder
                                .build_alloca(f64_type, &format!("{name}.{}", field.name))?;
                            builder.build_store(field_slot, field_value)?;
                            locals.insert(scalar_field_key(name, &field.name), field_slot);
                        }
                        continue;
                    }
                }
                let slot = builder.build_alloca(f64_type, name.as_str())?;
                // Stash the original P2IrExpr before `value` is shadowed by the
                // computed FloatValue below.  We need it for IV copy propagation.
                let value_expr: &P2IrExpr = value;
                // SoA allocation intercept: when the local is SoA-eligible and
                // the value is a StructArray expression, allocate the SoA layout
                // directly rather than going through the default AoS lower_expr path.
                let value = if let P2IrExpr::StructArray {
                    fields,
                    capacity,
                    capacity_expr: None,
                } = value
                {
                    let is_soa = value_tables
                        .soa_locals
                        .get(fn_name)
                        .map_or(false, |s| s.contains(name.as_str()));
                    if is_soa {
                        let cap = capacity.unwrap_or(NATIVE_ARRAY_CAPACITY);
                        allocate_soa_struct_array(
                            context,
                            module,
                            builder,
                            f64_type,
                            cap,
                            fields.len() as u64,
                        )?
                    } else {
                        lower_expr(
                            context,
                            module,
                            builder,
                            f64_type,
                            function,
                            value,
                            locals,
                            functions,
                            value_tables,
                            &local_ivs,
                            worker_arena,
                            exception_target,
                        )?
                    }
                } else {
                    lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        value,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?
                };
                builder.build_store(slot, value)?;
                locals.insert(name.clone(), slot);
                // Integer IV copy propagation: if the rhs is a direct copy of a
                // proven IV (e.g. `let __hylo_cell_index_0 = i` lowered by the
                // struct-element-declaration path), create a new i64 alloca for
                // the copy and add it to local_ivs.  This ensures that downstream
                // StructField / AssignStructField nodes that use the copy variable
                // as their index also take the i64 fast path, eliminating the
                // fptoui round-trip that defeats LLVM's loop-vectorizer IV
                // recognition.
                if let P2IrExpr::Local(src) = value_expr {
                    if let Some(&src_iv_slot) = local_ivs.get(src.as_str()) {
                        let i64_type = context.i64_type();
                        let copy_iv_slot = builder.build_alloca(i64_type, &format!("{name}.iv"))?;
                        let cur_val = builder
                            .build_load(i64_type, src_iv_slot, "iv_copy_load")?
                            .into_int_value();
                        builder.build_store(copy_iv_slot, cur_val)?;
                        local_ivs.insert(name.clone(), copy_iv_slot);
                    }
                }
                // Static-index affine shadow: a scoped `let i = row + centerX`
                // may be excluded from the coarse function-level integer-scalar
                // table when the same source name is reused as a loop counter in a
                // different block. If this local is only used as a frontend-
                // certified static dense-array index in the current lowered scope
                // and is never reassigned, materialize an exact i64 affine shadow
                // from existing carried leaves. Static array lowering can then use
                // the direct S1 lane without exposing this proof to generic index
                // or HyloValue paths.
                if !local_ivs.contains_key(name.as_str())
                    && static_index_shadow_locals.contains(name.as_str())
                {
                    if let Some(idx_i64) =
                        lower_static_index_expr_i64(context, builder, value_expr, &local_ivs)?
                    {
                        let shadow =
                            builder.build_alloca(context.i64_type(), &format!("{name}.static"))?;
                        builder.build_store(shadow, idx_i64)?;
                        local_ivs.insert(name.clone(), shadow);
                    }
                }
                // Gather-index shadow: a `const x = arr[i]` binding whose value is an
                // array element read commonly feeds several `other[x]` indexing sites.
                // Materialize the f64->i64 index conversion ONCE here and reuse it,
                // instead of re-emitting `fptoui` at every use. This is a pure
                // common-subexpression hoist: the shadow equals `fptoui(value)`,
                // exactly what each indexing site computes today, so it is
                // bit-identical regardless of whether the value is integral. The
                // shadow is kept in sync on reassignment (see the Assign arm) and is
                // consumed by the plain Index / AssignIndex i64 fast paths.
                if !local_ivs.contains_key(name.as_str()) {
                    if let P2IrExpr::Index { .. } = value_expr {
                        let i64_type = context.i64_type();
                        let shadow = builder.build_alloca(i64_type, &format!("{name}.idx"))?;
                        let idx_i64 = builder.build_float_to_unsigned_int(
                            value,
                            i64_type,
                            "gather_index_i",
                        )?;
                        builder.build_store(shadow, idx_i64)?;
                        local_ivs.insert(name.clone(), shadow);
                    }
                }
            }
            P2IrStmt::Assign { name, value } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                // Integer-carried scalar: reassign its i64 shadow in integer mode.
                // The shadow alloca was created at the binding and is shared across
                // loop iterations, so this stores the running value.
                if value_tables
                    .integer_scalars
                    .get(fn_name)
                    .map_or(false, |s| s.contains(name.as_str()))
                {
                    let v = lower_int_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        value,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    let shadow = *local_ivs
                        .get(name.as_str())
                        .ok_or_else(|| InkwellBackendError::MissingLocal(name.clone()))?;
                    builder.build_store(shadow, v)?;
                    // Keep the f64 safety-net slot in sync (created at the binding).
                    if let Some(&slot) = locals.get(name.as_str()) {
                        let f = builder.build_signed_int_to_float(v, f64_type, name.as_str())?;
                        builder.build_store(slot, f)?;
                    }
                    continue;
                }
                let slot = *locals
                    .get(name)
                    .ok_or_else(|| InkwellBackendError::MissingLocal(name.clone()))?;
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                builder.build_store(slot, value)?;
                // If this name has an integer IV slot and the assign is the standard
                // `name = name + 1.0` step, keep the i64 slot in sync using integer
                // arithmetic.  This keeps both representations consistent: the f64
                // slot is the "value" representation used by non-index code paths,
                // and the i64 slot is used by SoA field GEPs to eliminate fptoui.
                if let Some(&iv_slot) = local_ivs.get(name.as_str()) {
                    if is_standard_index_step(statement, name) {
                        let i64_type = context.i64_type();
                        let cur = builder
                            .build_load(i64_type, iv_slot, "iv_load")?
                            .into_int_value();
                        let next =
                            builder.build_int_add(cur, i64_type.const_int(1, false), "iv_next")?;
                        builder.build_store(iv_slot, next)?;
                    } else {
                        // A non-step reassignment of a shadowed index local must
                        // refresh the i64 shadow so later indexing reads the current
                        // value; `value` is the f64 just stored above. Keeps the
                        // shadow == fptoui(current f64) invariant that makes the
                        // gather fast paths bit-identical to per-access conversion.
                        let i64_type = context.i64_type();
                        let refreshed =
                            builder.build_float_to_unsigned_int(value, i64_type, "idx_resync")?;
                        builder.build_store(iv_slot, refreshed)?;
                    }
                }
            }
            P2IrStmt::AssignField {
                target,
                field,
                value,
            } => {
                // Scalarized-record field write: store straight to the field's
                // alloca. Lower the value first (it may read the same record's
                // other fields), then store.
                if field != "length" {
                    if let P2IrExpr::Local(local) = target {
                        let fn_name = function.get_name().to_str().unwrap_or("");
                        if is_scalarized_record(fn_name, local, value_tables) {
                            let value = lower_expr(
                                context,
                                module,
                                builder,
                                f64_type,
                                function,
                                value,
                                locals,
                                functions,
                                value_tables,
                                &local_ivs,
                                worker_arena,
                                exception_target,
                            )?;
                            let slot =
                                *locals.get(&scalar_field_key(local, field)).ok_or_else(|| {
                                    InkwellBackendError::MissingLocal(scalar_field_key(
                                        local, field,
                                    ))
                                })?;
                            builder.build_store(slot, value)?;
                            continue;
                        }
                    }
                }
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                if field == "length" {
                    store_array_length(context, builder, f64_type, target, value)?;
                } else {
                    store_record_field(
                        context,
                        builder,
                        f64_type,
                        target,
                        field,
                        value,
                        value_tables,
                    )?;
                }
            }
            P2IrStmt::AssignIndex {
                target,
                index,
                value,
            } => {
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                // i64 gather fast path (write side): reuse a proven i64 index shadow
                // when the index is such a local, mirroring the read path.
                let shadow_slot = if let P2IrExpr::Local(idx_name) = index {
                    local_ivs.get(idx_name.as_str()).copied()
                } else {
                    None
                };
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                if let Some(iv_slot) = shadow_slot {
                    let element_i = builder
                        .build_load(context.i64_type(), iv_slot, "gather_iv")?
                        .into_int_value();
                    store_array_element_i64(
                        context, builder, f64_type, target, element_i, value, 1,
                    )?;
                } else {
                    let index = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        index,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    store_array_element(context, builder, f64_type, target, index, value, 1)?;
                }
            }
            P2IrStmt::StaticAssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndexNoLength {
                target,
                index,
                value,
            } => {
                let skip_length_update =
                    matches!(statement, P2IrStmt::StaticAssignIndexNoLength { .. });
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let shadow_slot = if let P2IrExpr::Local(idx_name) = index {
                    local_ivs.get(idx_name.as_str()).copied()
                } else {
                    None
                };
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let element_i = if let Some(iv_slot) = shadow_slot {
                    builder
                        .build_load(context.i64_type(), iv_slot, "static_gather_iv")?
                        .into_int_value()
                } else if let Some(element_i) =
                    lower_static_index_expr_i64(context, builder, index, &local_ivs)?
                {
                    element_i
                } else {
                    let index = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        index,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    builder.build_float_to_unsigned_int(
                        index,
                        context.i64_type(),
                        "static_store_index_i",
                    )?
                };
                if skip_length_update {
                    store_static_array_element_no_length_i64(
                        context, builder, f64_type, target, element_i, value,
                    )?;
                } else {
                    store_static_array_element_i64(
                        context, builder, f64_type, target, element_i, value,
                    )?;
                }
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                field,
                fields,
                value,
            } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                let is_soa = is_soa_target(target, fn_name, value_tables);
                let soa_cap = soa_cap_for_target(target, fn_name, value_tables);
                let target_v = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                // When the index is a proven integer IV and the target is SoA,
                // use the i64 variant to eliminate the fptoui round-trip. The i64
                // path only earns its keep on SoA columns, where it unblocks the
                // packed-double vectorizer; AoS keeps its original f64 lowering so
                // it stays byte-identical and pays no needless i64->f64 round-trip.
                if let P2IrExpr::Local(idx_name) = index {
                    if let Some(&iv_slot) = local_ivs.get(idx_name.as_str()).filter(|_| is_soa) {
                        let i64_type = context.i64_type();
                        let element_i = builder
                            .build_load(i64_type, iv_slot, "iv_idx")?
                            .into_int_value();
                        store_struct_array_field_i64(
                            context, builder, f64_type, target_v, element_i, fields, field, value,
                            is_soa, soa_cap,
                        )?;
                    } else {
                        let index = lower_expr(
                            context,
                            module,
                            builder,
                            f64_type,
                            function,
                            index,
                            locals,
                            functions,
                            value_tables,
                            &local_ivs,
                            worker_arena,
                            exception_target,
                        )?;
                        store_struct_array_field(
                            context, builder, f64_type, target_v, index, fields, field, value,
                            is_soa, soa_cap,
                        )?;
                    }
                } else {
                    let index = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        index,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    store_struct_array_field(
                        context, builder, f64_type, target_v, index, fields, field, value, is_soa,
                        soa_cap,
                    )?;
                }
            }
            P2IrStmt::Method {
                target,
                method,
                args,
            } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                let map_cap = map_cap_for_target(target, fn_name, value_tables);
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let args = args
                    .iter()
                    .map(|arg| {
                        lower_expr(
                            context,
                            module,
                            builder,
                            f64_type,
                            function,
                            arg,
                            locals,
                            functions,
                            value_tables,
                            &local_ivs,
                            worker_arena,
                            exception_target,
                        )
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                lower_container_method(
                    context,
                    module,
                    builder,
                    f64_type,
                    target,
                    *method,
                    &args,
                    value_tables,
                    map_cap,
                )?;
            }
            P2IrStmt::StaticArrayPush { target, value } => {
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                static_array_push(context, builder, f64_type, target, value)?;
            }
            P2IrStmt::StructArrayPush {
                target,
                fields,
                value,
            } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                let is_soa = is_soa_target(target, fn_name, value_tables);
                let soa_cap = soa_cap_for_target(target, fn_name, value_tables);
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                struct_array_push(
                    context,
                    module,
                    builder,
                    f64_type,
                    target,
                    fields,
                    value,
                    value_tables,
                    is_soa,
                    soa_cap,
                )?;
            }
            P2IrStmt::StructArrayPushFields {
                target,
                fields,
                values,
            } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                let is_soa = is_soa_target(target, fn_name, value_tables);
                let soa_cap = soa_cap_for_target(target, fn_name, value_tables);
                let target = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    target,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let values = values
                    .iter()
                    .map(|field| {
                        lower_expr(
                            context,
                            module,
                            builder,
                            f64_type,
                            function,
                            &field.value,
                            locals,
                            functions,
                            value_tables,
                            &local_ivs,
                            worker_arena,
                            exception_target,
                        )
                        .map(|value| (field.name.as_str(), value))
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                struct_array_push_fields(
                    context, module, builder, f64_type, target, fields, &values, is_soa, soa_cap,
                )?;
            }
            P2IrStmt::Call { callee, args } => {
                lower_call(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    callee,
                    args,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
            }
            P2IrStmt::Block { body } => {
                let mut block_locals = locals.clone();
                lower_statements(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    body,
                    &mut block_locals,
                    break_target,
                    continue_target,
                    exception_target,
                    &local_ivs,
                    worker_arena,
                    exception_return_target,
                )?;
            }
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                lower_if(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    condition,
                    then_body,
                    else_body,
                    locals,
                    break_target,
                    continue_target,
                    exception_target,
                    &local_ivs,
                    worker_arena,
                    exception_return_target,
                )?;
            }
            P2IrStmt::While {
                condition,
                body,
                frame_scoped,
            } => {
                lower_while(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    condition,
                    body,
                    *frame_scoped,
                    locals,
                    &local_ivs,
                    exception_target,
                    worker_arena,
                    exception_return_target,
                )?;
            }
            P2IrStmt::ParallelFor {
                target,
                index,
                read_fields,
                write_fields,
                condition,
                body,
                frame_scoped,
            } => {
                lower_parallel_for(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    target,
                    index,
                    read_fields,
                    write_fields,
                    condition,
                    body,
                    *frame_scoped,
                    locals,
                    &HashMap::new(),
                    exception_target,
                    exception_return_target,
                )?;
            }
            P2IrStmt::DoWhile { body, condition } => {
                lower_do_while(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    body,
                    condition,
                    locals,
                    &local_ivs,
                    exception_target,
                    worker_arena,
                    exception_return_target,
                )?;
            }
            P2IrStmt::Return { value } => {
                let fn_name = function.get_name().to_str().unwrap_or("");
                if value_tables.integer_functions.contains(fn_name) {
                    // Integer-pure function: return the value as a native i64.
                    let v = lower_int_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        value,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    builder.build_return(Some(&v))?;
                } else {
                    let value = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        value,
                        locals,
                        functions,
                        value_tables,
                        &local_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    builder.build_return(Some(&value))?;
                }
            }
            P2IrStmt::Break => {
                let target = break_target.ok_or(InkwellBackendError::MissingBreakTarget)?;
                builder.build_unconditional_branch(target)?;
            }
            P2IrStmt::Continue => {
                let target = continue_target.ok_or(InkwellBackendError::MissingContinueTarget)?;
                builder.build_unconditional_branch(target)?;
            }
            P2IrStmt::Throw { value } => {
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    value,
                    locals,
                    functions,
                    value_tables,
                    &local_ivs,
                    worker_arena,
                    exception_target,
                )?;
                if let Some(target) = exception_target {
                    builder.build_store(target.payload, value)?;
                    builder.build_unconditional_branch(target.catch_block)?;
                } else if let Some(target) = exception_return_target {
                    builder.build_store(target.payload, value)?;
                    builder.build_store(target.status, context.bool_type().const_int(1, false))?;
                    builder.build_return(Some(&f64_type.const_zero()))?;
                } else {
                    return Err(InkwellBackendError::InvalidIr(
                        "uncaught throw requires native D8 top-level exception lowering"
                            .to_string(),
                    ));
                }
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_name,
                catch_body,
            } => {
                lower_try_catch(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    functions,
                    value_tables,
                    try_body,
                    catch_name,
                    catch_body,
                    locals,
                    break_target,
                    continue_target,
                    exception_target,
                    &local_ivs,
                    worker_arena,
                    exception_return_target,
                )?;
            }
        }
    }
    Ok(())
}

fn lower_if<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    condition: &P2IrExpr,
    then_body: &[P2IrStmt],
    else_body: &[P2IrStmt],
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    break_target: Option<BasicBlock<'ctx>>,
    continue_target: Option<BasicBlock<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    let then_block = context.append_basic_block(function, "if.then");
    let else_block = context.append_basic_block(function, "if.else");
    let merge_block = context.append_basic_block(function, "if.merge");
    let condition = lower_condition(
        context,
        module,
        builder,
        f64_type,
        function,
        condition,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    builder.build_conditional_branch(condition, then_block, else_block)?;

    builder.position_at_end(then_block);
    let mut then_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        then_body,
        &mut then_locals,
        break_target,
        continue_target,
        exception_target,
        int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(merge_block)?;
    }

    builder.position_at_end(else_block);
    let mut else_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        else_body,
        &mut else_locals,
        break_target,
        continue_target,
        exception_target,
        int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(merge_block)?;
    }

    builder.position_at_end(merge_block);
    Ok(())
}

fn lower_try_catch<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    try_body: &[P2IrStmt],
    catch_name: &str,
    catch_body: &[P2IrStmt],
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    break_target: Option<BasicBlock<'ctx>>,
    continue_target: Option<BasicBlock<'ctx>>,
    outer_exception_target: Option<ExceptionTarget<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    let catch_block = context.append_basic_block(function, "try.catch");
    let merge_block = context.append_basic_block(function, "try.merge");
    let payload = builder.build_alloca(f64_type, "hylo.throw.payload")?;
    let target = ExceptionTarget {
        catch_block,
        payload,
    };

    let mut try_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        try_body,
        &mut try_locals,
        break_target,
        continue_target,
        Some(target),
        int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(merge_block)?;
    }

    builder.position_at_end(catch_block);
    let mut catch_locals = locals.clone();
    let catch_slot = builder.build_alloca(f64_type, catch_name)?;
    let thrown = builder
        .build_load(f64_type, payload, "hylo.thrown.value")?
        .into_float_value();
    builder.build_store(catch_slot, thrown)?;
    catch_locals.insert(catch_name.to_string(), catch_slot);
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        catch_body,
        &mut catch_locals,
        break_target,
        continue_target,
        outer_exception_target,
        int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(merge_block)?;
    }

    builder.position_at_end(merge_block);
    Ok(())
}

fn lower_while<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    condition: &P2IrExpr,
    body: &[P2IrStmt],
    frame_scoped: bool,
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    let loop_condition = context.append_basic_block(function, "while.condition");
    let loop_body = context.append_basic_block(function, "while.body");
    let after_loop = context.append_basic_block(function, "while.after");

    // B4 frame-scoped reset: capture the pre-loop arena high-water mark once (it is
    // loop-invariant), then restore it at the top of the condition block — reached
    // on entry, on the back-edge, and on every `continue` — so each iteration's
    // proven-iteration-local transients are reclaimed and the next iteration reuses
    // the space. The frontend proved nothing allocated in the body escapes the
    // iteration, so this cannot free a live value.
    let saved_arena_offset = if frame_scoped {
        let offset_slot = native_arena_offset_global(context, module).as_pointer_value();
        Some(
            builder
                .build_load(context.i64_type(), offset_slot, "frame_arena_save")?
                .into_int_value(),
        )
    } else {
        None
    };

    // Serial induction-variable i64 shadow: when the loop is `while (iv < bound)`
    // with a `iv = iv + 1` step, carry the counter as an i64 next to its f64 slot
    // so array indices and integer-mode uses read the integer directly instead of
    // a conversion per access. The shadow is seeded from the counter's current f64
    // value (pre-loop) and kept in sync by the step (the Assign handler increments
    // it). The shadow equals the integer projection of `iv` at every point, so
    // this is a pure CSE of the per-use conversion and stays bit-identical.
    let mut body_int_ivs = int_ivs.clone();
    if let Some(iv) = serial_induction_var(condition, body) {
        let fn_name = function.get_name().to_str().unwrap_or("");
        if !body_int_ivs.contains_key(iv)
            && (body_uses_local_as_index(body, iv)
                || body_uses_local_for_integer_carry(body, iv, fn_name, value_tables))
        {
            if let Some(&f64_slot) = locals.get(iv) {
                let i64_type = context.i64_type();
                let cur = builder
                    .build_load(f64_type, f64_slot, "serial_iv_f64")?
                    .into_float_value();
                let cur_i64 =
                    builder.build_float_to_unsigned_int(cur, i64_type, "serial_iv_init")?;
                let shadow = builder.build_alloca(i64_type, &format!("{iv}.serial_iv"))?;
                builder.build_store(shadow, cur_i64)?;
                body_int_ivs.insert(iv.to_string(), shadow);
            }
        }
    }

    builder.build_unconditional_branch(loop_condition)?;

    builder.position_at_end(loop_condition);
    if let Some(saved) = saved_arena_offset {
        let offset_slot = native_arena_offset_global(context, module).as_pointer_value();
        builder.build_store(offset_slot, saved)?;
    }
    let condition = lower_condition(
        context,
        module,
        builder,
        f64_type,
        function,
        condition,
        locals,
        functions,
        value_tables,
        &body_int_ivs,
        worker_arena,
        exception_target,
    )?;
    builder.build_conditional_branch(condition, loop_body, after_loop)?;

    builder.position_at_end(loop_body);
    let mut body_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        body,
        &mut body_locals,
        Some(after_loop),
        Some(loop_condition),
        exception_target,
        &body_int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(loop_condition)?;
    }

    builder.position_at_end(after_loop);
    Ok(())
}

/// Lower a frontend-proven data-parallel loop. The frontend emitted `parallel-for`
/// only after proving iteration independence, but whether to actually run in
/// parallel is decided here by a compile-time profitability model:
///
///   1. Count arithmetic/logical/comparison/intrinsic ops in the body
///      (`per_element_ops`).
///   2. Derive bytes touched per element from `read_fields` / `write_fields`
///      (`bytes_per_element`).
///   3. Compute arithmetic intensity = per_element_ops / bytes_per_element.
///   4. Flag false-sharing risk when the AoS element fits in under a cache
///      line AND the body writes fields.
///   5. A loop is eligible iff intensity >= MEMORY_BOUND_INTENSITY AND NOT
///      false_sharing_risk.
///
/// Ineligible loops are permanently serial: the parallel block is never
/// emitted.  Eligible loops use FORK_JOIN_BREAK_EVEN_TRIP instead of the old
/// naive PARALLEL_GRAIN_THRESHOLD as the runtime trip-count check.
///
/// An independence proof is still handed to LLVM as `llvm.access.group` /
/// `llvm.loop.parallel_accesses` on the serial body so the vectorizer can
/// use it regardless of the dispatch decision.
#[allow(clippy::too_many_arguments)]
fn lower_parallel_for<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    _target: &str,
    index: &str,
    read_fields: &[String],
    write_fields: &[String],
    condition: &P2IrExpr,
    body: &[P2IrStmt],
    frame_scoped: bool,
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    if !parallel_for_body_is_taggable(body) {
        // The body is untaggable. If the frontend proved it allocates only
        // iteration-local transients (frame_scoped) and the loop is clean-shape,
        // the B5-step-3b third path dispatches it as worker-pool chunks with
        // per-worker arenas and no vectorize tag — handled below. Otherwise it
        // runs serially; pass frame_scoped so the serial fallback still gets the
        // B4 per-iteration arena reset instead of unbounded growth.
        let third_path = frame_scoped
            && parallel_for_clean_condition_bound(condition, index).is_some()
            && parallel_for_body_has_standard_index_step(body, index);
        if !third_path {
            return lower_while(
                context,
                module,
                builder,
                f64_type,
                function,
                functions,
                value_tables,
                condition,
                body,
                frame_scoped,
                locals,
                &HashMap::new(),
                exception_target,
                None,
                exception_return_target,
            );
        }
        // Fall through to the third-path chunk dispatch (no parallel_accesses tag).
        let function_name = function.get_name().to_str().unwrap_or("fn").to_string();
        let loop_index = function.count_basic_blocks();
        let loop_id = format!("{function_name}-{loop_index}");
        let bound_expr = parallel_for_clean_condition_bound(condition, index)
            .expect("third_path checked clean condition bound");

        // Profitability still decides serial-vs-parallel dispatch; the allocating
        // body is simply dispatched without the vectorize tag.
        let all_fields_count = {
            let from_body = collect_struct_array_field_count(body);
            let rw_union = {
                let mut seen: HashSet<&str> = HashSet::new();
                for f in read_fields {
                    seen.insert(f.as_str());
                }
                for f in write_fields {
                    seen.insert(f.as_str());
                }
                seen.len()
            };
            from_body.unwrap_or(rw_union).max(rw_union)
        };
        let profitability = parallel_for_profitability(
            &function_name,
            loop_index,
            read_fields,
            write_fields,
            body,
            all_fields_count,
        );
        let locals_before: HashSet<String> = locals.keys().cloned().collect();
        let captures = collect_parallel_for_captures(body, index, &locals_before);
        let parent_soa_set: HashSet<String> = value_tables
            .soa_locals
            .get(&function_name)
            .cloned()
            .unwrap_or_default();
        return lower_parallel_for_as_chunk(
            context,
            module,
            builder,
            f64_type,
            function,
            functions,
            value_tables,
            index,
            body,
            locals,
            &captures,
            bound_expr,
            &loop_id,
            profitability.eligible,
            parent_soa_set,
            /* frame_scoped (untagged + per-worker arena) */ true,
        );
    }

    let function_name = function.get_name().to_str().unwrap_or("fn").to_string();
    let loop_index = function.count_basic_blocks();
    let loop_id = format!("{}-{}", function_name, loop_index);

    // Clean-shape check: condition must be `index < bound` and the body must
    // contain the standard `index = index + 1` step.  If both hold, run the
    // profitability model and outline the body into a chunk function.
    if let Some(bound_expr) = parallel_for_clean_condition_bound(condition, index) {
        if parallel_for_body_has_standard_index_step(body, index) {
            // Determine the total struct-array field count by scanning the
            // body for AssignStructField or StructField expressions that carry
            // the full `fields` list.  This is the actual per-element stride in
            // the AoS inline-record layout, which determines element_size_bytes
            // and therefore the false-sharing risk predicate.
            // Fall back to the union of read + write fields as a lower bound.
            let all_fields_count = {
                let from_body = collect_struct_array_field_count(body);
                let rw_union = {
                    let mut seen: HashSet<&str> = HashSet::new();
                    for f in read_fields {
                        seen.insert(f.as_str());
                    }
                    for f in write_fields {
                        seen.insert(f.as_str());
                    }
                    seen.len()
                };
                from_body.unwrap_or(rw_union).max(rw_union)
            };

            let profitability = parallel_for_profitability(
                &function_name,
                loop_index,
                read_fields,
                write_fields,
                body,
                all_fields_count,
            );

            let locals_before: HashSet<String> = locals.keys().cloned().collect();
            let captures = collect_parallel_for_captures(body, index, &locals_before);
            let parent_soa_set: HashSet<String> = value_tables
                .soa_locals
                .get(&function_name)
                .cloned()
                .unwrap_or_default();
            return lower_parallel_for_as_chunk(
                context,
                module,
                builder,
                f64_type,
                function,
                functions,
                value_tables,
                index,
                body,
                locals,
                &captures,
                bound_expr,
                &loop_id,
                profitability.eligible,
                parent_soa_set,
                /* frame_scoped */ false,
            );
        }
    }
    // Fall through to the existing inline-serial path below.
    let blocks_before: HashSet<BasicBlock<'ctx>> =
        function.get_basic_blocks().into_iter().collect();

    let loop_condition = context.append_basic_block(function, "parfor.condition");
    let loop_body = context.append_basic_block(function, "parfor.body");
    let after_loop = context.append_basic_block(function, "parfor.after");
    builder.build_unconditional_branch(loop_condition)?;

    builder.position_at_end(loop_condition);
    let cond = lower_condition(
        context,
        module,
        builder,
        f64_type,
        function,
        condition,
        locals,
        functions,
        value_tables,
        &HashMap::new(),
        None,
        exception_target,
    )?;
    builder.build_conditional_branch(cond, loop_body, after_loop)?;

    builder.position_at_end(loop_body);
    let mut body_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        body,
        &mut body_locals,
        Some(after_loop),
        Some(loop_condition),
        exception_target,
        &HashMap::new(),
        None,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(loop_condition)?;
    }

    builder.position_at_end(after_loop);

    // An LLVM access group must be an empty MDNode; a non-empty node is read as a
    // list of groups whose elements must themselves be MDNodes. inkwell uniques
    // metadata, so this empty node is shared across loops, which is sound while
    // parallel-for loops are not nested (the only claim is per-loop independence,
    // scoped by each loop's own parallel_accesses list).
    let access_group = context.metadata_node(&[]);
    let access_group_kind = context.get_kind_id("llvm.access.group");
    let mut loop_blocks: Vec<BasicBlock<'ctx>> = Vec::new();
    for block in function.get_basic_blocks() {
        if block == after_loop || blocks_before.contains(&block) {
            continue;
        }
        loop_blocks.push(block);
        for instruction in block.get_instructions() {
            if instruction_is_arena_memory_access(instruction) {
                let _ = instruction.set_metadata(access_group, access_group_kind);
            }
        }
    }

    let loop_md = build_parallel_loop_id_metadata(context, access_group, &loop_id);
    let loop_kind = context.get_kind_id("llvm.loop");
    for block in &loop_blocks {
        if let Some(terminator) = block.get_terminator() {
            if branch_targets_block(terminator, loop_condition) {
                let _ = terminator.set_metadata(loop_md, loop_kind);
            }
        }
    }
    Ok(())
}

/// Build a self-referential `!llvm.loop` id node carrying the parallel-accesses
/// group and a vectorize hint. inkwell uniques metadata nodes, so the self
/// reference is created through a uniquely-named placeholder that is then
/// replaced with the loop node itself; the unique name keeps the placeholder
/// from colliding with any other empty/uniqued node.
fn build_parallel_loop_id_metadata<'ctx>(
    context: &'ctx Context,
    access_group: MetadataValue<'ctx>,
    loop_id: &str,
) -> MetadataValue<'ctx> {
    let parallel = context.metadata_node(&[
        context
            .metadata_string("llvm.loop.parallel_accesses")
            .into(),
        access_group.into(),
    ]);
    let vectorize = context.metadata_node(&[
        context.metadata_string("llvm.loop.vectorize.enable").into(),
        context.bool_type().const_int(1, false).into(),
    ]);
    let placeholder = context.metadata_node(&[context
        .metadata_string(&format!("hylo-loop-id-{loop_id}"))
        .into()]);
    let loop_md = context.metadata_node(&[placeholder.into(), parallel.into(), vectorize.into()]);
    placeholder.replace_all_uses_with(&loop_md);
    loop_md
}

/// A load or store whose pointer is not an `alloca`. In this backend that means
/// it addresses the bump arena (struct-array fields, array length slots) rather
/// than a scalar local, so under the parallel-for taggability gate it is one of
/// the proven-disjoint accesses safe to mark with the parallel access group.
fn instruction_is_arena_memory_access(instruction: InstructionValue<'_>) -> bool {
    let pointer_index = match instruction.get_opcode() {
        InstructionOpcode::Load => 0,
        InstructionOpcode::Store => 1,
        _ => return false,
    };
    let Some(Operand::Value(pointer)) = instruction.get_operand(pointer_index) else {
        return false;
    };
    if !pointer.is_pointer_value() {
        return false;
    }
    match pointer.into_pointer_value().as_instruction() {
        Some(defining) => defining.get_opcode() != InstructionOpcode::Alloca,
        None => true,
    }
}

fn branch_targets_block(branch: InstructionValue<'_>, target: BasicBlock<'_>) -> bool {
    if branch.get_opcode() != InstructionOpcode::Br {
        return false;
    }
    for index in 0..branch.get_num_operands() {
        if let Some(Operand::Block(block)) = branch.get_operand(index) {
            if block == target {
                return true;
            }
        }
    }
    false
}

fn parallel_for_body_is_taggable(body: &[P2IrStmt]) -> bool {
    body.iter().all(parallel_stmt_is_taggable)
}

fn parallel_stmt_is_taggable(statement: &P2IrStmt) -> bool {
    match statement {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => parallel_expr_is_taggable(value),
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            parallel_expr_is_taggable(target)
                && parallel_expr_is_taggable(index)
                && parallel_expr_is_taggable(value)
        }
        P2IrStmt::Block { body } => body.iter().all(parallel_stmt_is_taggable),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            parallel_expr_is_taggable(condition)
                && then_body.iter().all(parallel_stmt_is_taggable)
                && else_body.iter().all(parallel_stmt_is_taggable)
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::ParallelFor {
            condition, body, ..
        } => parallel_expr_is_taggable(condition) && body.iter().all(parallel_stmt_is_taggable),
        P2IrStmt::DoWhile { body, condition } => {
            parallel_expr_is_taggable(condition) && body.iter().all(parallel_stmt_is_taggable)
        }
        P2IrStmt::Break | P2IrStmt::Continue => true,
        P2IrStmt::TryCatch { .. } => false,
        // Allocation, structural pushes, record-field writes, array element writes,
        // and user/container calls either touch the shared arena offset counter or
        // can hide effects, so a loop containing them is not safe to mark parallel here.
        P2IrStmt::AssignField { .. }
        | P2IrStmt::AssignIndex { .. }
        | P2IrStmt::StaticAssignIndex { .. }
        | P2IrStmt::StaticAssignIndexNoLength { .. }
        | P2IrStmt::Call { .. }
        | P2IrStmt::Method { .. }
        | P2IrStmt::StaticArrayPush { .. }
        | P2IrStmt::StructArrayPush { .. }
        | P2IrStmt::StructArrayPushFields { .. } => false,
    }
}

fn parallel_expr_is_taggable(expr: &P2IrExpr) -> bool {
    match expr {
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Update { .. } => true,
        P2IrExpr::Field { target, .. } => parallel_expr_is_taggable(target),
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            parallel_expr_is_taggable(target) && parallel_expr_is_taggable(index)
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            parallel_expr_is_taggable(condition)
                && parallel_expr_is_taggable(when_true)
                && parallel_expr_is_taggable(when_false)
        }
        P2IrExpr::Logical { left, right, .. } | P2IrExpr::Binary { left, right, .. } => {
            parallel_expr_is_taggable(left) && parallel_expr_is_taggable(right)
        }
        P2IrExpr::Not { value } => parallel_expr_is_taggable(value),
        P2IrExpr::Intrinsic { intrinsic, args } => {
            !matches!(intrinsic, P2IrIntrinsic::RngXoshiro256PlusPlus)
                && args.iter().all(parallel_expr_is_taggable)
        }
        // Allocation, materialization, container construction, and calls are not
        // safe to mark parallel: they touch the shared arena or hide effects.
        P2IrExpr::Call { .. }
        | P2IrExpr::Method { .. }
        | P2IrExpr::Record { .. }
        | P2IrExpr::Array { .. }
        | P2IrExpr::HyloArray { .. }
        | P2IrExpr::StructArray { .. }
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::StringTemplate { .. }
        | P2IrExpr::StructIndex { .. }
        | P2IrExpr::HyloArrayLength { .. }
        | P2IrExpr::DynOwnPropertyNames { .. }
        | P2IrExpr::HyloArraySameValue { .. }
        | P2IrExpr::PairKey { .. } => false,
        // Callable descriptor creation mutates the dynamic runtime registry.
        P2IrExpr::FnVal { .. } => false,
        P2IrExpr::ClosureVal { .. } => false,
    }
}

/// Collect the names of loop-invariant locals the chunk body reads as free
/// variables.  A name is a capture iff it appears as `P2IrExpr::Local(name)`
/// somewhere in `body`, is present in `locals_before_loop` (i.e. was defined
/// before the loop started), is not the loop `index` itself, and is not
/// declared by a `P2IrStmt::Let` inside the body (those are body-local temps
/// that get re-declared inside the chunk).  Returns names sorted for a stable
/// chunk signature.
fn collect_parallel_for_captures(
    body: &[P2IrStmt],
    index: &str,
    locals_before_loop: &HashSet<String>,
) -> Vec<String> {
    let mut body_lets: HashSet<String> = HashSet::new();
    collect_body_let_names(body, &mut body_lets);

    let mut referenced: HashSet<String> = HashSet::new();
    for stmt in body {
        collect_stmt_local_refs(stmt, &mut referenced);
    }

    let mut captures: Vec<String> = referenced
        .into_iter()
        .filter(|name| {
            name != index
                && locals_before_loop.contains(name.as_str())
                && !body_lets.contains(name.as_str())
        })
        .collect();
    captures.sort();
    captures
}

fn collect_body_let_names(body: &[P2IrStmt], out: &mut HashSet<String>) {
    for stmt in body {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, .. } => {
                out.insert(name.clone());
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => collect_body_let_names(body, out),
            P2IrStmt::If {
                then_body,
                else_body,
                ..
            } => {
                collect_body_let_names(then_body, out);
                collect_body_let_names(else_body, out);
            }
            _ => {}
        }
    }
}

#[derive(Default)]
struct StaticIndexLocalUse {
    static_index: HashSet<String>,
    non_static_index: HashSet<String>,
    assigned: HashSet<String>,
}

fn collect_static_index_local_uses_in_expr(expr: &P2IrExpr, uses: &mut StaticIndexLocalUse) {
    match expr {
        P2IrExpr::StaticArrayIndex { target, index } => {
            collect_expr_local_refs(index, &mut uses.static_index);
            collect_static_index_local_uses_in_expr(target, uses);
        }
        P2IrExpr::Index { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. }
        | P2IrExpr::StructField { target, index, .. } => {
            collect_expr_local_refs(index, &mut uses.non_static_index);
            collect_static_index_local_uses_in_expr(target, uses);
            collect_static_index_local_uses_in_expr(index, uses);
        }
        P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            collect_static_index_local_uses_in_expr(left, uses);
            collect_static_index_local_uses_in_expr(right, uses);
        }
        P2IrExpr::Not { value }
        | P2IrExpr::Field { target: value, .. }
        | P2IrExpr::HyloArrayLength { target: value }
        | P2IrExpr::DynOwnPropertyNames { target: value, .. } => {
            collect_static_index_local_uses_in_expr(value, uses);
        }
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            for arg in args {
                collect_static_index_local_uses_in_expr(arg, uses);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_static_index_local_uses_in_expr(target, uses);
            for arg in args {
                collect_static_index_local_uses_in_expr(arg, uses);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_static_index_local_uses_in_expr(condition, uses);
            collect_static_index_local_uses_in_expr(when_true, uses);
            collect_static_index_local_uses_in_expr(when_false, uses);
        }
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                collect_static_index_local_uses_in_expr(&field.value, uses);
            }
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
                collect_static_index_local_uses_in_expr(element, uses);
            }
            if let Some(capacity_expr) = capacity_expr {
                collect_static_index_local_uses_in_expr(capacity_expr, uses);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(capacity_expr) = capacity_expr {
                collect_static_index_local_uses_in_expr(capacity_expr, uses);
            }
        }
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let StringTemplatePart::Number(expr) = part {
                    collect_static_index_local_uses_in_expr(expr, uses);
                }
            }
        }
        P2IrExpr::Update { name, .. } => {
            uses.assigned.insert(name.clone());
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            collect_static_index_local_uses_in_expr(left, uses);
            collect_static_index_local_uses_in_expr(right, uses);
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::FnVal { .. } => {}
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                collect_static_index_local_uses_in_expr(capture.expr(), uses);
            }
        }
    }
}

fn collect_static_index_local_uses(statements: &[P2IrStmt], uses: &mut StaticIndexLocalUse) {
    for stmt in statements {
        match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
            // Metadata only: no instruction, no operand, no local.
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { value, .. }
            | P2IrStmt::Return { value }
            | P2IrStmt::Throw { value } => collect_static_index_local_uses_in_expr(value, uses),
            P2IrStmt::Assign { name, value } => {
                uses.assigned.insert(name.clone());
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::Call { args, .. } => {
                for arg in args {
                    collect_static_index_local_uses_in_expr(arg, uses);
                }
            }
            P2IrStmt::AssignField { target, value, .. } => {
                collect_static_index_local_uses_in_expr(target, uses);
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::AssignIndex {
                target,
                index,
                value,
            } => {
                collect_static_index_local_uses_in_expr(target, uses);
                collect_expr_local_refs(index, &mut uses.non_static_index);
                collect_static_index_local_uses_in_expr(index, uses);
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::StaticAssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndexNoLength {
                target,
                index,
                value,
            } => {
                collect_static_index_local_uses_in_expr(target, uses);
                collect_expr_local_refs(index, &mut uses.static_index);
                collect_static_index_local_uses_in_expr(index, uses);
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                value,
                ..
            } => {
                collect_static_index_local_uses_in_expr(target, uses);
                collect_expr_local_refs(index, &mut uses.non_static_index);
                collect_static_index_local_uses_in_expr(index, uses);
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::Method { target, args, .. } => {
                collect_static_index_local_uses_in_expr(target, uses);
                for arg in args {
                    collect_static_index_local_uses_in_expr(arg, uses);
                }
            }
            P2IrStmt::StaticArrayPush { target, value }
            | P2IrStmt::StructArrayPush { target, value, .. } => {
                collect_static_index_local_uses_in_expr(target, uses);
                collect_static_index_local_uses_in_expr(value, uses);
            }
            P2IrStmt::StructArrayPushFields { target, values, .. } => {
                collect_static_index_local_uses_in_expr(target, uses);
                for value in values {
                    collect_static_index_local_uses_in_expr(&value.value, uses);
                }
            }
            P2IrStmt::Block { body }
            | P2IrStmt::While { body, .. }
            | P2IrStmt::ParallelFor { body, .. }
            | P2IrStmt::DoWhile { body, .. } => collect_static_index_local_uses(body, uses),
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                collect_static_index_local_uses_in_expr(condition, uses);
                collect_static_index_local_uses(then_body, uses);
                collect_static_index_local_uses(else_body, uses);
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_body,
                ..
            } => {
                collect_static_index_local_uses(try_body, uses);
                collect_static_index_local_uses(catch_body, uses);
            }
            P2IrStmt::Break | P2IrStmt::Continue => {}
        }
    }
}

fn collect_static_index_shadow_locals(statements: &[P2IrStmt]) -> HashSet<String> {
    let mut uses = StaticIndexLocalUse::default();
    collect_static_index_local_uses(statements, &mut uses);
    uses.static_index
        .difference(&uses.non_static_index)
        .filter(|name| !uses.assigned.contains(*name))
        .cloned()
        .collect()
}

fn collect_stmt_local_refs(stmt: &P2IrStmt, out: &mut HashSet<String>) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => collect_expr_local_refs(value, out),
        P2IrStmt::AssignField { target, value, .. } => {
            collect_expr_local_refs(target, out);
            collect_expr_local_refs(value, out);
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
            collect_expr_local_refs(target, out);
            collect_expr_local_refs(index, out);
            collect_expr_local_refs(value, out);
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            collect_expr_local_refs(target, out);
            collect_expr_local_refs(index, out);
            collect_expr_local_refs(value, out);
        }
        P2IrStmt::Call { args, .. } => {
            for arg in args {
                collect_expr_local_refs(arg, out);
            }
        }
        P2IrStmt::Method { target, args, .. } => {
            collect_expr_local_refs(target, out);
            for arg in args {
                collect_expr_local_refs(arg, out);
            }
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            collect_expr_local_refs(target, out);
            collect_expr_local_refs(value, out);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            collect_expr_local_refs(target, out);
            for field in values {
                collect_expr_local_refs(&field.value, out);
            }
        }
        P2IrStmt::Block { body } => {
            for s in body {
                collect_stmt_local_refs(s, out);
            }
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::DoWhile { body, condition } => {
            collect_expr_local_refs(condition, out);
            for s in body {
                collect_stmt_local_refs(s, out);
            }
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => {
            collect_expr_local_refs(condition, out);
            for s in body {
                collect_stmt_local_refs(s, out);
            }
        }
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            collect_expr_local_refs(condition, out);
            for s in then_body {
                collect_stmt_local_refs(s, out);
            }
            for s in else_body {
                collect_stmt_local_refs(s, out);
            }
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            for s in try_body {
                collect_stmt_local_refs(s, out);
            }
            for s in catch_body {
                collect_stmt_local_refs(s, out);
            }
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

/// Scan a parallel-for body for the largest `fields` list found in any
/// `AssignStructField` statement or `StructField` / `StructIndex` expression.
/// That list is the full set of fields in the struct-array schema and
/// determines the element stride in the AoS inline-record layout.
/// Returns `None` if no struct-array access is found.
fn collect_struct_array_field_count(body: &[P2IrStmt]) -> Option<usize> {
    let mut max = None;
    for stmt in body {
        collect_struct_field_count_stmt(stmt, &mut max);
    }
    max
}

fn collect_struct_field_count_stmt(stmt: &P2IrStmt, max: &mut Option<usize>) {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => {}
        P2IrStmt::AssignStructField {
            fields,
            target,
            index,
            value,
            ..
        } => {
            let n = fields.len();
            if max.map_or(true, |m| n > m) {
                *max = Some(n);
            }
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(index, max);
            collect_struct_field_count_expr(value, max);
        }
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => collect_struct_field_count_expr(value, max),
        P2IrStmt::AssignField { target, value, .. } => {
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(value, max);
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
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(index, max);
            collect_struct_field_count_expr(value, max);
        }
        P2IrStmt::Block { body }
        | P2IrStmt::While { body, .. }
        | P2IrStmt::DoWhile { body, .. }
        | P2IrStmt::ParallelFor { body, .. } => {
            for s in body {
                collect_struct_field_count_stmt(s, max);
            }
        }
        P2IrStmt::If {
            then_body,
            else_body,
            ..
        } => {
            for s in then_body {
                collect_struct_field_count_stmt(s, max);
            }
            for s in else_body {
                collect_struct_field_count_stmt(s, max);
            }
        }
        P2IrStmt::Call { args, .. } => {
            for a in args {
                collect_struct_field_count_expr(a, max);
            }
        }
        P2IrStmt::Method { target, args, .. } => {
            collect_struct_field_count_expr(target, max);
            for a in args {
                collect_struct_field_count_expr(a, max);
            }
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(value, max);
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            collect_struct_field_count_expr(target, max);
            for v in values {
                collect_struct_field_count_expr(&v.value, max);
            }
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            for s in try_body {
                collect_struct_field_count_stmt(s, max);
            }
            for s in catch_body {
                collect_struct_field_count_stmt(s, max);
            }
        }
        P2IrStmt::Break | P2IrStmt::Continue => {}
    }
}

fn collect_struct_field_count_expr(expr: &P2IrExpr, max: &mut Option<usize>) {
    match expr {
        P2IrExpr::StructField {
            fields,
            target,
            index,
            ..
        }
        | P2IrExpr::StructIndex {
            fields,
            target,
            index,
        } => {
            let n = fields.len();
            if max.map_or(true, |m| n > m) {
                *max = Some(n);
            }
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(index, max);
        }
        P2IrExpr::Binary { left, right, .. } | P2IrExpr::Logical { left, right, .. } => {
            collect_struct_field_count_expr(left, max);
            collect_struct_field_count_expr(right, max);
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_struct_field_count_expr(condition, max);
            collect_struct_field_count_expr(when_true, max);
            collect_struct_field_count_expr(when_false, max);
        }
        P2IrExpr::Not { value } => collect_struct_field_count_expr(value, max),
        P2IrExpr::Field { target, .. } => collect_struct_field_count_expr(target, max),
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            collect_struct_field_count_expr(target, max);
            collect_struct_field_count_expr(index, max);
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            collect_struct_field_count_expr(target, max);
        }
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            for a in args {
                collect_struct_field_count_expr(a, max);
            }
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_struct_field_count_expr(target, max);
            for a in args {
                collect_struct_field_count_expr(a, max);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for f in fields {
                collect_struct_field_count_expr(&f.value, max);
            }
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
            for e in elements {
                collect_struct_field_count_expr(e, max);
            }
            if let Some(cap) = capacity_expr {
                collect_struct_field_count_expr(cap, max);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                collect_struct_field_count_expr(cap, max);
            }
        }
        P2IrExpr::HyloArraySameValue { left, right } | P2IrExpr::PairKey { left, right } => {
            collect_struct_field_count_expr(left, max);
            collect_struct_field_count_expr(right, max);
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Update { .. }
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    collect_struct_field_count_expr(expr, max);
                }
            }
        }
        P2IrExpr::FnVal { .. } => {}
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                collect_struct_field_count_expr(capture.expr(), max);
            }
        }
    }
}

fn collect_expr_local_refs(expr: &P2IrExpr, out: &mut HashSet<String>) {
    match expr {
        P2IrExpr::Local(name) => {
            out.insert(name.clone());
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => {}
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = part {
                    collect_expr_local_refs(expr, out);
                }
            }
        }
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            for arg in args {
                collect_expr_local_refs(arg, out);
            }
        }
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                collect_expr_local_refs(&field.value, out);
            }
        }
        P2IrExpr::Field { target, .. } => collect_expr_local_refs(target, out),
        P2IrExpr::HyloArraySameValue {
            left: target,
            right: index,
        }
        | P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::PairKey {
            left: target,
            right: index,
        }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            collect_expr_local_refs(target, out);
            collect_expr_local_refs(index, out);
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
            for e in elements {
                collect_expr_local_refs(e, out);
            }
            if let Some(cap) = capacity_expr {
                collect_expr_local_refs(cap, out);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                collect_expr_local_refs(cap, out);
            }
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            collect_expr_local_refs(target, out);
        }
        P2IrExpr::Update { name, .. } => {
            out.insert(name.clone());
        }
        P2IrExpr::Method { target, args, .. } => {
            collect_expr_local_refs(target, out);
            for arg in args {
                collect_expr_local_refs(arg, out);
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            collect_expr_local_refs(condition, out);
            collect_expr_local_refs(when_true, out);
            collect_expr_local_refs(when_false, out);
        }
        P2IrExpr::Logical { left, right, .. } | P2IrExpr::Binary { left, right, .. } => {
            collect_expr_local_refs(left, out);
            collect_expr_local_refs(right, out);
        }
        P2IrExpr::Not { value } => collect_expr_local_refs(value, out),
        P2IrExpr::FnVal { .. } => {}
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                collect_expr_local_refs(capture.expr(), out);
            }
        }
    }
}

/// If `condition` is exactly `Local(index) < bound_expr`, returns
/// `Some(&bound_expr)`.  Any other shape returns `None`, triggering the
/// inline-serial fallback.
fn parallel_for_clean_condition_bound<'a>(
    condition: &'a P2IrExpr,
    index: &str,
) -> Option<&'a P2IrExpr> {
    match condition {
        P2IrExpr::Binary {
            op: P2IrBinaryOp::LessThan,
            left,
            right,
        } => {
            if matches!(left.as_ref(), P2IrExpr::Local(name) if name == index) {
                Some(right.as_ref())
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Returns `true` iff the body contains `Assign { name: index, value: index + 1.0 }`
/// anywhere at the top level — the standard induction-variable step the chunk
/// loop will drive itself.  Any other step shape (or no step) returns `false`.
fn parallel_for_body_has_standard_index_step(body: &[P2IrStmt], index: &str) -> bool {
    body.iter().any(|stmt| is_standard_index_step(stmt, index))
}

/// Returns true for `Assign { name: index, value: index + 1.0 }` — the
/// standard induction-variable step the chunk loop drives itself.
fn is_standard_index_step(stmt: &P2IrStmt, index: &str) -> bool {
    matches!(
        stmt,
        P2IrStmt::Assign { name, value: P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left,
            right,
        } }
        if name == index
            && matches!(left.as_ref(), P2IrExpr::Local(n) if n == index)
            && matches!(right.as_ref(), P2IrExpr::Const(c) if *c == 1.0)
    )
}

/// Recognize a `while (iv < bound)` / `iv <= bound` loop whose body contains the
/// standard `iv = iv + 1` step. `iv` is then a non-negative integer induction
/// variable that can be carried as a native i64 shadow alongside its f64 slot, so
/// array indices and integer-mode uses read the integer directly. Returns the
/// counter name.
fn serial_induction_var<'a>(condition: &'a P2IrExpr, body: &[P2IrStmt]) -> Option<&'a str> {
    let iv = match condition {
        P2IrExpr::Binary {
            op: P2IrBinaryOp::LessThan | P2IrBinaryOp::LessThanOrEqual,
            left,
            ..
        } => match left.as_ref() {
            P2IrExpr::Local(name) => name.as_str(),
            _ => return None,
        },
        _ => return None,
    };
    body.iter()
        .any(|s| is_standard_index_step(s, iv))
        .then_some(iv)
}

fn static_index_expr_mentions_local(expr: &P2IrExpr, iv: &str) -> bool {
    match expr {
        P2IrExpr::Local(name) => name == iv,
        P2IrExpr::Binary { op, left, right }
            if matches!(
                op,
                P2IrBinaryOp::Add | P2IrBinaryOp::Sub | P2IrBinaryOp::Mul
            ) =>
        {
            static_index_expr_mentions_local(left, iv)
                || static_index_expr_mentions_local(right, iv)
        }
        _ => false,
    }
}

fn expr_mentions_local(expr: &P2IrExpr, local: &str) -> bool {
    match expr {
        P2IrExpr::Local(name) => name == local,
        P2IrExpr::Call { args, .. } | P2IrExpr::Intrinsic { args, .. } => {
            args.iter().any(|arg| expr_mentions_local(arg, local))
        }
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .any(|field| expr_mentions_local(&field.value, local)),
        P2IrExpr::Field { target, .. }
        | P2IrExpr::HyloArrayLength { target }
        | P2IrExpr::DynOwnPropertyNames { target, .. } => expr_mentions_local(target, local),
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. } => {
            expr_mentions_local(target, local) || expr_mentions_local(index, local)
        }
        P2IrExpr::PairKey { left, right }
        | P2IrExpr::HyloArraySameValue { left, right }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::Binary { left, right, .. } => {
            expr_mentions_local(left, local) || expr_mentions_local(right, local)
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
            elements
                .iter()
                .any(|element| expr_mentions_local(element, local))
                || capacity_expr
                    .as_ref()
                    .is_some_and(|expr| expr_mentions_local(expr, local))
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_ref()
            .is_some_and(|expr| expr_mentions_local(expr, local)),
        P2IrExpr::StringTemplate { parts } => parts
            .iter()
            .any(|part| matches!(part, StringTemplatePart::Number(expr) if expr_mentions_local(expr, local))),
        P2IrExpr::Update { name, .. } => name == local,
        P2IrExpr::Method { target, args, .. } => {
            expr_mentions_local(target, local)
                || args.iter().any(|arg| expr_mentions_local(arg, local))
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_mentions_local(condition, local)
                || expr_mentions_local(when_true, local)
                || expr_mentions_local(when_false, local)
        }
        P2IrExpr::Not { value } => expr_mentions_local(value, local),
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::FnVal { .. } => false,
        P2IrExpr::ClosureVal { captures, .. } => captures
            .iter()
            .any(|capture| expr_mentions_local(capture.expr(), local)),
    }
}

/// True if `expr` indexes an array or struct array directly by the local `iv`
/// (`arr[iv]`). Generic arrays and struct arrays deliberately keep this direct
/// gate: derived indices like `arr[iv * 3 + k]` do NOT match there because
/// carrying `iv` in `int_ivs` defeats SLP auto-vectorization of some hot loops.
///
/// Frontend-certified static dense-array indexes are narrower: their index has
/// already been proven S1 numeric/in-range, and `lower_static_index_expr_i64`
/// can consume add/sub/mul affine trees over carried IVs. For that S1-only path,
/// an IV mentioned anywhere in the affine static-index expression may request an
/// i64 shadow.
fn expr_uses_local_as_index(expr: &P2IrExpr, iv: &str) -> bool {
    match expr {
        P2IrExpr::Index { target, index } | P2IrExpr::StructIndex { target, index, .. } => {
            matches!(index.as_ref(), P2IrExpr::Local(n) if n == iv)
                || expr_uses_local_as_index(target, iv)
                || expr_uses_local_as_index(index, iv)
        }
        P2IrExpr::StaticArrayIndex { target, index } => {
            static_index_expr_mentions_local(index, iv) || expr_uses_local_as_index(target, iv)
        }
        P2IrExpr::StructField { target, index, .. } => {
            matches!(index.as_ref(), P2IrExpr::Local(n) if n == iv)
                || expr_uses_local_as_index(target, iv)
                || expr_uses_local_as_index(index, iv)
        }
        P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            expr_uses_local_as_index(left, iv) || expr_uses_local_as_index(right, iv)
        }
        P2IrExpr::Not { value } => expr_uses_local_as_index(value, iv),
        P2IrExpr::Field { target, .. } => expr_uses_local_as_index(target, iv),
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            args.iter().any(|a| expr_uses_local_as_index(a, iv))
        }
        P2IrExpr::Method { target, args, .. } => {
            expr_uses_local_as_index(target, iv)
                || args.iter().any(|a| expr_uses_local_as_index(a, iv))
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_uses_local_as_index(condition, iv)
                || expr_uses_local_as_index(when_true, iv)
                || expr_uses_local_as_index(when_false, iv)
        }
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .any(|f| expr_uses_local_as_index(&f.value, iv)),
        P2IrExpr::Array {
            elements,
            capacity_expr,
            ..
        } => {
            elements.iter().any(|e| expr_uses_local_as_index(e, iv))
                || capacity_expr
                    .as_ref()
                    .is_some_and(|c| expr_uses_local_as_index(c, iv))
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_ref()
            .is_some_and(|c| expr_uses_local_as_index(c, iv)),
        _ => false,
    }
}

/// True if any statement in `body` indexes directly by `iv` (read or write),
/// recursing into nested blocks/branches/loops.
fn body_uses_local_as_index(body: &[P2IrStmt], iv: &str) -> bool {
    let static_index_shadow_locals = collect_static_index_shadow_locals(body);
    body.iter().any(|stmt| match stmt {
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Let { name, value } => {
            expr_uses_local_as_index(value, iv)
                || (static_index_shadow_locals.contains(name.as_str())
                    && static_index_expr_mentions_local(value, iv))
        }
        P2IrStmt::Assign { value, .. } | P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
            expr_uses_local_as_index(value, iv)
        }
        P2IrStmt::Call { args, .. } => args.iter().any(|a| expr_uses_local_as_index(a, iv)),
        P2IrStmt::AssignField { target, value, .. } => {
            expr_uses_local_as_index(target, iv) || expr_uses_local_as_index(value, iv)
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
            static_index_expr_mentions_local(index, iv)
                || expr_uses_local_as_index(target, iv)
                || expr_uses_local_as_index(value, iv)
        }
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => {
            matches!(index, P2IrExpr::Local(n) if n == iv)
                || expr_uses_local_as_index(target, iv)
                || expr_uses_local_as_index(index, iv)
                || expr_uses_local_as_index(value, iv)
        }
        P2IrStmt::Method { target, args, .. } => {
            expr_uses_local_as_index(target, iv)
                || args.iter().any(|a| expr_uses_local_as_index(a, iv))
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            expr_uses_local_as_index(target, iv) || expr_uses_local_as_index(value, iv)
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            expr_uses_local_as_index(target, iv)
                || values
                    .iter()
                    .any(|v| expr_uses_local_as_index(&v.value, iv))
        }
        P2IrStmt::Block { body } => body_uses_local_as_index(body, iv),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            expr_uses_local_as_index(condition, iv)
                || body_uses_local_as_index(then_body, iv)
                || body_uses_local_as_index(else_body, iv)
        }
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::ParallelFor {
            condition, body, ..
        } => expr_uses_local_as_index(condition, iv) || body_uses_local_as_index(body, iv),
        P2IrStmt::DoWhile { body, condition } => {
            body_uses_local_as_index(body, iv) || expr_uses_local_as_index(condition, iv)
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => body_uses_local_as_index(try_body, iv) || body_uses_local_as_index(catch_body, iv),
        P2IrStmt::Break | P2IrStmt::Continue => false,
    })
}

/// True if `iv` feeds an expression assigned to a scalar that the whole-function
/// integer-scalar proof already certified. This requests the same serial i64 IV
/// shadow used by index lowering, but only when the consumer is a proven S1
/// integer lane. Generic numeric, dynamic, and HyloValue paths do not read this
/// predicate.
fn body_uses_local_for_integer_carry(
    body: &[P2IrStmt],
    iv: &str,
    fn_name: &str,
    value_tables: &InkwellValueTables,
) -> bool {
    let Some(integer_scalars) = value_tables.integer_scalars.get(fn_name) else {
        return false;
    };
    body.iter().any(|stmt| match stmt {
        P2IrStmt::DebugLine { .. } => false,
        P2IrStmt::Let { name, value } | P2IrStmt::Assign { name, value } => {
            integer_scalars.contains(name.as_str()) && expr_mentions_local(value, iv)
        }
        P2IrStmt::Block { body } => {
            body_uses_local_for_integer_carry(body, iv, fn_name, value_tables)
        }
        P2IrStmt::If {
            then_body,
            else_body,
            ..
        } => {
            body_uses_local_for_integer_carry(then_body, iv, fn_name, value_tables)
                || body_uses_local_for_integer_carry(else_body, iv, fn_name, value_tables)
        }
        P2IrStmt::While { body, .. } | P2IrStmt::ParallelFor { body, .. } => {
            body_uses_local_for_integer_carry(body, iv, fn_name, value_tables)
        }
        P2IrStmt::DoWhile { body, .. } => {
            body_uses_local_for_integer_carry(body, iv, fn_name, value_tables)
        }
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => {
            body_uses_local_for_integer_carry(try_body, iv, fn_name, value_tables)
                || body_uses_local_for_integer_carry(catch_body, iv, fn_name, value_tables)
        }
        P2IrStmt::Call { .. }
        | P2IrStmt::AssignField { .. }
        | P2IrStmt::AssignIndex { .. }
        | P2IrStmt::StaticAssignIndex { .. }
        | P2IrStmt::StaticAssignIndexNoLength { .. }
        | P2IrStmt::AssignStructField { .. }
        | P2IrStmt::Method { .. }
        | P2IrStmt::StaticArrayPush { .. }
        | P2IrStmt::StructArrayPush { .. }
        | P2IrStmt::StructArrayPushFields { .. }
        | P2IrStmt::Return { .. }
        | P2IrStmt::Throw { .. }
        | P2IrStmt::Break
        | P2IrStmt::Continue => false,
    })
}

// ---------------------------------------------------------------------------
// Compile-time parallel profitability model
// ---------------------------------------------------------------------------
//
// Every `P2IrStmt::ParallelFor` on the clean/outlined path is evaluated
// against this model *at compile time* (i.e. during IR lowering, not at
// runtime).  The model uses only facts already present in the IR node — field
// lists, body op count, and the presence of writes — to classify each loop as
// either eligible or ineligible for parallel dispatch.  The runtime does
// nothing more than a cheap `length > break_even_trip` branch for eligible
// loops; ineligible loops are statically forced to the serial path.
//
// Tuning knobs (all named constants, all documented):

/// Minimum arithmetic intensity (ops/byte) for a loop body to be considered
/// compute-bound.  Below this the loop spends more time waiting for memory
/// than doing arithmetic, and parallelism only adds false-sharing and
/// fork/join overhead.  Calibrated so that zoo's `stepMovement` (1 add per
/// element, 3 accessed f64 fields → ~0.04 ops/byte) is classified
/// memory-bound, while a genuine compute-heavy loop like nbody's inner-body
/// (~10+ ops, 3 fields → ~0.4+ ops/byte for the outer loop) can cross it.
/// Raise to tighten the gate; lower to allow more loops to go parallel.
const MEMORY_BOUND_INTENSITY: f64 = 0.5;

/// Cache-line size in bytes.  Used by the false-sharing risk predicate:
/// when multiple struct-array elements fit in one cache line AND the body
/// writes fields, adjacent workers contend on the same cache lines.
const CACHE_LINE_BYTES: u64 = 64;

/// Approximate cost of fork/join overhead expressed in element-iterations.
/// When the per-element serial cost is 1 ns and fork/join costs ~5 µs,
/// we need at least 5 000 elements to amortize.  This constant is the
/// pre-divided break-even count for a body with `BREAK_EVEN_REF_OPS`
/// arithmetic ops (one reference op ≈ 1 ns at 1 GHz, conservative).
/// For a body with more ops the true break-even is proportionally lower;
/// for a body with fewer ops it is higher — but those bodies are filtered
/// out by the intensity gate before reaching the trip-count check.
/// Calibrate against real workloads.  Starting value: 512, which is
/// deliberately above nbody's 48-element count so nbody stays serial
/// until its layout improves.
const FORK_JOIN_BREAK_EVEN_TRIP: i64 = 512;

/// Summary of the compile-time profitability assessment for one parallel-for.
#[derive(Clone, Debug)]
struct ParallelProfitability {
    /// Approximate count of arithmetic/logical/comparison/intrinsic operations
    /// in the body per outer-loop element.  Nested inner loops whose bound
    /// equals the outer collection's length are multiplied by a representative
    /// factor; unknown inner bounds are treated as a fixed multiplier
    /// `UNKNOWN_INNER_TRIP_FACTOR` (conservatively large so they read as
    /// compute-heavy).
    per_element_ops: u64,
    /// Memory bytes accessed per element: `(distinct_read_fields +
    /// distinct_write_fields) * 8 + INDEX_LOAD_BYTES`.  A lower bound; it
    /// does not account for field overlap between reads and writes (that is
    /// the conservative direction — too many bytes means intensity is
    /// understated, which prefers serial, which is safe).
    bytes_per_element: u64,
    /// Arithmetic intensity = per_element_ops / bytes_per_element (as f64).
    arithmetic_intensity: f64,
    /// Element size in the struct-array layout: `fields.len() * 8` bytes.
    element_size_bytes: u64,
    /// True when the layout is AoS inline-record, the element is smaller than
    /// a cache line (multiple elements per line), and the body writes at least
    /// one field.  Under these conditions adjacent workers' writes fall on the
    /// same cache lines, causing false sharing.
    false_sharing_risk: bool,
    /// Whether the loop is eligible for parallel dispatch.  False when
    /// memory-bound OR false-sharing-risk OR per_element_ops is so low that
    /// no trip count can amortize fork/join.
    eligible: bool,
    /// Human-readable reason for the eligibility decision.
    reason: String,
    /// Compile-time dispatch decision emitted as a report line.
    decision: String,
}

// KNOWN_INNER_TRIP_FACTOR would apply when the inner trip count is
// derivable from the outer collection length (O(n^2) body, e.g. nbody).
// Currently unused because the op-count walk uses UNKNOWN_INNER_TRIP_FACTOR
// conservatively for all nested loops; the distinction becomes relevant if
// we add context-passing to the walker.  Reserved for future use.

/// Multiplier for inner loops whose trip count is not statically derivable
/// from the outer collection length.  Conservative-large so an unknown nested
/// loop is treated as compute-heavy rather than memory-bound.
const UNKNOWN_INNER_TRIP_FACTOR: u64 = 32;

/// Overhead bytes charged for the index variable and loop-invariant bounds
/// loads that are not captured in the field list.
const INDEX_LOAD_BYTES: u64 = 8;

/// Count the approximate number of arithmetic/logical/comparison/intrinsic
/// operations in a parallel-for body, per outer-loop element.  Recursion
/// through statements and expressions; inner loops contribute their op count
/// multiplied by a representative trip factor (see constants above).
fn count_ops_in_body(body: &[P2IrStmt]) -> u64 {
    body.iter().map(count_ops_in_stmt).sum()
}

fn count_ops_in_stmt(stmt: &P2IrStmt) -> u64 {
    match stmt {
        // Metadata only: no instruction, no operand, no local.
        P2IrStmt::DebugLine { .. } => 0,
        P2IrStmt::Let { value, .. }
        | P2IrStmt::Assign { value, .. }
        | P2IrStmt::Return { value }
        | P2IrStmt::Throw { value } => count_ops_in_expr(value),
        P2IrStmt::AssignField { target, value, .. } => {
            count_ops_in_expr(target) + count_ops_in_expr(value)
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
        } => count_ops_in_expr(target) + count_ops_in_expr(index) + count_ops_in_expr(value),
        P2IrStmt::AssignStructField {
            target,
            index,
            value,
            ..
        } => count_ops_in_expr(target) + count_ops_in_expr(index) + count_ops_in_expr(value),
        P2IrStmt::Call { args, .. } => args.iter().map(count_ops_in_expr).sum::<u64>() + 1,
        P2IrStmt::Method { target, args, .. } => {
            count_ops_in_expr(target) + args.iter().map(count_ops_in_expr).sum::<u64>() + 1
        }
        P2IrStmt::StaticArrayPush { target, value }
        | P2IrStmt::StructArrayPush { target, value, .. } => {
            count_ops_in_expr(target) + count_ops_in_expr(value) + 1
        }
        P2IrStmt::StructArrayPushFields { target, values, .. } => {
            count_ops_in_expr(target)
                + values
                    .iter()
                    .map(|f| count_ops_in_expr(&f.value))
                    .sum::<u64>()
                + 1
        }
        P2IrStmt::Block { body } => count_ops_in_body(body),
        P2IrStmt::If {
            condition,
            then_body,
            else_body,
        } => {
            // Count the condition (1 comparison) plus the average of both branches.
            let then_ops = count_ops_in_body(then_body);
            let else_ops = count_ops_in_body(else_body);
            1 + count_ops_in_expr(condition) + then_ops.max(else_ops)
        }
        // Inner while loops: multiply body ops by a representative factor.
        // If the condition is `local < bound` we cannot easily determine the
        // exact inner trip count at the outer-loop level, so we use
        // UNKNOWN_INNER_TRIP_FACTOR as a conservative estimate.  For the
        // special case where the inner bound is the outer collection length
        // (O(n^2)) we would ideally use KNOWN_INNER_TRIP_FACTOR; we do not
        // attempt to identify that case here because it would require
        // cross-loop context.  The conservative estimate is safe: it biases
        // toward compute-heavy, which never turns a profitable loop into a
        // serialized one.
        P2IrStmt::While {
            condition, body, ..
        }
        | P2IrStmt::DoWhile { body, condition } => {
            (count_ops_in_expr(condition) + count_ops_in_body(body)) * UNKNOWN_INNER_TRIP_FACTOR
        }
        P2IrStmt::ParallelFor {
            condition, body, ..
        } => (count_ops_in_expr(condition) + count_ops_in_body(body)) * UNKNOWN_INNER_TRIP_FACTOR,
        P2IrStmt::TryCatch {
            try_body,
            catch_body,
            ..
        } => count_ops_in_body(try_body).max(count_ops_in_body(catch_body)),
        P2IrStmt::Break | P2IrStmt::Continue => 0,
    }
}

fn count_ops_in_expr(expr: &P2IrExpr) -> u64 {
    match expr {
        // Leaves: no arithmetic.
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap => 0,
        P2IrExpr::StringTemplate { parts } => parts
            .iter()
            .map(|p| {
                if let crate::codegen_ir::StringTemplatePart::Number(expr) = p {
                    1 + count_ops_in_expr(expr)
                } else {
                    0
                }
            })
            .sum(),
        // Each Binary/Logical is 1 op plus children.
        P2IrExpr::Binary { left, right, .. } | P2IrExpr::Logical { left, right, .. } => {
            1 + count_ops_in_expr(left) + count_ops_in_expr(right)
        }
        // Not is 1 comparison.
        P2IrExpr::Not { value } => 1 + count_ops_in_expr(value),
        // Conditional: 1 test + max branch.
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            1 + count_ops_in_expr(condition)
                + count_ops_in_expr(when_true).max(count_ops_in_expr(when_false))
        }
        // Intrinsics count as 1 op each (they map to a single libm/LLVM intrinsic).
        P2IrExpr::Intrinsic { args, .. } => 1 + args.iter().map(count_ops_in_expr).sum::<u64>(),
        // Update is 1 add (pre/post-increment).
        P2IrExpr::Update { .. } => 1,
        // Field/index reads: no arithmetic, just a memory load.
        P2IrExpr::Field { target, .. } => count_ops_in_expr(target),
        P2IrExpr::StructField { target, index, .. }
        | P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index } => {
            count_ops_in_expr(target) + count_ops_in_expr(index)
        }
        P2IrExpr::StructIndex { target, index, .. } => {
            count_ops_in_expr(target) + count_ops_in_expr(index)
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            1 + count_ops_in_expr(left) + count_ops_in_expr(right)
        }
        P2IrExpr::PairKey { left, right } => count_ops_in_expr(left) + count_ops_in_expr(right),
        // Calls: 1 for the call itself.
        P2IrExpr::Call { args, .. } | P2IrExpr::Method { args, .. } => {
            1 + args.iter().map(count_ops_in_expr).sum::<u64>()
        }
        // Constructors: no arithmetic in the construct itself (stores).
        P2IrExpr::Record { fields, .. } => fields.iter().map(|f| count_ops_in_expr(&f.value)).sum(),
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
            elements.iter().map(count_ops_in_expr).sum::<u64>()
                + capacity_expr.as_deref().map_or(0, count_ops_in_expr)
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            capacity_expr.as_deref().map_or(0, count_ops_in_expr)
        }
        P2IrExpr::HyloArrayLength { target } | P2IrExpr::DynOwnPropertyNames { target, .. } => {
            count_ops_in_expr(target)
        }
        P2IrExpr::FnVal { .. } => 1,
        P2IrExpr::ClosureVal { captures, .. } => {
            1 + captures
                .iter()
                .map(|capture| count_ops_in_expr(capture.expr()))
                .sum::<u64>()
        }
    }
}

/// Compute the compile-time profitability assessment for a parallel-for.
///
/// `read_fields` and `write_fields` come directly from the IR node.
/// `body` is the loop body (used for op counting and for identifying
/// body-level struct-array field accesses that may not appear in the
/// explicit field lists).
/// `all_fields` is the total field count of the struct-array target (used
/// to derive element size in the AoS inline-record layout).
fn parallel_for_profitability(
    function_name: &str,
    loop_index: u32,
    read_fields: &[String],
    write_fields: &[String],
    body: &[P2IrStmt],
    all_struct_fields: usize,
) -> ParallelProfitability {
    // --- op count ---
    // Count excluding the index step (the chunk drives the index itself;
    // the step instruction is stripped from the body).
    let body_without_index_step: Vec<&P2IrStmt> = body
        .iter()
        .filter(|s| {
            // The standard index step is `i = i + 1`; identify it as a no-op
            // for cost purposes since the chunk emits its own induction variable.
            // We approximate: Assign stmts whose value is a single Binary Add
            // of the form `Local + Const(1)` are the index step.
            !matches!(s,
                P2IrStmt::Assign { value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    right,
                    ..
                }, .. }
                if matches!(right.as_ref(), P2IrExpr::Const(c) if *c == 1.0)
            )
        })
        .collect();

    let per_element_ops: u64 = body_without_index_step
        .iter()
        .map(|s| count_ops_in_stmt(s))
        .sum::<u64>()
        .max(1); // at least 1 to avoid divide-by-zero

    // --- bytes per element ---
    // Collect distinct field names from both lists; each is one f64 (8 bytes).
    let mut distinct_fields: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for f in read_fields {
        distinct_fields.insert(f.as_str());
    }
    for f in write_fields {
        distinct_fields.insert(f.as_str());
    }
    let bytes_per_element: u64 = (distinct_fields.len() as u64) * 8 + INDEX_LOAD_BYTES;

    // --- arithmetic intensity ---
    let arithmetic_intensity: f64 = per_element_ops as f64 / bytes_per_element as f64;

    // --- element size (AoS inline-record layout) ---
    // all_struct_fields * 8 bytes; this is what the layout stores per element.
    let element_size_bytes: u64 = (all_struct_fields as u64) * 8;

    // --- false-sharing risk ---
    // Risk is present when:
    //   (a) layout is AoS inline-record (always true for StructArray in this backend),
    //   (b) element_size_bytes < CACHE_LINE_BYTES (multiple elements per cache line),
    //   (c) the body writes at least one field (write_fields is non-empty).
    let false_sharing_risk = element_size_bytes < CACHE_LINE_BYTES && !write_fields.is_empty();

    // --- eligibility ---
    let (eligible, reason) = if arithmetic_intensity < MEMORY_BOUND_INTENSITY {
        (false, "memory-bound".to_string())
    } else if false_sharing_risk {
        (false, "false-sharing-risk".to_string())
    } else {
        (true, "compute-bound-eligible".to_string())
    };

    // --- decision ---
    // Eligible loops still need a runtime trip-count check; ineligible loops
    // are always serial (the caller never emits a parallel_block).
    let decision = if eligible {
        format!("parallel-above-trip:{}", FORK_JOIN_BREAK_EVEN_TRIP)
    } else {
        "serial".to_string()
    };

    // Emit the auditable report line.
    eprintln!(
        "native-parallel-profitability function={} loop={} per-element-ops={} bytes={} \
         intensity={:.3} element-size={} eligible={} reason={} decision={}",
        function_name,
        loop_index,
        per_element_ops,
        bytes_per_element,
        arithmetic_intensity,
        element_size_bytes,
        if eligible { "yes" } else { "no" },
        reason,
        decision,
    );

    ParallelProfitability {
        per_element_ops,
        bytes_per_element,
        arithmetic_intensity,
        element_size_bytes,
        false_sharing_risk,
        eligible,
        reason,
        decision,
    }
}

/// Outline the proven loop body into a standalone chunk function
/// `hylo_parallel_chunk_<loop_id>(start: i64, end: i64, ctx: *anyopaque) -> f64`
/// and dispatch it based on the compile-time profitability decision:
///
/// - `eligible = false`: the loop is memory-bound or has false-sharing risk;
///   the chunk is emitted for vectorization metadata but called directly
///   (serial) unconditionally — the parallel block is never materialized.
/// - `eligible = true`: a runtime branch dispatches to `hylo_parallel_dispatch`
///   when `trip_count > FORK_JOIN_BREAK_EVEN_TRIP`, otherwise serial.
///
/// **Context-pointer ABI**: captures travel through a stack-allocated
/// `[N x f64]` array rather than as individual f64 params (matches the Zig
/// dispatch signature).
///
/// `captures` is the sorted list of capture names (result of
/// `collect_parallel_for_captures`).  `bound_expr` is the trip-count
/// expression extracted from the clean condition.  `eligible` is the
/// compile-time profitability verdict.
#[allow(clippy::too_many_arguments)]
fn lower_parallel_for_as_chunk<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    caller: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    index: &str,
    body: &[P2IrStmt],
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    captures: &[String],
    bound_expr: &P2IrExpr,
    loop_id: &str,
    eligible: bool,
    parent_soa_set: HashSet<String>,
    // B5 step 3b: the body allocates only iteration-local transients. When true, the
    // chunk routes arena allocations to the worker's private arena (selected from the
    // worker_id param), resets that arena each iteration, and is NOT tagged with
    // `llvm.loop.parallel_accesses` (the per-iteration bump is loop-carried, so the
    // body is parallel across workers but must not be marked vectorizable within one).
    frame_scoped: bool,
) -> Result<(), InkwellBackendError> {
    let i64_type = context.i64_type();
    let ptr_type = context.ptr_type(AddressSpace::default());

    // --- 1. Build the chunk function type: (i64, i64, *anyopaque, i64) -> f64 ---
    // The context pointer ABI: captures travel through a stack-allocated struct
    // rather than as individual f64 params.  The trailing i64 is the worker_id
    // (B5): the worker slot running this chunk (0 = calling thread), which selects
    // the per-worker arena for lock-free allocation. This matches the Zig dispatch
    // signature `fn (i64, i64, *anyopaque, i64) callconv(.C) void`.
    let chunk_fn_type = f64_type.fn_type(
        &[
            i64_type.into(),
            i64_type.into(),
            ptr_type.into(),
            i64_type.into(),
        ],
        false,
    );
    let chunk_name = format!("hylo_parallel_chunk_{loop_id}");
    let chunk_fn = module.add_function(&chunk_name, chunk_fn_type, None);

    // --- 2. Save the current insert position so we can restore it after
    //        building the chunk body (builder is shared). ---
    let caller_insert = builder.get_insert_block();

    // --- 3. Emit chunk entry: allocas for index + captures, load from ctx ---
    let chunk_entry = context.append_basic_block(chunk_fn, "chunk.entry");
    builder.position_at_end(chunk_entry);

    let start_param = chunk_fn.get_nth_param(0).unwrap().into_int_value();
    let end_param = chunk_fn.get_nth_param(1).unwrap().into_int_value();
    let ctx_param = chunk_fn.get_nth_param(2).unwrap().into_pointer_value();

    // index slot (i64, counts iterations as integers)
    let index_slot_i64 = builder.build_alloca(i64_type, "chunk.index")?;
    builder.build_store(index_slot_i64, start_param)?;

    // f64 slot for the index (the body's locals map expects a f64 PointerValue)
    let index_slot_f64 = builder.build_alloca(f64_type, index)?;
    {
        let start_f64 =
            builder.build_signed_int_to_float(start_param, f64_type, "chunk.start_f64")?;
        builder.build_store(index_slot_f64, start_f64)?;
    }

    // Capture slots: load each f64 from ctx[field_index] and store into a
    // local alloca.  The ctx pointer treats the struct as `[N x f64]`; we GEP
    // by element index so the layout matches the caller's alloca exactly.
    let mut chunk_locals: HashMap<String, PointerValue<'ctx>> = HashMap::new();
    chunk_locals.insert(index.to_string(), index_slot_f64);
    for (cap_index, cap_name) in captures.iter().enumerate() {
        // GEP: ctx as [N x f64]*, index cap_index.
        let gep = unsafe {
            builder.build_in_bounds_gep(
                f64_type,
                ctx_param,
                &[i64_type.const_int(cap_index as u64, false)],
                &format!("ctx.{cap_name}.ptr"),
            )?
        };
        let val = builder
            .build_load(f64_type, gep, &format!("ctx.{cap_name}"))?
            .into_float_value();
        let slot = builder.build_alloca(f64_type, cap_name.as_str())?;
        builder.build_store(slot, val)?;
        chunk_locals.insert(cap_name.clone(), slot);
    }

    // B5 step 3b: when the body allocates iteration-local transients, resolve this
    // worker's private arena once from the worker_id (chunk param 3). Every arena
    // allocation lowered in the body routes here instead of the process-global arena,
    // so concurrent workers never contend on a shared bump pointer. The arena is reset
    // to offset 0 at the top of each iteration below (frame-scoped within the chunk).
    let worker_arena: Option<WorkerArena<'ctx>> = if frame_scoped {
        let worker_id = chunk_fn.get_nth_param(3).unwrap().into_int_value();
        Some(worker_arena_at_chunk_entry(
            context, module, builder, worker_id,
        )?)
    } else {
        None
    };

    // --- 4. Emit the [start, end) counting loop ---
    let blocks_before_loop: HashSet<BasicBlock<'ctx>> =
        chunk_fn.get_basic_blocks().into_iter().collect();

    let loop_header = context.append_basic_block(chunk_fn, "chunk.header");
    let loop_body_block = context.append_basic_block(chunk_fn, "chunk.body");
    let loop_exit = context.append_basic_block(chunk_fn, "chunk.exit");

    builder.build_unconditional_branch(loop_header)?;

    // header: if index_i64 < end, enter body
    builder.position_at_end(loop_header);
    let cur_idx = builder
        .build_load(i64_type, index_slot_i64, "chunk.cur_idx")?
        .into_int_value();
    let in_range = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        cur_idx,
        end_param,
        "chunk.in_range",
    )?;
    builder.build_conditional_branch(in_range, loop_body_block, loop_exit)?;

    // body: emit original statements, skipping the index-step assignment
    builder.position_at_end(loop_body_block);
    // B5 step 3b: reset the per-worker arena to offset 0 at the top of each iteration.
    // Placed at the body head (not the latch) so it runs on every iteration including
    // those that `continue` (which branch straight to the header). The previous
    // iteration's transients are dead at this point (frontend frame-scoped proof), so
    // overwriting them is sound; this bounds the worker arena to one iteration's worth.
    if let Some(w) = worker_arena {
        reset_worker_arena(context, builder, w)?;
    }
    let owned_body: Vec<P2IrStmt> = body
        .iter()
        .filter(|stmt| !is_standard_index_step(stmt, index))
        .cloned()
        .collect();

    // SoA coherence for outlined chunk functions: the chunk function has a
    // different LLVM name than its parent (`hylo_parallel_chunk_{loop_id}` vs
    // the parent function name).  `is_soa_target` looks up locals by LLVM
    // function name, so captured SoA variables would be misidentified as AoS
    // unless we register the chunk's own entry in `soa_locals`.  Clone the
    // value tables and inject the chunk name → parent SoA set before lowering
    // the chunk body.
    let chunk_value_tables_owned: InkwellValueTables;
    let chunk_value_tables: &InkwellValueTables = if !parent_soa_set.is_empty() {
        let mut vt = value_tables.clone();
        // Inject the chunk name into soa_locals so is_soa_target resolves
        // captured SoA variables correctly inside the chunk body.
        let parent_soa_set_clone = parent_soa_set.clone();
        vt.soa_locals.insert(chunk_name.clone(), parent_soa_set);
        // Also propagate the parent function's capacity map into the chunk so
        // soa_cap_for_target can supply constant capacities inside the chunk.
        // The chunk captures variables by value from the parent frame; those
        // captured SoA locals have the same compile-time capacity.
        let parent_fn_name = caller.get_name().to_str().unwrap_or("");
        if let Some(parent_caps) = vt.soa_capacities.get(parent_fn_name).cloned() {
            // Filter to only the SoA locals captured in this chunk.
            let chunk_caps: HashMap<String, u64> = parent_caps
                .into_iter()
                .filter(|(name, _)| parent_soa_set_clone.contains(name.as_str()))
                .collect();
            if !chunk_caps.is_empty() {
                vt.soa_capacities.insert(chunk_name.clone(), chunk_caps);
            }
        }
        chunk_value_tables_owned = vt;
        &chunk_value_tables_owned
    } else {
        value_tables
    };

    // Build the int_ivs map for the chunk body: the loop index variable has a
    // proven i64 induction variable slot.  Passing this map to lower_statements
    // lets StructField / AssignStructField GEPs use the i64 directly, eliminating
    // the fptoui round-trip that defeats LLVM's loop vectorizer IV recognition.
    let mut chunk_int_ivs: HashMap<String, PointerValue<'ctx>> = HashMap::new();
    chunk_int_ivs.insert(index.to_string(), index_slot_i64);

    lower_statements(
        context,
        module,
        builder,
        f64_type,
        chunk_fn,
        functions,
        chunk_value_tables,
        &owned_body,
        &mut chunk_locals,
        Some(loop_exit),
        Some(loop_header),
        None,
        &chunk_int_ivs,
        worker_arena,
        None,
    )?;

    // latch: advance both the i64 counter and the f64 slot, branch to header
    if !current_block_is_terminated(builder) {
        let next_idx = builder.build_int_add(
            builder
                .build_load(i64_type, index_slot_i64, "chunk.idx_load")?
                .into_int_value(),
            i64_type.const_int(1, false),
            "chunk.next_idx",
        )?;
        builder.build_store(index_slot_i64, next_idx)?;
        let next_f64 = builder.build_signed_int_to_float(next_idx, f64_type, "chunk.next_f64")?;
        builder.build_store(index_slot_f64, next_f64)?;
        builder.build_unconditional_branch(loop_header)?;
    }

    // exit: return 0.0
    builder.position_at_end(loop_exit);
    builder.build_return(Some(&f64_type.const_zero()))?;

    // --- 5. Tag the chunk loop with access-group + llvm.loop.parallel_accesses ---
    // Skipped on the frame-scoped path: the per-iteration arena bump (load/add/store
    // on the worker offset cell) is loop-carried, so marking the loop's memory accesses
    // as parallel would invite LLVM to reorder allocations across iterations. The loop
    // is still parallel ACROSS workers (disjoint blocks, private per-worker arenas);
    // it simply must not be auto-vectorized WITHIN a worker.
    if !frame_scoped {
        let access_group = context.metadata_node(&[]);
        let access_group_kind = context.get_kind_id("llvm.access.group");
        let mut loop_blocks_chunk: Vec<BasicBlock<'ctx>> = Vec::new();
        for block in chunk_fn.get_basic_blocks() {
            if block == loop_exit || blocks_before_loop.contains(&block) {
                continue;
            }
            loop_blocks_chunk.push(block);
            for instruction in block.get_instructions() {
                if instruction_is_arena_memory_access(instruction) {
                    let _ = instruction.set_metadata(access_group, access_group_kind);
                }
            }
        }
        let loop_md = build_parallel_loop_id_metadata(context, access_group, loop_id);
        let loop_kind = context.get_kind_id("llvm.loop");
        for block in &loop_blocks_chunk {
            if let Some(terminator) = block.get_terminator() {
                if branch_targets_block(terminator, loop_header) {
                    let _ = terminator.set_metadata(loop_md, loop_kind);
                }
            }
        }
    }

    // --- 6. Restore the caller's insert position ---
    if let Some(caller_block) = caller_insert {
        builder.position_at_end(caller_block);
    }

    // --- 7. In the caller: evaluate the bound, build the ctx struct, then
    //        either call the chunk directly (serial, below grain) or call
    //        hylo_parallel_dispatch (above grain). ---

    // Evaluate the bound once in the caller (it is a f64 local like any other). This
    // runs on the calling thread outside any chunk, so it never routes to a worker
    // arena: None.
    let bound_f64 = lower_expr(
        context,
        module,
        builder,
        f64_type,
        caller,
        bound_expr,
        locals,
        functions,
        value_tables,
        &HashMap::new(),
        None,
        None,
    )?;
    let end_i64 = builder.build_float_to_signed_int(bound_f64, i64_type, "chunk.end")?;

    // Build the context struct: alloca [N x f64] and store each capture.
    // Even when there are zero captures the alloca degenerates to a zero-byte
    // allocation and the pointer is never dereferenced by the chunk, so it is
    // always safe to pass.
    let ctx_alloca: PointerValue<'ctx> = if captures.is_empty() {
        // Zero-capture case: alloca a single i8 as a dummy ctx; it will never
        // be read by the chunk.
        let i8_type = context.i8_type();
        builder.build_alloca(i8_type, "ctx.empty")?
    } else {
        let arr_type = f64_type.array_type(captures.len() as u32);
        let ctx_alloca = builder.build_alloca(arr_type, "ctx.captures")?;
        for (cap_index, cap_name) in captures.iter().enumerate() {
            let slot = *locals
                .get(cap_name.as_str())
                .ok_or_else(|| InkwellBackendError::MissingLocal(cap_name.clone()))?;
            let val = builder
                .build_load(f64_type, slot, &format!("cap_{cap_name}"))?
                .into_float_value();
            // GEP into [N x f64]*: indices are (0, cap_index).
            let gep = unsafe {
                builder.build_in_bounds_gep(
                    f64_type,
                    ctx_alloca,
                    &[i64_type.const_int(cap_index as u64, false)],
                    &format!("ctx.{cap_name}.field"),
                )?
            };
            builder.build_store(gep, val)?;
        }
        ctx_alloca
    };

    // Obtain the chunk function pointer as an i8* (the type `hylo_parallel_dispatch` expects).
    let chunk_ptr = chunk_fn.as_global_value().as_pointer_value();

    // Dispatch gate — derived from the compile-time profitability model:
    //
    //   eligible = false (memory-bound or false-sharing risk):
    //     Always call the chunk directly on the calling thread; the
    //     parallel block is never materialized.  This is the path zoo's
    //     stepMovement takes: AoS layout, 1-add body, low intensity.
    //
    //   eligible = true (compute-bound, no false-sharing risk):
    //     Runtime branch on trip count:
    //       end_i64 <= FORK_JOIN_BREAK_EVEN_TRIP → serial call
    //       end_i64 >  FORK_JOIN_BREAK_EVEN_TRIP → hylo_parallel_dispatch
    //
    if eligible {
        let threshold = i64_type.const_int(FORK_JOIN_BREAK_EVEN_TRIP as u64, false);
        let use_serial = builder.build_int_compare(
            inkwell::IntPredicate::SLE,
            end_i64,
            threshold,
            "chunk.serial_path",
        )?;

        let serial_block = context.append_basic_block(caller, "chunk.dispatch.serial");
        let parallel_block = context.append_basic_block(caller, "chunk.dispatch.parallel");
        let after_dispatch = context.append_basic_block(caller, "chunk.dispatch.after");
        builder.build_conditional_branch(use_serial, serial_block, parallel_block)?;

        // Serial path: call chunk(0, end, ctx) directly.
        builder.position_at_end(serial_block);
        builder.build_call(
            chunk_fn,
            &[
                i64_type.const_zero().into(),
                end_i64.into(),
                ctx_alloca.into(),
                i64_type.const_zero().into(),
            ],
            "chunk.serial_call",
        )?;
        builder.build_unconditional_branch(after_dispatch)?;

        // Parallel path: call hylo_parallel_dispatch(chunk_ptr, end, ctx).
        builder.position_at_end(parallel_block);
        let dispatch_fn = declare_hylo_parallel_dispatch(module, context);
        builder.build_call(
            dispatch_fn,
            &[chunk_ptr.into(), end_i64.into(), ctx_alloca.into()],
            "chunk.parallel_call",
        )?;
        builder.build_unconditional_branch(after_dispatch)?;

        builder.position_at_end(after_dispatch);
    } else {
        // Ineligible: always serial.  A single direct call; no parallel block.
        builder.build_call(
            chunk_fn,
            &[
                i64_type.const_zero().into(),
                end_i64.into(),
                ctx_alloca.into(),
                i64_type.const_zero().into(),
            ],
            "chunk.serial_call",
        )?;
    }
    Ok(())
}

/// Declare (or look up) `hylo_parallel_dispatch` on the module:
///   void hylo_parallel_dispatch(chunk: *anyopaque, count: i64, ctx: *anyopaque)
///
/// The Zig runtime exports this symbol; the LLVM module calls it directly.
fn declare_hylo_parallel_dispatch<'ctx>(
    module: &Module<'ctx>,
    context: &'ctx Context,
) -> FunctionValue<'ctx> {
    if let Some(f) = module.get_function("hylo_parallel_dispatch") {
        return f;
    }
    let ptr_type = context.ptr_type(AddressSpace::default());
    let i64_type = context.i64_type();
    let void_type = context.void_type();
    let fn_type = void_type.fn_type(&[ptr_type.into(), i64_type.into(), ptr_type.into()], false);
    module.add_function("hylo_parallel_dispatch", fn_type, None)
}

fn lower_do_while<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    body: &[P2IrStmt],
    condition: &P2IrExpr,
    locals: &mut HashMap<String, PointerValue<'ctx>>,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_return_target: Option<ExceptionReturnTarget<'ctx>>,
) -> Result<(), InkwellBackendError> {
    let loop_body = context.append_basic_block(function, "do.body");
    let loop_condition = context.append_basic_block(function, "do.condition");
    let after_loop = context.append_basic_block(function, "do.after");

    // Serial induction-variable i64 shadow (see lower_while for the rationale).
    let mut body_int_ivs = int_ivs.clone();
    if let Some(iv) = serial_induction_var(condition, body) {
        let fn_name = function.get_name().to_str().unwrap_or("");
        if !body_int_ivs.contains_key(iv)
            && (body_uses_local_as_index(body, iv)
                || body_uses_local_for_integer_carry(body, iv, fn_name, value_tables))
        {
            if let Some(&f64_slot) = locals.get(iv) {
                let i64_type = context.i64_type();
                let cur = builder
                    .build_load(f64_type, f64_slot, "serial_iv_f64")?
                    .into_float_value();
                let cur_i64 =
                    builder.build_float_to_unsigned_int(cur, i64_type, "serial_iv_init")?;
                let shadow = builder.build_alloca(i64_type, &format!("{iv}.serial_iv"))?;
                builder.build_store(shadow, cur_i64)?;
                body_int_ivs.insert(iv.to_string(), shadow);
            }
        }
    }

    builder.build_unconditional_branch(loop_body)?;

    builder.position_at_end(loop_body);
    let mut body_locals = locals.clone();
    lower_statements(
        context,
        module,
        builder,
        f64_type,
        function,
        functions,
        value_tables,
        body,
        &mut body_locals,
        Some(after_loop),
        Some(loop_condition),
        exception_target,
        &body_int_ivs,
        worker_arena,
        exception_return_target,
    )?;
    if !current_block_is_terminated(builder) {
        builder.build_unconditional_branch(loop_condition)?;
    }

    builder.position_at_end(loop_condition);
    let condition = lower_condition(
        context,
        module,
        builder,
        f64_type,
        function,
        condition,
        locals,
        functions,
        value_tables,
        &body_int_ivs,
        worker_arena,
        exception_target,
    )?;
    builder.build_conditional_branch(condition, loop_body, after_loop)?;

    builder.position_at_end(after_loop);
    Ok(())
}

fn lower_expr<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    expr: &P2IrExpr,
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    match expr {
        P2IrExpr::Const(value) => Ok(f64_type.const_float(*value)),
        P2IrExpr::Undefined => Ok(f64_type.const_float(NATIVE_UNDEFINED_VALUE)),
        P2IrExpr::Tag(value) => Ok(f64_type.const_float(tag_id(value_tables, value)? as f64)),
        P2IrExpr::PairKey { left, right } => {
            let left = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                left,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let right = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                right,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            allocate_pair_key(context, module, builder, f64_type, left, right)
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            let left = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                left,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let right = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                right,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            lower_hylo_array_same_value(context, module, builder, f64_type, left, right)
        }
        P2IrExpr::Array {
            elements,
            capacity,
            capacity_expr,
        }
        | P2IrExpr::HyloArray {
            elements,
            capacity,
            capacity_expr,
        } => {
            let allocation_name = if matches!(expr, P2IrExpr::HyloArray { .. }) {
                "hylo_array_alloc"
            } else {
                "array_alloc"
            };
            let literal_allocation_name = if matches!(expr, P2IrExpr::HyloArray { .. }) {
                "hylo_array_literal_alloc"
            } else {
                "array_literal_alloc"
            };
            let array = if elements.is_empty() {
                if let Some(capacity_expr) = capacity_expr {
                    let capacity_value = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        capacity_expr,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    allocate_array_with_runtime_capacity(
                        context,
                        module,
                        builder,
                        f64_type,
                        capacity_value,
                        allocation_name,
                        worker_arena,
                    )?
                } else {
                    let selected_capacity = capacity.unwrap_or(NATIVE_ARRAY_CAPACITY);
                    allocate_array_with_capacity(
                        context,
                        module,
                        builder,
                        f64_type,
                        selected_capacity.max(1),
                        allocation_name,
                        worker_arena,
                    )?
                }
            } else {
                // A literal with elements is fixed data and sized to fit. An empty
                // literal is a container about to be filled -- `readonly xs: T[] = []`
                // then pushed in a loop -- so it takes the default capacity instead
                // of 16, which a real workload exhausts immediately.
                let selected_capacity = if elements.is_empty() {
                    NATIVE_ARRAY_CAPACITY
                } else {
                    NATIVE_ARRAY_LITERAL_CAPACITY.max(elements.len() as u64)
                };
                allocate_array_with_capacity(
                    context,
                    module,
                    builder,
                    f64_type,
                    selected_capacity,
                    literal_allocation_name,
                    worker_arena,
                )?
            };
            for element in elements {
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    element,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                array_push(context, module, builder, f64_type, array, value)?;
            }
            Ok(array)
        }
        P2IrExpr::StructArray {
            fields,
            capacity,
            capacity_expr,
        } => {
            if let Some(capacity_expr) = capacity_expr {
                let capacity_value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    capacity_expr,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                allocate_struct_array_with_runtime_capacity(
                    context,
                    module,
                    builder,
                    f64_type,
                    capacity_value,
                    fields.len() as u64 + 1,
                )
            } else {
                let selected_capacity = capacity.unwrap_or(NATIVE_ARRAY_CAPACITY);
                allocate_struct_array(
                    context,
                    module,
                    builder,
                    f64_type,
                    selected_capacity,
                    fields.len() as u64 + 1,
                    selected_capacity,
                )
            }
        }
        P2IrExpr::Map | P2IrExpr::Set => allocate_map(
            context,
            module,
            builder,
            f64_type,
            NATIVE_MAP_DEFAULT_CAPACITY,
        ),
        P2IrExpr::MapWithCapacity { capacity } | P2IrExpr::SetWithCapacity { capacity } => {
            allocate_map(context, module, builder, f64_type, *capacity)
        }
        P2IrExpr::StringMap => allocate_string_map(context, module, builder, f64_type),
        P2IrExpr::StringTemplate { parts } => {
            // Lower all Number sub-expressions to f64 first.
            let number_values: Vec<FloatValue<'ctx>> = parts
                .iter()
                .filter_map(|p| {
                    if let crate::codegen_ir::StringTemplatePart::Number(expr) = p {
                        Some(lower_expr(
                            context,
                            module,
                            builder,
                            f64_type,
                            function,
                            expr,
                            locals,
                            functions,
                            value_tables,
                            int_ivs,
                            worker_arena,
                            exception_target,
                        ))
                    } else {
                        None
                    }
                })
                .collect::<Result<_, _>>()?;
            lower_string_template(context, module, builder, f64_type, parts, &number_values)
        }
        P2IrExpr::StaticArrayIndex { target, index } => {
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let element_i = if let P2IrExpr::Local(idx_name) = index.as_ref() {
                if let Some(&iv_slot) = int_ivs.get(idx_name.as_str()) {
                    builder
                        .build_load(context.i64_type(), iv_slot, "static_gather_iv")?
                        .into_int_value()
                } else if let Some(element_i) =
                    lower_static_index_expr_i64(context, builder, index, int_ivs)?
                {
                    element_i
                } else {
                    let index = lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        index,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    builder.build_float_to_unsigned_int(
                        index,
                        context.i64_type(),
                        "static_array_index_i",
                    )?
                }
            } else if let Some(element_i) =
                lower_static_index_expr_i64(context, builder, index, int_ivs)?
            {
                element_i
            } else {
                let index = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    index,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                builder.build_float_to_unsigned_int(
                    index,
                    context.i64_type(),
                    "static_array_index_i",
                )?
            };
            load_static_array_element_i64(context, builder, f64_type, target, element_i)
        }
        P2IrExpr::Index { target, index } | P2IrExpr::HyloIndex { target, index } => {
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            // i64 gather fast path: when the index is a local carrying a proven i64
            // shadow (a loop IV, a copied IV, or a hoisted `const x = arr[i]` index),
            // load the i64 directly and skip the per-access fptoui. The shadow always
            // equals `fptoui(index_f64)`, so this is bit-identical to the slow path.
            if let P2IrExpr::Local(idx_name) = index.as_ref() {
                if let Some(&iv_slot) = int_ivs.get(idx_name.as_str()) {
                    let element_i = builder
                        .build_load(context.i64_type(), iv_slot, "gather_iv")?
                        .into_int_value();
                    return load_array_element_i64(
                        context, builder, f64_type, target, element_i, 1,
                    );
                }
            }
            let index = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                index,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            load_array_element(context, builder, f64_type, target, index, 1)
        }
        P2IrExpr::HyloArrayLength { target } => {
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            load_array_length(context, builder, f64_type, target)
        }
        P2IrExpr::DynOwnPropertyNames { target, mode } => {
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            lower_dyn_own_property_names(
                context,
                module,
                builder,
                f64_type,
                target,
                *mode,
                worker_arena,
            )
        }
        P2IrExpr::StructIndex {
            target,
            index,
            fields,
        } => {
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let index = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                index,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            materialize_struct_array_element(
                context,
                module,
                builder,
                f64_type,
                target,
                index,
                fields,
                value_tables,
            )
        }
        P2IrExpr::Method {
            target,
            method,
            args,
        } => {
            let fn_name = function.get_name().to_str().unwrap_or("");
            let map_cap = map_cap_for_target(target, fn_name, value_tables);
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let args = args
                .iter()
                .map(|arg| {
                    lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        arg,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )
                })
                .collect::<Result<Vec<_>, _>>()?;
            lower_container_method(
                context,
                module,
                builder,
                f64_type,
                target,
                *method,
                &args,
                value_tables,
                map_cap,
            )
        }
        P2IrExpr::Update {
            name,
            delta,
            result,
        } => {
            let slot = *locals
                .get(name)
                .ok_or_else(|| InkwellBackendError::MissingLocal(name.clone()))?;
            let previous = builder
                .build_load(f64_type, slot, name.as_str())?
                .into_float_value();
            let next =
                builder.build_float_add(previous, f64_type.const_float(*delta), "updatetmp")?;
            builder.build_store(slot, next)?;
            Ok(match result {
                P2IrUpdateResult::Previous => previous,
                P2IrUpdateResult::Next => next,
            })
        }
        P2IrExpr::Local(name) => {
            let fn_name = function.get_name().to_str().unwrap_or("");
            // A carried integer scalar has no f64 slot: read its i64 shadow and
            // convert to f64 only here, at the f64-context use.
            if value_tables
                .integer_scalars
                .get(fn_name)
                .map_or(false, |s| s.contains(name.as_str()))
            {
                let shadow = *int_ivs
                    .get(name.as_str())
                    .ok_or_else(|| InkwellBackendError::MissingLocal(name.clone()))?;
                let v = builder
                    .build_load(context.i64_type(), shadow, name.as_str())?
                    .into_int_value();
                return Ok(builder.build_signed_int_to_float(v, f64_type, name.as_str())?);
            }
            let slot = *locals
                .get(name)
                .ok_or_else(|| InkwellBackendError::MissingLocal(name.clone()))?;
            Ok(builder
                .build_load(f64_type, slot, name.as_str())?
                .into_float_value())
        }
        P2IrExpr::Call { callee, args } => {
            // A call to an integer-pure function uses the i64 ABI: lower it in
            // integer mode and convert the i64 result to f64 for this f64 context.
            if value_tables.integer_functions.contains(callee) {
                let v = lower_int_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    expr,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                return Ok(builder.build_signed_int_to_float(v, f64_type, "icall_f64")?);
            }
            Ok(lower_call(
                context,
                module,
                builder,
                f64_type,
                function,
                callee,
                args,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?
            .try_as_basic_value()
            .basic()
            .ok_or_else(|| {
                InkwellBackendError::Target(format!("function `{callee}` returned void"))
            })?
            .into_float_value())
        }
        P2IrExpr::Intrinsic { intrinsic, args } => {
            let lowered_args = args
                .iter()
                .map(|arg| {
                    lower_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        arg,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )
                })
                .collect::<Result<Vec<_>, _>>()?;
            lower_intrinsic(
                context,
                module,
                builder,
                f64_type,
                function,
                *intrinsic,
                &lowered_args,
                exception_target,
            )
        }
        P2IrExpr::Record { fields, .. } => {
            let record = allocate_record(
                context,
                module,
                builder,
                f64_type,
                fields,
                value_tables,
                worker_arena,
            )?;
            for field in fields {
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    &field.value,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                store_record_field(
                    context,
                    builder,
                    f64_type,
                    record,
                    field.name.as_str(),
                    value,
                    value_tables,
                )?;
            }
            Ok(record)
        }
        P2IrExpr::Field { target, field } => {
            // SIMD-vector component read (C7): the local is a packed vector; load
            // it and `extractelement` the field's lane.
            if field != "length" {
                if let P2IrExpr::Local(local) = target.as_ref() {
                    let fn_name = function.get_name().to_str().unwrap_or("");
                    if let Some(info) = value_tables
                        .simd_records
                        .get(fn_name)
                        .and_then(|m| m.get(local))
                    {
                        let lane =
                            info.fields.iter().position(|f| f == field).ok_or_else(|| {
                                InkwellBackendError::Target(format!(
                                    "SIMD record field `{field}` is not a declared component"
                                ))
                            })?;
                        let is_f32 = info.precision() == SimdPrecision::F32;
                        let vec_ty = if is_f32 {
                            context.f32_type().vec_type(info.fields.len() as u32)
                        } else {
                            f64_type.vec_type(info.fields.len() as u32)
                        };
                        let slot = *locals
                            .get(local)
                            .ok_or_else(|| InkwellBackendError::MissingLocal(local.clone()))?;
                        let vector = builder
                            .build_load(vec_ty, slot, "simd_load")?
                            .into_vector_value();
                        let lane_value = builder
                            .build_extract_element(
                                vector,
                                context.i32_type().const_int(lane as u64, false),
                                "simd_field",
                            )?
                            .into_float_value();
                        // Extend the f32 lane back to f64 so the surrounding native
                        // arithmetic (all f64) stays well-typed; the value is exact.
                        return Ok(if is_f32 {
                            builder.build_float_ext(lane_value, f64_type, "simd_f32_widen")?
                        } else {
                            lane_value
                        });
                    }
                }
            }
            // Scalarized-record field read: load the field's own alloca directly.
            // A scalarized local has no record-handle slot, so this path is the
            // only correct lowering for its field accesses (the analysis proved
            // the local is used solely through field read/write).
            if field != "length" {
                if let P2IrExpr::Local(local) = target.as_ref() {
                    let fn_name = function.get_name().to_str().unwrap_or("");
                    if is_scalarized_record(fn_name, local, value_tables) {
                        let slot =
                            *locals.get(&scalar_field_key(local, field)).ok_or_else(|| {
                                InkwellBackendError::MissingLocal(scalar_field_key(local, field))
                            })?;
                        return Ok(builder
                            .build_load(f64_type, slot, "scalar_field")?
                            .into_float_value());
                    }
                }
            }
            let target = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            if field == "length" {
                load_array_length(context, builder, f64_type, target)
            } else {
                load_record_field(context, builder, f64_type, target, field, value_tables)
            }
        }
        P2IrExpr::StructField {
            target,
            index,
            field,
            fields,
        } => {
            let fn_name = function.get_name().to_str().unwrap_or("");
            let is_soa = is_soa_target(target, fn_name, value_tables);
            let soa_cap = soa_cap_for_target(target, fn_name, value_tables);
            let target_v = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                target,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            // When the index is a proven integer IV on a SoA column, load the i64
            // directly and call the i64 variant to eliminate the fptoui round-trip
            // that defeats the packed-double vectorizer. AoS keeps its f64 path.
            if let P2IrExpr::Local(idx_name) = index.as_ref() {
                if let Some(&iv_slot) = int_ivs.get(idx_name.as_str()).filter(|_| is_soa) {
                    let i64_type = context.i64_type();
                    let element_i = builder
                        .build_load(i64_type, iv_slot, "iv_idx")?
                        .into_int_value();
                    return load_struct_array_field_i64(
                        context, builder, f64_type, target_v, element_i, fields, field, is_soa,
                        soa_cap,
                    );
                }
            }
            let index = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                index,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            load_struct_array_field(
                context, builder, f64_type, target_v, index, fields, field, is_soa, soa_cap,
            )
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => lower_conditional_expr(
            context,
            module,
            builder,
            f64_type,
            function,
            condition,
            when_true,
            when_false,
            locals,
            functions,
            value_tables,
            int_ivs,
            worker_arena,
            exception_target,
        ),
        P2IrExpr::Logical { op, left, right } => lower_logical_expr(
            context,
            module,
            builder,
            f64_type,
            function,
            *op,
            left,
            right,
            locals,
            functions,
            value_tables,
            int_ivs,
            worker_arena,
            exception_target,
        ),
        P2IrExpr::Not { value } => {
            let value = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                value,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let cmp = builder.build_float_compare(
                FloatPredicate::OEQ,
                value,
                f64_type.const_zero(),
                "nottmp",
            )?;
            Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "notfloat")?)
        }
        P2IrExpr::Binary { op, left, right } => {
            // `x === undefined` / `x !== undefined`. `undefined` is the
            // TAG_UNDEFINED NaN box, and neither float predicate can express
            // identity against it: OEQ answers false whenever an operand is a
            // NaN, and UNE (the NotEqual predicate below) answers true whenever
            // an operand is a NaN. Both are blind to *which* NaN they hold.
            // Compare the raw bits instead: the box has a unique bit pattern,
            // no finite double collides with it, and a hardware-produced NaN
            // has the sign bit clear.
            if matches!(op, P2IrBinaryOp::Equal | P2IrBinaryOp::NotEqual)
                && (matches!(**left, P2IrExpr::Undefined)
                    || matches!(**right, P2IrExpr::Undefined))
            {
                let i64_type = context.i64_type();
                let left_v = lower_expr(
                    context, module, builder, f64_type, function, left, locals, functions,
                    value_tables, int_ivs, worker_arena, exception_target,
                )?;
                let right_v = lower_expr(
                    context, module, builder, f64_type, function, right, locals, functions,
                    value_tables, int_ivs, worker_arena, exception_target,
                )?;
                let left_bits = builder
                    .build_bit_cast(left_v, i64_type, "undef_eq_lbits")?
                    .into_int_value();
                let right_bits = builder
                    .build_bit_cast(right_v, i64_type, "undef_eq_rbits")?
                    .into_int_value();
                let predicate = if matches!(op, P2IrBinaryOp::Equal) {
                    inkwell::IntPredicate::EQ
                } else {
                    inkwell::IntPredicate::NE
                };
                let cmp =
                    builder.build_int_compare(predicate, left_bits, right_bits, "undef_eq_cmp")?;
                return Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "undef_eq_f64")?);
            }
            if is_int_bitwise_op(*op) && expr_uses_int_iv(expr, int_ivs) {
                let widths: HashMap<String, u32> = int_ivs
                    .keys()
                    .map(|name| (name.clone(), INT_CARRY_MAX_BITS))
                    .collect();
                let iv_bounds = HashMap::new();
                if expr_int_width(expr, &widths, &iv_bounds, &value_tables.integer_functions)
                    .is_some()
                {
                    let value = lower_int_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        expr,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )?;
                    return Ok(builder.build_signed_int_to_float(value, f64_type, "ibit_f64")?);
                }
            }
            let left = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                left,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let right = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                right,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            match op {
                P2IrBinaryOp::Add => Ok(builder.build_float_add(left, right, "addtmp")?),
                P2IrBinaryOp::Sub => Ok(builder.build_float_sub(left, right, "subtmp")?),
                P2IrBinaryOp::Mul => Ok(builder.build_float_mul(left, right, "multmp")?),
                P2IrBinaryOp::Div => Ok(builder.build_float_div(left, right, "divtmp")?),
                P2IrBinaryOp::Mod | P2IrBinaryOp::PositiveMod => {
                    Ok(builder.build_float_rem(left, right, "modtmp")?)
                }
                P2IrBinaryOp::PositiveIntMod => {
                    let left_int = builder.build_float_to_unsigned_int(
                        left,
                        context.i64_type(),
                        "int_mod_left",
                    )?;
                    let right_int = builder.build_float_to_unsigned_int(
                        right,
                        context.i64_type(),
                        "int_mod_right",
                    )?;
                    let result = builder.build_int_unsigned_rem(left_int, right_int, "int_mod")?;
                    Ok(builder.build_unsigned_int_to_float(result, f64_type, "int_mod_float")?)
                }
                P2IrBinaryOp::BitAnd => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::BitAnd,
                ),
                P2IrBinaryOp::BitOr => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::BitOr,
                ),
                P2IrBinaryOp::BitXor => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::BitXor,
                ),
                P2IrBinaryOp::LeftShift => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::LeftShift,
                ),
                P2IrBinaryOp::SignedRightShift => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::SignedRightShift,
                ),
                P2IrBinaryOp::UnsignedRightShift => lower_i32_bitwise(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    left,
                    right,
                    P2IrBinaryOp::UnsignedRightShift,
                ),
                P2IrBinaryOp::PositiveIntBitAnd => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntBitAnd,
                ),
                P2IrBinaryOp::PositiveIntBitOr => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntBitOr,
                ),
                P2IrBinaryOp::PositiveIntBitXor => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntBitXor,
                ),
                P2IrBinaryOp::PositiveIntLeftShift => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntLeftShift,
                ),
                P2IrBinaryOp::PositiveIntSignedRightShift => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntSignedRightShift,
                ),
                P2IrBinaryOp::PositiveIntUnsignedRightShift => lower_positive_int_bitwise(
                    builder,
                    f64_type,
                    left,
                    right,
                    P2IrBinaryOp::PositiveIntUnsignedRightShift,
                ),
                P2IrBinaryOp::GreaterThan => {
                    let cmp =
                        builder.build_float_compare(FloatPredicate::OGT, left, right, "gttmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "gtfloat")?)
                }
                P2IrBinaryOp::LessThan => {
                    let cmp =
                        builder.build_float_compare(FloatPredicate::OLT, left, right, "lttmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "ltfloat")?)
                }
                P2IrBinaryOp::GreaterThanOrEqual => {
                    let cmp =
                        builder.build_float_compare(FloatPredicate::OGE, left, right, "getmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "gefloat")?)
                }
                P2IrBinaryOp::LessThanOrEqual => {
                    let cmp =
                        builder.build_float_compare(FloatPredicate::OLE, left, right, "letmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "lefloat")?)
                }
                P2IrBinaryOp::Equal => {
                    let cmp =
                        builder.build_float_compare(FloatPredicate::OEQ, left, right, "eqtmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "eqfloat")?)
                }
                P2IrBinaryOp::NotEqual => {
                    // UNE, not ONE. This arm is the number lane: the frontend
                    // routes a proven HyloValue operand to dyn-strict-ne and a
                    // literal `undefined` operand to the raw-bits compare above,
                    // so the only NaN that reaches here is a real numeric NaN --
                    // and `NaN !== NaN` is true. ONE is ordered, so it answered
                    // false. The Equal arm keeps OEQ, which is already right:
                    // `NaN === NaN` is false. This also matches what the C
                    // backend (`!=`) and the P2 IR interpreter already answer.
                    let cmp =
                        builder.build_float_compare(FloatPredicate::UNE, left, right, "netmp")?;
                    Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "nefloat")?)
                }
            }
        }
        P2IrExpr::FnVal { name, arity: fn_val_arity, .. } => {
            // S2/S3 callable values use runtime-owned descriptor handles. This
            // keeps function identity exact and prevents a raw code pointer
            // from aliasing a closure descriptor in the NaN-box payload.
            let fn_value = functions.get(name.as_str()).ok_or_else(|| {
                InkwellBackendError::Target(format!("FnVal: function `{name}` not found"))
            })?;
            let i64_type = context.i64_type();
            let fn_ptr = fn_value.as_global_value().as_pointer_value();
            let fn_ptr_int = builder.build_ptr_to_int(fn_ptr, i64_type, "fn_ptr_int")?;
            let create = declare_dyn_function_create(context, module);
            // The IR declares the callee's parameter count; deriving it from the
            // wrapper's LLVM signature would depend on which trailing slots that
            // wrapper carries.
            let arity = i64_type.const_int(*fn_val_arity as u64, false);
            Ok(builder
                .build_call(create, &[fn_ptr_int.into(), arity.into()], "fn_val_create")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(
                        "hylo_dyn_function_create returned void".to_string(),
                    )
                })?
                .into_float_value())
        }
        P2IrExpr::ClosureVal { name, arity, captures, .. } => {
            let closure_function = functions.get(name.as_str()).ok_or_else(|| {
                InkwellBackendError::Target(format!("ClosureVal: function `{name}` not found"))
            })?;
            let i64_type = context.i64_type();
            let code_pointer = closure_function.as_global_value().as_pointer_value();
            let code_bits =
                builder.build_ptr_to_int(code_pointer, i64_type, "closure_code_bits")?;

            // The callable code identity is also the environment layout identity
            // for v0: every synthetic closure body has one fixed capture order.
            // This leaves an exact guardable fact for later SBBV without adding
            // tags or guards to S1 functions.
            let env_create = declare_dyn_env_create(context, module);
            let env_handle = builder
                .build_call(
                    env_create,
                    &[
                        code_bits.into(),
                        i64_type.const_int(captures.len() as u64, false).into(),
                    ],
                    "closure_env_create",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_env_create returned void".to_string())
                })?
                .into_int_value();
            let env_init = declare_dyn_env_init_value(context, module);
            let env_bind = declare_dyn_env_bind_cell(context, module);
            for (index, capture) in captures.iter().enumerate() {
                let value = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    capture.expr(),
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                let index = i64_type.const_int(index as u64, false);
                match capture {
                    P2IrClosureCapture::Value(_) => {
                        builder.build_call(
                            env_init,
                            &[env_handle.into(), index.into(), value.into()],
                            "closure_capture_init",
                        )?;
                    }
                    P2IrClosureCapture::Cell(_) => {
                        let cell_handle = builder
                            .build_bit_cast(value, i64_type, "closure_cell_bits")?
                            .into_int_value();
                        builder.build_call(
                            env_bind,
                            &[env_handle.into(), index.into(), cell_handle.into()],
                            "closure_capture_bind_cell",
                        )?;
                    }
                }
            }
            let closure_create = declare_dyn_closure_create(context, module);
            // The IR declares the callee's parameter count. Deriving it from the
            // wrapper's LLVM signature instead would depend on which trailing
            // slots that wrapper happens to carry, and a wrong count selects the
            // wrong fixed-arity dispatch arm.
            let closure_arity = context.i64_type().const_int(*arity as u64, false);
            let result = builder
                .build_call(
                    closure_create,
                    &[code_bits.into(), env_handle.into(), closure_arity.into()],
                    "closure_create",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_closure_create returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
    }
}

/// Declare the ordinary-own-key runtime ABI once per module.  The values it
/// returns are canonical HyloValues, so they must stay in the HyloArray lane
/// rather than pass through the numeric Array surface.
fn declare_dyn_own_keys_count<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_keys_count") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_keys_count",
        i64_type.fn_type(&[i64_type.into()], false),
        None,
    )
}

fn declare_dyn_own_keys_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_keys_get") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_keys_get",
        f64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_dyn_own_property_names_count<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_property_names_count") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_property_names_count",
        i64_type.fn_type(&[i64_type.into()], false),
        None,
    )
}

fn declare_dyn_own_property_names_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_property_names_get") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_property_names_get",
        f64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_dyn_own_property_symbols_count<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_property_symbols_count") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_property_symbols_count",
        i64_type.fn_type(&[i64_type.into()], false),
        None,
    )
}

fn declare_dyn_own_property_symbols_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_own_property_symbols_get") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_own_property_symbols_get",
        f64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_dyn_enumerable_property_names_count<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_enumerable_property_names_count") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_enumerable_property_names_count",
        i64_type.fn_type(&[i64_type.into()], false),
        None,
    )
}

fn declare_dyn_enumerable_property_names_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_dyn_enumerable_property_names_get") {
        return function;
    }
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_dyn_enumerable_property_names_get",
        f64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_hylo_same_value<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    f64_type: FloatType<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(function) = module.get_function("hylo_same_value") {
        return function;
    }
    module.add_function(
        "hylo_same_value",
        f64_type.fn_type(&[f64_type.into(), f64_type.into()], false),
        None,
    )
}

/// Materialize `Object.getOwnPropertyNames` as one width-one HyloArray.  The
/// runtime owns ordering and string-key filtering; this code only transfers the
/// canonical returned values into native arena slots.
fn lower_dyn_own_property_names<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    target: FloatValue<'ctx>,
    mode: DynOwnPropertyNamesMode,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let target_i64 = builder.build_float_to_signed_int(target, i64_type, "own_names_obj")?;
    let count_function = match mode {
        DynOwnPropertyNamesMode::OwnPropertyNames => {
            declare_dyn_own_property_names_count(context, module)
        }
        DynOwnPropertyNamesMode::OwnPropertySymbols => {
            declare_dyn_own_property_symbols_count(context, module)
        }
        DynOwnPropertyNamesMode::EnumerablePropertyNames => {
            declare_dyn_enumerable_property_names_count(context, module)
        }
    };
    let count = builder
        .build_call(count_function, &[target_i64.into()], "own_names_count")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| {
            InkwellBackendError::Target(
                "hylo_dyn_own_property_names_count returned void".to_string(),
            )
        })?
        .into_int_value();
    let count_f64 = builder.build_unsigned_int_to_float(count, f64_type, "own_names_count_f")?;
    let result = allocate_array_with_runtime_capacity(
        context,
        module,
        builder,
        f64_type,
        count_f64,
        "own_names_array_alloc",
        worker_arena,
    )?;

    let index_slot = builder.build_alloca(i64_type, "own_names_i")?;
    builder.build_store(index_slot, i64_type.const_zero())?;
    let condition_block = context.append_basic_block(function, "own_names.condition");
    let body_block = context.append_basic_block(function, "own_names.body");
    let after_block = context.append_basic_block(function, "own_names.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let index = builder
        .build_load(i64_type, index_slot, "own_names_i_load")?
        .into_int_value();
    let in_bounds = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        index,
        count,
        "own_names_in_bounds",
    )?;
    builder.build_conditional_branch(in_bounds, body_block, after_block)?;

    builder.position_at_end(body_block);
    let get_function = match mode {
        DynOwnPropertyNamesMode::OwnPropertyNames => {
            declare_dyn_own_property_names_get(context, module, f64_type)
        }
        DynOwnPropertyNamesMode::OwnPropertySymbols => {
            declare_dyn_own_property_symbols_get(context, module, f64_type)
        }
        DynOwnPropertyNamesMode::EnumerablePropertyNames => {
            declare_dyn_enumerable_property_names_get(context, module, f64_type)
        }
    };
    let key = builder
        .build_call(
            get_function,
            &[target_i64.into(), index.into()],
            "own_names_get",
        )?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| {
            InkwellBackendError::Target("hylo_dyn_own_property_names_get returned void".to_string())
        })?
        .into_float_value();
    store_array_element_i64(context, builder, f64_type, result, index, key, 1)?;
    let next = builder.build_int_add(index, i64_type.const_int(1, false), "own_names_next")?;
    builder.build_store(index_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(result)
}

/// Compare two HyloArrays with ECMAScript SameValue at each canonical value
/// slot. This is deliberately a native loop over arena storage, not an
/// interpreter-level array operation.
fn lower_hylo_array_same_value<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    left: FloatValue<'ctx>,
    right: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let left_length = load_array_length(context, builder, f64_type, left)?;
    let right_length = load_array_length(context, builder, f64_type, right)?;
    let left_length =
        builder.build_float_to_unsigned_int(left_length, i64_type, "same_array_left_len")?;
    let right_length =
        builder.build_float_to_unsigned_int(right_length, i64_type, "same_array_right_len")?;
    let lengths_match = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        left_length,
        right_length,
        "same_array_lengths_match",
    )?;
    let result = builder.build_alloca(f64_type, "same_array_result")?;
    builder.build_store(result, f64_type.const_zero())?;
    let index_slot = builder.build_alloca(i64_type, "same_array_i")?;
    builder.build_store(index_slot, i64_type.const_zero())?;
    let condition_block = context.append_basic_block(function, "same_array.condition");
    let body_block = context.append_basic_block(function, "same_array.body");
    let equal_block = context.append_basic_block(function, "same_array.equal");
    let after_block = context.append_basic_block(function, "same_array.after");
    builder.build_conditional_branch(lengths_match, condition_block, after_block)?;

    builder.position_at_end(condition_block);
    let index = builder
        .build_load(i64_type, index_slot, "same_array_i_load")?
        .into_int_value();
    let in_bounds = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        index,
        left_length,
        "same_array_in_bounds",
    )?;
    builder.build_conditional_branch(in_bounds, body_block, equal_block)?;

    builder.position_at_end(body_block);
    let left_value = load_array_element_i64(context, builder, f64_type, left, index, 1)?;
    let right_value = load_array_element_i64(context, builder, f64_type, right, index, 1)?;
    let same_function = declare_hylo_same_value(context, module, f64_type);
    let same = builder
        .build_call(
            same_function,
            &[left_value.into(), right_value.into()],
            "same_array_value",
        )?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("hylo_same_value returned void".to_string()))?
        .into_float_value();
    let values_match = builder.build_float_compare(
        FloatPredicate::ONE,
        same,
        f64_type.const_zero(),
        "same_array_values_match",
    )?;
    let next = builder.build_int_add(index, i64_type.const_int(1, false), "same_array_next")?;
    builder.build_store(index_slot, next)?;
    builder.build_conditional_branch(values_match, condition_block, after_block)?;

    builder.position_at_end(equal_block);
    builder.build_store(result, f64_type.const_float(1.0))?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result, "same_array_result_value")?
        .into_float_value())
}

fn lower_call<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    callee: &str,
    args: &[P2IrExpr],
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<inkwell::values::CallSiteValue<'ctx>, InkwellBackendError> {
    let callee_function = *functions
        .get(callee)
        .ok_or_else(|| InkwellBackendError::Target(format!("missing function `{callee}`")))?;
    let mut lowered_args = args
        .iter()
        .map(|arg| {
            lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                arg,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )
            .map(BasicMetadataValueEnum::from)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let can_throw = value_tables.throwing_functions.contains(callee);
    let mut status_slot = None;
    let mut payload_slot = None;
    if can_throw {
        let status = build_entry_alloca(builder, function, context.bool_type(), "hylo.call.throw.status")?;
        let payload = build_entry_alloca(builder, function, f64_type, "hylo.call.throw.payload")?;
        builder.build_store(status, context.bool_type().const_zero())?;
        lowered_args.push(status.into());
        lowered_args.push(payload.into());
        status_slot = Some(status);
        payload_slot = Some(payload);
    }
    let call = builder
        .build_call(callee_function, &lowered_args, "calltmp")
        .map_err(InkwellBackendError::from)?;
    if can_throw {
        let status = builder
            .build_load(
                context.bool_type(),
                status_slot.expect("status slot"),
                "call_threw",
            )?
            .into_int_value();
        let throw_block = context.append_basic_block(function, "call.throw");
        let continue_block = context.append_basic_block(function, "call.cont");
        builder.build_conditional_branch(status, throw_block, continue_block)?;

        builder.position_at_end(throw_block);
        let payload = builder
            .build_load(
                f64_type,
                payload_slot.expect("payload slot"),
                "call_throw_payload",
            )?
            .into_float_value();
        if let Some(target) = exception_target {
            builder.build_store(target.payload, payload)?;
            builder.build_unconditional_branch(target.catch_block)?;
        } else {
            // The native entry has no JavaScript caller to receive a completion.
            // Do not let an uncaught payload become a normal scalar result.
            let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
            });
            let _ = payload;
            builder.build_call(trap, &[], "call_unhandled_throw")?;
            builder.build_unreachable()?;
        }

        builder.position_at_end(continue_block);
    }
    Ok(call)
}

fn lower_intrinsic<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    intrinsic: P2IrIntrinsic,
    args: &[FloatValue<'ctx>],
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    match intrinsic {
        P2IrIntrinsic::MathAbs => lower_external_math_call(builder, f64_type, module, "fabs", args),
        P2IrIntrinsic::MathAtan2 => {
            lower_external_math_call(builder, f64_type, module, "atan2", args)
        }
        P2IrIntrinsic::MathCeil => {
            lower_external_math_call(builder, f64_type, module, "ceil", args)
        }
        P2IrIntrinsic::MathCos => lower_external_math_call(builder, f64_type, module, "cos", args),
        P2IrIntrinsic::MathFloor => {
            lower_external_math_call(builder, f64_type, module, "floor", args)
        }
        P2IrIntrinsic::MathFround => {
            // Round to nearest f32 with a single rounding: truncate the f64 to
            // float, then widen back to double. This is the precision primitive
            // the f32 SIMD golden uses — it rounds in JS (Math.fround) at exactly
            // the points the native `<N x float>` packing truncates.
            let as_f32 = builder.build_float_trunc(args[0], context.f32_type(), "fround_trunc")?;
            Ok(builder.build_float_ext(as_f32, f64_type, "fround_widen")?)
        }
        P2IrIntrinsic::MathHypot => {
            lower_external_math_call(builder, f64_type, module, "hypot", args)
        }
        P2IrIntrinsic::MathImul => {
            let i32_type = context.i32_type();
            let left = lower_js_to_i32(
                context,
                module,
                builder,
                f64_type,
                function,
                args[0],
                "imul_left32",
            )?;
            let right = lower_js_to_i32(
                context,
                module,
                builder,
                f64_type,
                function,
                args[1],
                "imul_right32",
            )?;
            let result = builder.build_int_mul(left, right, "imultmp")?;
            Ok(builder.build_signed_int_to_float(result, f64_type, "imul_float")?)
        }
        P2IrIntrinsic::MathMax => lower_external_math_call(builder, f64_type, module, "fmax", args),
        P2IrIntrinsic::MathMin => lower_external_math_call(builder, f64_type, module, "fmin", args),
        P2IrIntrinsic::MathPow => lower_js_math_pow(builder, f64_type, module, args),
        P2IrIntrinsic::MathRound => {
            let shifted =
                builder.build_float_add(args[0], f64_type.const_float(0.5), "roundadd")?;
            lower_external_math_call(builder, f64_type, module, "floor", &[shifted])
        }
        P2IrIntrinsic::MathSin => lower_external_math_call(builder, f64_type, module, "sin", args),
        P2IrIntrinsic::MathSqrt => {
            lower_external_math_call(builder, f64_type, module, "sqrt", args)
        }
        P2IrIntrinsic::MathTan => lower_external_math_call(builder, f64_type, module, "tan", args),
        P2IrIntrinsic::MathTrunc => {
            lower_external_math_call(builder, f64_type, module, "trunc", args)
        }
        P2IrIntrinsic::MathSign => {
            // JS semantics: Math.sign(NaN) = NaN, Math.sign(0) = 0, Math.sign(-0) = 0,
            //               Math.sign(positive) = 1, Math.sign(negative) = -1.
            // Strategy:
            //   gt_cmp = OGT(x, 0.0)  → false for NaN (ordered compare)
            //   lt_cmp = OLT(x, 0.0)  → false for NaN
            //   gt_f64 = uitofp(gt_cmp): 1.0 or 0.0
            //   lt_f64 = uitofp(lt_cmp): 1.0 or 0.0
            //   sign_pre = gt_f64 - lt_f64: 1.0, -1.0, or 0.0 (finite inputs)
            //   nan_cmp = UNO(x, x): true iff x is NaN
            //   result = select(nan_cmp, x, sign_pre): propagate NaN when input is NaN
            let zero = f64_type.const_float(0.0);
            let gt_cmp =
                builder.build_float_compare(FloatPredicate::OGT, args[0], zero, "sign_gt")?;
            let lt_cmp =
                builder.build_float_compare(FloatPredicate::OLT, args[0], zero, "sign_lt")?;
            let gt_f64 = builder.build_unsigned_int_to_float(gt_cmp, f64_type, "sign_gt_f")?;
            let lt_f64 = builder.build_unsigned_int_to_float(lt_cmp, f64_type, "sign_lt_f")?;
            let sign_pre = builder.build_float_sub(gt_f64, lt_f64, "sign_pre")?;
            let nan_cmp =
                builder.build_float_compare(FloatPredicate::UNO, args[0], args[0], "sign_isnan")?;
            Ok(builder
                .build_select(nan_cmp, args[0], sign_pre, "sign_result")?
                .into_float_value())
        }
        P2IrIntrinsic::NumberIsNan => {
            let cmp =
                builder.build_float_compare(FloatPredicate::UNO, args[0], args[0], "isnantmp")?;
            Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "isnanfloat")?)
        }
        P2IrIntrinsic::NumberIsFinite | P2IrIntrinsic::GlobalIsFinite => {
            // isFinite(x): true iff x is not NaN and not +/-Infinity.
            // OEQ(x, x) is true for all finite values and false for NaN.
            // Then check x != +Infinity and x != -Infinity via |x| < Infinity.
            // Simpler: use the fact that x - x == 0.0 for finite x, NaN otherwise,
            // but Infinity - Infinity is also NaN. So the cleanest single check:
            //   abs(x) < +Infinity, i.e. OLT(fabs(x), +Inf) — true for finite, false for NaN/Inf.
            let pos_inf = f64_type.const_float(f64::INFINITY);
            let abs_x = lower_external_math_call(builder, f64_type, module, "fabs", args)?;
            let cmp =
                builder.build_float_compare(FloatPredicate::OLT, abs_x, pos_inf, "isfinitetmp")?;
            Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "isfinitef64")?)
        }
        P2IrIntrinsic::GlobalIsNan => {
            // Global isNaN coerces to number first; for f64 inputs it is identical to Number.isNaN.
            let cmp =
                builder.build_float_compare(FloatPredicate::UNO, args[0], args[0], "gisnantmp")?;
            Ok(builder.build_unsigned_int_to_float(cmp, f64_type, "gisnanfloat")?)
        }
        P2IrIntrinsic::RngXoshiro256PlusPlus => {
            lower_xoshiro256pp_lane(context, module, builder, f64_type, function, args)
        }
        P2IrIntrinsic::DynObjCreate => {
            let i64_type = context.i64_type();
            let fn_val = module
                .get_function("hylo_dyn_obj_create")
                .unwrap_or_else(|| {
                    module.add_function("hylo_dyn_obj_create", i64_type.fn_type(&[], false), None)
                });
            let result_i64 = builder
                .build_call(fn_val, &[], "dyn_obj_create")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_obj_create returned void".to_string())
                })?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_obj_idx_f64")?)
        }
        P2IrIntrinsic::DynObjCreateWithProto => {
            let i64_type = context.i64_type();
            let proto_i64 =
                builder.build_float_to_signed_int(args[0], i64_type, "dyn_proto_i64")?;
            let fn_val = module
                .get_function("hylo_dyn_obj_create_with_proto")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_dyn_obj_create_with_proto",
                        i64_type.fn_type(&[i64_type.into()], false),
                        None,
                    )
                });
            let result_i64 = builder
                .build_call(fn_val, &[proto_i64.into()], "dyn_obj_with_proto")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(
                        "dyn_obj_create_with_proto returned void".to_string(),
                    )
                })?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_obj_proto_idx_f64")?)
        }
        P2IrIntrinsic::DynGet => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_get_obj")?;
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let fn_val = module.get_function("hylo_dyn_get").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_get",
                    f64_type.fn_type(
                        &[i64_type.into(), f64_type.into(), acc_ptr.into(), acc_ptr.into()],
                        false,
                    ),
                    None,
                )
            });
            // A getter is arbitrary user code, so a property read is a call that
            // can throw and carries a completion like any other.
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_get.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_get.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[obj_i64.into(), args[1].into(), status.into(), payload.into()],
                    "dyn_get_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("dyn_get returned void".to_string()))?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_get_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn_get.throw");
            let continue_block = context.append_basic_block(function, "dyn_get.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;
            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_get_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_get_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
        // The slot accessors take the same object and key the generic ones do,
        // plus the memo the loop header resolved. Everything about the call
        // shape is the generic one: the runtime re-validates the memo and falls
        // back internally, so there is no branch here and no second body.
        P2IrIntrinsic::DynSlot => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_slot_obj")?;
            let fn_val = module.get_function("hylo_dyn_slot").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_slot",
                    i64_type.fn_type(&[i64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            let result = builder
                .build_call(fn_val, &[obj_i64.into(), args[1].into()], "dyn_slot_result")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("dyn_slot returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result, f64_type, "dyn_slot_f64")?)
        }
        P2IrIntrinsic::DynSlotGet => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_slot_get_obj")?;
            let slot_i64 =
                builder.build_float_to_signed_int(args[1], i64_type, "dyn_slot_get_slot")?;
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let fn_val = module.get_function("hylo_dyn_slot_get").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_slot_get",
                    f64_type.fn_type(
                        &[
                            i64_type.into(),
                            i64_type.into(),
                            f64_type.into(),
                            acc_ptr.into(),
                            acc_ptr.into(),
                        ],
                        false,
                    ),
                    None,
                )
            });
            // The fallback path is the generic read, getter and all, so this
            // call carries a completion exactly as DynGet does.
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_slot_get.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_slot_get.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[
                        obj_i64.into(),
                        slot_i64.into(),
                        args[2].into(),
                        status.into(),
                        payload.into(),
                    ],
                    "dyn_slot_get_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_slot_get returned void".to_string())
                })?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_slot_get_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn_slot_get.throw");
            let continue_block = context.append_basic_block(function, "dyn_slot_get.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;
            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_slot_get_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_slot_get_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
        P2IrIntrinsic::DynSlotSet => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_slot_set_obj")?;
            let slot_i64 =
                builder.build_float_to_signed_int(args[1], i64_type, "dyn_slot_set_slot")?;
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let fn_val = module.get_function("hylo_dyn_slot_set").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_slot_set",
                    context.void_type().fn_type(
                        &[
                            i64_type.into(),
                            i64_type.into(),
                            f64_type.into(),
                            f64_type.into(),
                            acc_ptr.into(),
                            acc_ptr.into(),
                        ],
                        false,
                    ),
                    None,
                )
            });
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_slot_set.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_slot_set.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            builder.build_call(
                fn_val,
                &[
                    obj_i64.into(),
                    slot_i64.into(),
                    args[2].into(),
                    args[3].into(),
                    status.into(),
                    payload.into(),
                ],
                "dyn_slot_set",
            )?;
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_slot_set_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn_slot_set.throw");
            let continue_block = context.append_basic_block(function, "dyn_slot_set.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;
            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_slot_set_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_slot_set_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynGetValue => {
            let fn_val = module
                .get_function("hylo_dyn_get_value")
                .unwrap_or_else(|| {
                    let acc_ptr = context.ptr_type(AddressSpace::default());
                    module.add_function(
                        "hylo_dyn_get_value",
                        f64_type.fn_type(
                            &[f64_type.into(), f64_type.into(), acc_ptr.into(), acc_ptr.into()],
                            false,
                        ),
                        None,
                    )
                });
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_get_value.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_get_value.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[args[0].into(), args[1].into(), status.into(), payload.into()],
                    "dyn_get_value_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_get_value returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynGetOwnPropertyDescriptor => {
            let i64_type = context.i64_type();
            let obj_i64 =
                builder.build_float_to_signed_int(args[0], i64_type, "dyn_get_descriptor_obj")?;
            let fn_val = module
                .get_function("hylo_dyn_get_own_property_descriptor")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_dyn_get_own_property_descriptor",
                        f64_type.fn_type(&[i64_type.into(), f64_type.into()], false),
                        None,
                    )
                });
            let result = builder
                .build_call(
                    fn_val,
                    &[obj_i64.into(), args[1].into()],
                    "dyn_get_descriptor_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(
                        "hylo_dyn_get_own_property_descriptor returned void".to_string(),
                    )
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynToNumber => {
            let ptr_type = context.ptr_type(inkwell::AddressSpace::default());
            let fn_val = module.get_function("hylo_to_number").unwrap_or_else(|| {
                module.add_function(
                    "hylo_to_number",
                    f64_type.fn_type(&[f64_type.into(), ptr_type.into(), ptr_type.into()], false),
                    None,
                )
            });
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_to_number.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_to_number.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[args[0].into(), status.into(), payload.into()],
                    "dyn_to_number_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_to_number returned void".to_string())
                })?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_to_number_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn.tonumber.throw");
            let continue_block = context.append_basic_block(function, "dyn.tonumber.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;

            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_to_number_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_to_number_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
        P2IrIntrinsic::DynToBoolean => {
            let fn_val = module.get_function("hylo_to_boolean").unwrap_or_else(|| {
                module.add_function(
                    "hylo_to_boolean",
                    f64_type.fn_type(&[f64_type.into()], false),
                    None,
                )
            });
            let result = builder
                .build_call(fn_val, &[args[0].into()], "dyn_to_boolean_result")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_to_boolean returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynTypeof => {
            let fn_val = module.get_function("hylo_typeof").unwrap_or_else(|| {
                module.add_function(
                    "hylo_typeof",
                    f64_type.fn_type(&[f64_type.into()], false),
                    None,
                )
            });
            let result = builder
                .build_call(fn_val, &[args[0].into()], "dyn_typeof_result")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_typeof returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynAdd => {
            let ptr_type = context.ptr_type(inkwell::AddressSpace::default());
            let fn_val = module.get_function("hylo_add").unwrap_or_else(|| {
                module.add_function(
                    "hylo_add",
                    f64_type.fn_type(
                        &[
                            f64_type.into(),
                            f64_type.into(),
                            ptr_type.into(),
                            ptr_type.into(),
                        ],
                        false,
                    ),
                    None,
                )
            });
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_add.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_add.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[
                        args[0].into(),
                        args[1].into(),
                        status.into(),
                        payload.into(),
                    ],
                    "dyn_add_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_add returned void".to_string()))?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_add_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn.add.throw");
            let continue_block = context.append_basic_block(function, "dyn.add.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;

            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_add_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_add_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
        P2IrIntrinsic::DynLessThan
        | P2IrIntrinsic::DynLessThanEq
        | P2IrIntrinsic::DynGreaterThan
        | P2IrIntrinsic::DynGreaterThanEq => {
            let ptr_type = context.ptr_type(inkwell::AddressSpace::default());
            let runtime_name = match intrinsic {
                P2IrIntrinsic::DynLessThan => "hylo_less_than",
                P2IrIntrinsic::DynLessThanEq => "hylo_less_than_eq",
                P2IrIntrinsic::DynGreaterThan => "hylo_greater_than",
                P2IrIntrinsic::DynGreaterThanEq => "hylo_greater_than_eq",
                _ => unreachable!("relational intrinsic arm is exhaustive"),
            };
            let fn_val = module.get_function(runtime_name).unwrap_or_else(|| {
                module.add_function(
                    runtime_name,
                    f64_type.fn_type(
                        &[
                            f64_type.into(),
                            f64_type.into(),
                            ptr_type.into(),
                            ptr_type.into(),
                        ],
                        false,
                    ),
                    None,
                )
            });
            let status =
                build_entry_alloca(builder, function, context.bool_type(), "dyn_relational.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_relational.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            let result = builder
                .build_call(
                    fn_val,
                    &[
                        args[0].into(),
                        args[1].into(),
                        status.into(),
                        payload.into(),
                    ],
                    "dyn_relational_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(format!("{runtime_name} returned void"))
                })?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_relational_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn.relational.throw");
            let continue_block = context.append_basic_block(function, "dyn.relational.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;

            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_relational_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_relational_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
        // The generic function ABI is physically f64 but semantically carries
        // a NaN-boxed HyloValue. This marker exists solely for the typed-lane
        // verifier; codegen preserves the bits unchanged.
        P2IrIntrinsic::DynAssumeHylo => Ok(args[0]),
        P2IrIntrinsic::DynSet => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_set_obj")?;
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let fn_val = module.get_function("hylo_dyn_set").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_set",
                    context.void_type().fn_type(
                        &[
                            i64_type.into(),
                            f64_type.into(),
                            f64_type.into(),
                            acc_ptr.into(),
                            acc_ptr.into(),
                        ],
                        false,
                    ),
                    None,
                )
            });
            // A setter is arbitrary user code and can throw.
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_set.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_set.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            builder.build_call(
                fn_val,
                &[
                    obj_i64.into(),
                    args[1].into(),
                    args[2].into(),
                    status.into(),
                    payload.into(),
                ],
                "dyn_set",
            )?;
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_set_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn_set.throw");
            let continue_block = context.append_basic_block(function, "dyn_set.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;
            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_set_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_set_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynDefineProperty => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_def_obj")?;
            let writable_i64 =
                builder.build_float_to_signed_int(args[3], i64_type, "dyn_def_writable")?;
            let enumerable_i64 =
                builder.build_float_to_signed_int(args[4], i64_type, "dyn_def_enumerable")?;
            let configurable_i64 =
                builder.build_float_to_signed_int(args[5], i64_type, "dyn_def_configurable")?;
            let fn_val = module
                .get_function("hylo_dyn_define_property")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_dyn_define_property",
                        context.void_type().fn_type(
                            &[
                                i64_type.into(),
                                f64_type.into(),
                                f64_type.into(),
                                i64_type.into(),
                                i64_type.into(),
                                i64_type.into(),
                            ],
                            false,
                        ),
                        None,
                    )
                });
            builder.build_call(
                fn_val,
                &[
                    obj_i64.into(),
                    args[1].into(),
                    args[2].into(),
                    writable_i64.into(),
                    enumerable_i64.into(),
                    configurable_i64.into(),
                ],
                "dyn_define_property",
            )?;
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynDefineAccessor => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_acc_obj")?;
            let enumerable_i64 =
                builder.build_float_to_signed_int(args[4], i64_type, "dyn_acc_enumerable")?;
            let configurable_i64 =
                builder.build_float_to_signed_int(args[5], i64_type, "dyn_acc_configurable")?;
            let fn_val = module
                .get_function("hylo_dyn_define_accessor")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_dyn_define_accessor",
                        context.void_type().fn_type(
                            &[
                                i64_type.into(),
                                f64_type.into(),
                                f64_type.into(),
                                f64_type.into(),
                                i64_type.into(),
                                i64_type.into(),
                            ],
                            false,
                        ),
                        None,
                    )
                });
            builder.build_call(
                fn_val,
                &[
                    obj_i64.into(),
                    args[1].into(),
                    args[2].into(),
                    args[3].into(),
                    enumerable_i64.into(),
                    configurable_i64.into(),
                ],
                "dyn_define_accessor",
            )?;
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynIsArray => {
            let fn_val = module.get_function("hylo_is_array").unwrap_or_else(|| {
                module.add_function(
                    "hylo_is_array",
                    f64_type.fn_type(&[f64_type.into()], false),
                    None,
                )
            });
            Ok(builder
                .build_call(fn_val, &[args[0].into()], "dyn_is_array")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_is_array returned void".to_string()))?
                .into_float_value())
        }
        P2IrIntrinsic::DynPrivateGet => {
            // A private accessor runs arbitrary user code, so the read carries
            // the same throw out-params an ordinary accessor read does.
            let i64_type = context.i64_type();
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "priv_obj")?;
            let fn_val = module.get_function("hylo_dyn_private_get").unwrap_or_else(|| {
                module.add_function("hylo_dyn_private_get", f64_type.fn_type(&[i64_type.into(), f64_type.into(), acc_ptr.into(), acc_ptr.into()], false), None)
            });
            let status = build_entry_alloca(builder, function, context.bool_type(), "priv_get.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "priv_get.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            Ok(builder
                .build_call(fn_val, &[obj_i64.into(), args[1].into(), status.into(), payload.into()], "hylo_dyn_private_get")?
                .try_as_basic_value().basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_dyn_private_get returned void".to_string()))?
                .into_float_value())
        }
        P2IrIntrinsic::DynPrivateSet => {
            let i64_type = context.i64_type();
            let acc_ptr = context.ptr_type(AddressSpace::default());
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "priv_obj")?;
            let fn_val = module.get_function("hylo_dyn_private_set").unwrap_or_else(|| {
                module.add_function("hylo_dyn_private_set", context.void_type().fn_type(&[i64_type.into(), f64_type.into(), f64_type.into(), acc_ptr.into(), acc_ptr.into()], false), None)
            });
            let status = build_entry_alloca(builder, function, context.bool_type(), "priv_set.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "priv_set.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;
            builder.build_call(fn_val, &[obj_i64.into(), args[1].into(), args[2].into(), status.into(), payload.into()], "hylo_dyn_private_set")?;
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynPrivateDefine => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "priv_obj")?;
            let fn_val = module.get_function("hylo_dyn_private_define").unwrap_or_else(|| {
                module.add_function("hylo_dyn_private_define", context.void_type().fn_type(&[i64_type.into(), f64_type.into(), f64_type.into()], false), None)
            });
            builder.build_call(fn_val, &[obj_i64.into(), args[1].into(), args[2].into()], "hylo_dyn_private_define")?;
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynPrivateDefineAccessor => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "priv_obj")?;
            let fn_val = module.get_function("hylo_dyn_private_define_accessor").unwrap_or_else(|| {
                module.add_function("hylo_dyn_private_define_accessor", context.void_type().fn_type(&[i64_type.into(), f64_type.into(), f64_type.into(), f64_type.into()], false), None)
            });
            builder.build_call(fn_val, &[obj_i64.into(), args[1].into(), args[2].into(), args[3].into()], "hylo_dyn_private_define_accessor")?;
            Ok(f64_type.const_zero())
        }
        P2IrIntrinsic::DynReceiverHandle => {
            let fn_val = module.get_function("hylo_dyn_receiver_handle").unwrap_or_else(|| {
                module.add_function("hylo_dyn_receiver_handle", f64_type.fn_type(&[f64_type.into()], false), None)
            });
            Ok(builder
                .build_call(fn_val, &[args[0].into()], "hylo_dyn_receiver_handle")?
                .try_as_basic_value().basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_dyn_receiver_handle returned void".to_string()))?
                .into_float_value())
        }
        P2IrIntrinsic::DynHasOwnValue | P2IrIntrinsic::DynDeleteValue => {
            let i64_type = context.i64_type();
            let name = if matches!(intrinsic, P2IrIntrinsic::DynHasOwnValue) {
                "hylo_dyn_has_own_value"
            } else {
                "hylo_dyn_delete_value"
            };
            let fn_val = module.get_function(name).unwrap_or_else(|| {
                module.add_function(name, i64_type.fn_type(&[f64_type.into(), f64_type.into()], false), None)
            });
            let raw = builder
                .build_call(fn_val, &[args[0].into(), args[1].into()], name)?
                .try_as_basic_value().basic()
                .ok_or_else(|| InkwellBackendError::Target(format!("{name} returned void")))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(raw, f64_type, "reflect_value_f")?)
        }
        P2IrIntrinsic::DynGetOwnPropertyDescriptorValue => {
            let fn_val = module.get_function("hylo_dyn_get_own_property_descriptor_value").unwrap_or_else(|| {
                module.add_function("hylo_dyn_get_own_property_descriptor_value", f64_type.fn_type(&[f64_type.into(), f64_type.into()], false), None)
            });
            Ok(builder
                .build_call(fn_val, &[args[0].into(), args[1].into()], "hylo_dyn_get_own_property_descriptor_value")?
                .try_as_basic_value().basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_dyn_get_own_property_descriptor_value returned void".to_string()))?
                .into_float_value())
        }
        P2IrIntrinsic::DynPrivateHas => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "priv_obj")?;
            let fn_val = module.get_function("hylo_dyn_private_has").unwrap_or_else(|| {
                module.add_function("hylo_dyn_private_has", i64_type.fn_type(&[i64_type.into(), f64_type.into()], false), None)
            });
            let raw = builder
                .build_call(fn_val, &[obj_i64.into(), args[1].into()], "hylo_dyn_private_has")?
                .try_as_basic_value().basic()
                .ok_or_else(|| InkwellBackendError::Target("hylo_dyn_private_has returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(raw, f64_type, "priv_has_f")?)
        }
        P2IrIntrinsic::DynDelete => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_del_obj")?;
            let fn_val = module.get_function("hylo_dyn_delete").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_delete",
                    i64_type.fn_type(&[i64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            let result_i64 = builder
                .build_call(fn_val, &[obj_i64.into(), args[1].into()], "dyn_del_result")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("dyn_delete returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_del_f64")?)
        }
        P2IrIntrinsic::DynHas => {
            let i64_type = context.i64_type();
            let obj_i64 = builder.build_float_to_signed_int(args[0], i64_type, "dyn_has_obj")?;
            let fn_val = module.get_function("hylo_dyn_has").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_has",
                    i64_type.fn_type(&[i64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            let result_i64 = builder
                .build_call(fn_val, &[obj_i64.into(), args[1].into()], "dyn_has_result")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("dyn_has returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_has_f64")?)
        }
        P2IrIntrinsic::DynHasOwn => {
            let i64_type = context.i64_type();
            let obj_i64 =
                builder.build_float_to_signed_int(args[0], i64_type, "dyn_has_own_obj")?;
            let fn_val = module.get_function("hylo_dyn_has_own").unwrap_or_else(|| {
                module.add_function(
                    "hylo_dyn_has_own",
                    i64_type.fn_type(&[i64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            let result_i64 = builder
                .build_call(
                    fn_val,
                    &[obj_i64.into(), args[1].into()],
                    "dyn_has_own_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_has_own returned void".to_string())
                })?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_has_own_f64")?)
        }
        P2IrIntrinsic::DynOwnKeysCount => {
            let i64_type = context.i64_type();
            let obj_i64 =
                builder.build_float_to_signed_int(args[0], i64_type, "dyn_ownkeys_obj")?;
            let fn_val = declare_dyn_own_keys_count(context, module);
            let result_i64 = builder
                .build_call(fn_val, &[obj_i64.into()], "dyn_ownkeys_count")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_own_keys_count returned void".to_string())
                })?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "dyn_ownkeys_count_f64")?)
        }
        P2IrIntrinsic::DynOwnKeysGet => {
            let i64_type = context.i64_type();
            let obj_i64 =
                builder.build_float_to_signed_int(args[0], i64_type, "dyn_ownkeys_get_obj")?;
            let slot_i64 =
                builder.build_float_to_signed_int(args[1], i64_type, "dyn_ownkeys_slot")?;
            let fn_val = declare_dyn_own_keys_get(context, module, f64_type);
            let result = builder
                .build_call(
                    fn_val,
                    &[obj_i64.into(), slot_i64.into()],
                    "dyn_ownkeys_key",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("dyn_own_keys_get returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynBoxTag => {
            // NaN-box a string intern-id f64 into a HyloValue string key.
            // BOX_MASK = 0xFFF9_0000_0000_0000 = NAN_TAG | (TAG_STRING << 48)
            //          = 0xFFF8_0000_0000_0000 | 0x0001_0000_0000_0000
            let i64_type = context.i64_type();
            let intern_u64 =
                builder.build_float_to_signed_int(args[0], i64_type, "box_tag_intern")?;
            let box_mask = i64_type.const_int(0xFFF9_0000_0000_0000u64, false);
            let tagged_u64 = builder.build_or(intern_u64, box_mask, "box_tag_or")?;
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_tag_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynBoxNumber => {
            let fn_val = module.get_function("hylo_box_number").unwrap_or_else(|| {
                module.add_function(
                    "hylo_box_number",
                    f64_type.fn_type(&[f64_type.into()], false),
                    None,
                )
            });
            Ok(builder
                .build_call(fn_val, &[args[0].into()], "dyn_box_number")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_box_number returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynToPropertyKeyNumber => {
            let fn_val = module
                .get_function("hylo_to_property_key_number")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_to_property_key_number",
                        f64_type.fn_type(&[f64_type.into()], false),
                        None,
                    )
                });
            let result = builder
                .build_call(fn_val, &[args[0].into()], "dyn_to_property_key_number")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(
                        "hylo_to_property_key_number returned void".to_string(),
                    )
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynToPropertyKey => {
            let fn_val = module
                .get_function("hylo_to_property_key")
                .unwrap_or_else(|| {
                    module.add_function(
                        "hylo_to_property_key",
                        f64_type.fn_type(&[f64_type.into()], false),
                        None,
                    )
                });
            let result = builder
                .build_call(fn_val, &[args[0].into()], "dyn_to_property_key")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_to_property_key returned void".to_string())
                })?
                .into_float_value();
            Ok(result)
        }
        P2IrIntrinsic::DynBoxSymbolIterator => {
            // Reserved well-known symbol key: Symbol.iterator.
            // TAG_RESERVED payload 1 => opaque symbol key in hylo_dyn_object.
            let i64_type = context.i64_type();
            let tagged_u64 = i64_type.const_int(0xFFFF_0000_0000_0001u64, false);
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_symbol_iterator_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynBoxSymbolToPrimitive => {
            // Reserved well-known symbol key: Symbol.toPrimitive.
            // TAG_RESERVED payload 2 => opaque symbol key in hylo_dyn_object.
            let i64_type = context.i64_type();
            let tagged_u64 = i64_type.const_int(0xFFFF_0000_0000_0002u64, false);
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_symbol_to_primitive_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynBoxStaticSymbol => {
            let i64_type = context.i64_type();
            let symbol_id =
                builder.build_float_to_signed_int(args[0], i64_type, "box_static_symbol_id")?;
            let base = i64_type.const_int(0xFFFF_0000_0000_1000u64, false);
            let tagged = builder.build_int_add(base, symbol_id, "box_static_symbol_bits")?;
            Ok(builder
                .build_bit_cast(tagged, f64_type, "box_static_symbol_f64")?
                .into_float_value())
        }
        P2IrIntrinsic::DynBoxObject => {
            // NaN-box a dyn-object handle as TAG_OBJECT.
            let i64_type = context.i64_type();
            let handle_u64 =
                builder.build_float_to_signed_int(args[0], i64_type, "box_object_handle")?;
            let payload_mask = i64_type.const_int(0x0000_FFFF_FFFF_FFFFu64, false);
            let payload = builder.build_and(handle_u64, payload_mask, "box_object_payload")?;
            let box_mask = i64_type.const_int(0xFFF8_0000_0000_0000u64, false);
            let tagged_u64 = builder.build_or(payload, box_mask, "box_object_or")?;
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_object_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynUnboxObject => {
            // Recover the native dyn-object handle payload from a TAG_OBJECT HyloValue.
            let i64_type = context.i64_type();
            let bits = builder
                .build_bit_cast(args[0], i64_type, "unbox_object_bits")?
                .into_int_value();
            let payload_mask = i64_type.const_int(0x0000_FFFF_FFFF_FFFFu64, false);
            let payload = builder.build_and(bits, payload_mask, "unbox_object_payload")?;
            Ok(builder.build_signed_int_to_float(payload, f64_type, "unbox_object_handle")?)
        }
        P2IrIntrinsic::DynBoxArray => {
            // NaN-box a native array handle as TAG_ARRAY.
            let i64_type = context.i64_type();
            let handle_u64 =
                builder.build_float_to_signed_int(args[0], i64_type, "box_array_handle")?;
            let payload_mask = i64_type.const_int(0x0000_FFFF_FFFF_FFFFu64, false);
            let payload = builder.build_and(handle_u64, payload_mask, "box_array_payload")?;
            let box_mask = i64_type.const_int(0xFFFA_0000_0000_0000u64, false);
            let tagged_u64 = builder.build_or(payload, box_mask, "box_array_or")?;
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_array_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynUnboxArray => {
            // Recover the native array handle payload from a TAG_ARRAY HyloValue.
            let i64_type = context.i64_type();
            let bits = builder
                .build_bit_cast(args[0], i64_type, "unbox_array_bits")?
                .into_int_value();
            let payload_mask = i64_type.const_int(0x0000_FFFF_FFFF_FFFFu64, false);
            let payload = builder.build_and(bits, payload_mask, "unbox_array_payload")?;
            Ok(builder.build_signed_int_to_float(payload, f64_type, "unbox_array_handle")?)
        }
        P2IrIntrinsic::DynBoxBool => {
            // NaN-box a boolean payload. false=0, true=1, tag=TAG_BOOL.
            let i64_type = context.i64_type();
            let zero = f64_type.const_float(0.0);
            let is_true = builder.build_float_compare(
                FloatPredicate::ONE,
                args[0],
                zero,
                "box_bool_truthy",
            )?;
            let payload = builder
                .build_select(
                    is_true,
                    i64_type.const_int(1, false),
                    i64_type.const_zero(),
                    "box_bool_payload",
                )?
                .into_int_value();
            let box_mask = i64_type.const_int(0xFFFC_0000_0000_0000u64, false);
            let tagged_u64 = builder.build_or(payload, box_mask, "box_bool_or")?;
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_bool_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynBoxNull => {
            let i64_type = context.i64_type();
            let tagged_u64 = i64_type.const_int(0xFFFD_0000_0000_0000u64, false);
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_null_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynBoxUndefined => {
            let i64_type = context.i64_type();
            let tagged_u64 = i64_type.const_int(0xFFFE_0000_0000_0000u64, false);
            let result_f64 = builder
                .build_bit_cast(tagged_u64, f64_type, "box_undefined_f64")?
                .into_float_value();
            Ok(result_f64)
        }
        P2IrIntrinsic::DynStrictEq => {
            let fn_val = module.get_function("hylo_strict_eq").unwrap_or_else(|| {
                module.add_function(
                    "hylo_strict_eq",
                    f64_type.fn_type(&[f64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            Ok(builder
                .build_call(
                    fn_val,
                    &[args[0].into(), args[1].into()],
                    "hylo_strict_eq_call",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_strict_eq returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynIsUndefined => {
            let fn_val = module.get_function("hylo_is_undefined").unwrap_or_else(|| {
                module.add_function(
                    "hylo_is_undefined",
                    f64_type.fn_type(&[f64_type.into()], false),
                    None,
                )
            });
            Ok(builder
                .build_call(fn_val, &[args[0].into()], "hylo_is_undefined_call")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_is_undefined returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynStrictNe => {
            let fn_val = module.get_function("hylo_strict_ne").unwrap_or_else(|| {
                module.add_function(
                    "hylo_strict_ne",
                    f64_type.fn_type(&[f64_type.into(), f64_type.into()], false),
                    None,
                )
            });
            Ok(builder
                .build_call(
                    fn_val,
                    &[args[0].into(), args[1].into()],
                    "hylo_strict_ne_call",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_strict_ne returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynSameValue => {
            let fn_val = declare_hylo_same_value(context, module, f64_type);
            Ok(builder
                .build_call(
                    fn_val,
                    &[args[0].into(), args[1].into()],
                    "hylo_same_value_call",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_same_value returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynCellCreate => {
            let cell_create = declare_dyn_cell_create(context, module);
            let handle = builder
                .build_call(cell_create, &[args[0].into()], "closure_cell_create")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_cell_create returned void".to_string())
                })?
                .into_int_value();
            Ok(builder
                .build_bit_cast(handle, f64_type, "closure_cell_handle")?
                .into_float_value())
        }
        P2IrIntrinsic::DynCellGet => {
            let i64_type = context.i64_type();
            let cell_handle = builder
                .build_bit_cast(args[0], i64_type, "closure_cell_bits")?
                .into_int_value();
            let cell_get = declare_dyn_cell_get(context, module);
            Ok(builder
                .build_call(cell_get, &[cell_handle.into()], "closure_cell_load")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_cell_get returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynCellSet => {
            let i64_type = context.i64_type();
            let cell_handle = builder
                .build_bit_cast(args[0], i64_type, "closure_cell_bits")?
                .into_int_value();
            let cell_set = declare_dyn_cell_set(context, module);
            builder.build_call(
                cell_set,
                &[cell_handle.into(), args[1].into()],
                "closure_cell_store",
            )?;
            Ok(args[1])
        }
        P2IrIntrinsic::DynEnvCell => {
            let i64_type = context.i64_type();
            let env_handle = builder
                .build_bit_cast(args[0], i64_type, "closure_env_bits")?
                .into_int_value();
            let index =
                builder.build_float_to_unsigned_int(args[1], i64_type, "closure_env_index")?;
            let env_cell = declare_dyn_env_cell(context, module);
            let cell_handle = builder
                .build_call(
                    env_cell,
                    &[env_handle.into(), index.into()],
                    "closure_env_cell",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_env_cell returned void".to_string())
                })?
                .into_int_value();
            Ok(builder
                .build_bit_cast(cell_handle, f64_type, "closure_env_cell_handle")?
                .into_float_value())
        }
        P2IrIntrinsic::DynEnvGet | P2IrIntrinsic::DynEnvGetNumber => {
            let i64_type = context.i64_type();
            let env_handle = builder
                .build_bit_cast(args[0], i64_type, "closure_env_bits")?
                .into_int_value();
            let index =
                builder.build_float_to_unsigned_int(args[1], i64_type, "closure_env_index")?;
            let env_load = declare_dyn_env_load(context, module);
            Ok(builder
                .build_call(
                    env_load,
                    &[env_handle.into(), index.into()],
                    "closure_env_load",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_env_load returned void".to_string())
                })?
                .into_float_value())
        }
        P2IrIntrinsic::DynEnvSet => {
            let i64_type = context.i64_type();
            let env_handle = builder
                .build_bit_cast(args[0], i64_type, "closure_env_bits")?
                .into_int_value();
            let index =
                builder.build_float_to_unsigned_int(args[1], i64_type, "closure_env_index")?;
            let env_store = declare_dyn_env_store(context, module);
            builder.build_call(
                env_store,
                &[env_handle.into(), index.into(), args[2].into()],
                "closure_env_store",
            )?;
            Ok(args[2])
        }
        P2IrIntrinsic::DynCallFn
        | P2IrIntrinsic::DynCallHylo
        | P2IrIntrinsic::DynCallMethod
        | P2IrIntrinsic::DynInvoke => {
            // args[0] = fn-value HyloValue as f64 (NaN-boxed, FUNCTION-tagged).
            // DynCallFn/DynCallHylo: args[1..] are the arguments and `this` is
            // `undefined`. DynCallMethod: args[1] is the receiver and args[2..]
            // are the arguments -- the receiver has its own ABI slot, so it never
            // counts against the argument arity.
            // Call: hylo_dyn_call_fn(code_ptr_bits, receiver, args_ptr, n_args,
            //                          status_out, payload_out) -> f64.
            let i64_type = context.i64_type();
            let is_invoke = matches!(intrinsic, P2IrIntrinsic::DynInvoke);
            let is_method = matches!(intrinsic, P2IrIntrinsic::DynCallMethod) || is_invoke;
            let first_arg = if is_method { 2 } else { 1 };
            let n_number_args = args.len().saturating_sub(first_arg);

            // DynInvoke names the method by key rather than carrying it already
            // fetched, so the receiver is evaluated once -- `c.m().next()` must
            // not call `c.m()` twice, which is exactly what handing the same
            // receiver expression to both the fetch and the call would do.
            let callee = if is_invoke {
                let acc_ptr = context.ptr_type(AddressSpace::default());
                let get_fn = module.get_function("hylo_dyn_get_value").unwrap_or_else(|| {
                    module.add_function(
                        "hylo_dyn_get_value",
                        f64_type.fn_type(
                            &[f64_type.into(), f64_type.into(), acc_ptr.into(), acc_ptr.into()],
                            false,
                        ),
                        None,
                    )
                });
                let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_invoke.get.status")?;
                let payload = build_entry_alloca(builder, function, f64_type, "dyn_invoke.get.payload")?;
                builder.build_store(status, context.bool_type().const_zero())?;
                builder
                    .build_call(
                        get_fn,
                        &[args[0].into(), args[1].into(), status.into(), payload.into()],
                        "dyn_invoke_callee",
                    )?
                    .try_as_basic_value()
                    .basic()
                    .ok_or_else(|| {
                        InkwellBackendError::Target("hylo_dyn_get_value returned void".to_string())
                    })?
                    .into_float_value()
            } else {
                args[0]
            };

            // Bitcast the fn-value f64 to i64 to recover the NaN-box bit pattern.
            // MUST use bitcast, NOT fptoui/fptosi — those corrupt NaN payloads.
            let fn_val_bits = builder
                .build_bit_cast(callee, i64_type, "fn_val_bits")?
                .into_int_value();

            // Build an alloca for the number arguments (stack-allocated f64 array).
            let args_ptr = if n_number_args > 0 {
                // One slot per argument. A plain `build_alloca` reserves a single
                // f64, so a call with two or more arguments used to GEP past the
                // allocation and store into whatever followed it on the stack --
                // `o.m(2, 3)` returned 10 instead of 12. The size must match the
                // number of arguments actually stored.
                let alloca = builder.build_array_alloca(
                    f64_type,
                    i64_type.const_int(n_number_args as u64, false),
                    "dyn_call_args_0",
                )?;
                // Store first arg (alloca always at index 0).
                builder.build_store(alloca, args[first_arg])?;
                // Store remaining args via GEP.
                for (i, arg) in args[first_arg + 1..].iter().enumerate() {
                    let gep = unsafe {
                        builder.build_in_bounds_gep(
                            f64_type,
                            alloca,
                            &[i64_type.const_int((i + 1) as u64, false)],
                            &format!("dyn_call_arg_{}_ptr", i + 1),
                        )?
                    };
                    builder.build_store(gep, *arg)?;
                }
                alloca
            } else {
                // Zero-arg call: pass a null pointer; n_args=0 ensures it is not read.
                let ptr_type = context.ptr_type(inkwell::AddressSpace::default());
                ptr_type.const_null()
            };

            let n_args_val = i64_type.const_int(n_number_args as u64, false);
            let receiver = if is_method {
                // The receiver is already a HyloValue on the f64 lane; the callee
                // ABI takes it in its own slot, so it passes through untouched.
                // DynInvoke carries it first, ahead of the key.
                if is_invoke { args[0] } else { args[1] }
            } else {
                let undefined_bits = i64_type.const_int(0xFFFE_0000_0000_0000u64, false);
                builder
                    .build_bit_cast(undefined_bits, f64_type, "dyn_call_undefined_receiver")?
                    .into_float_value()
            };
            let status = build_entry_alloca(builder, function, context.bool_type(), "dyn_call.throw.status")?;
            let payload = build_entry_alloca(builder, function, f64_type, "dyn_call.throw.payload")?;
            builder.build_store(status, context.bool_type().const_zero())?;

            let dyn_call_fn = declare_dyn_call_fn(context, module);
            let result = builder
                .build_call(
                    dyn_call_fn,
                    &[
                        fn_val_bits.into(),
                        receiver.into(),
                        args_ptr.into(),
                        n_args_val.into(),
                        status.into(),
                        payload.into(),
                    ],
                    "dyn_call_fn_result",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("hylo_dyn_call_fn returned void".to_string())
                })?
                .into_float_value();
            let did_throw = builder
                .build_load(context.bool_type(), status, "dyn_call_threw")?
                .into_int_value();
            let throw_block = context.append_basic_block(function, "dyn.call.throw");
            let continue_block = context.append_basic_block(function, "dyn.call.cont");
            builder.build_conditional_branch(did_throw, throw_block, continue_block)?;

            builder.position_at_end(throw_block);
            if let Some(target) = exception_target {
                let thrown = builder
                    .build_load(f64_type, payload, "dyn_call_throw_payload")?
                    .into_float_value();
                builder.build_store(target.payload, thrown)?;
                builder.build_unconditional_branch(target.catch_block)?;
            } else {
                // An unhandled JavaScript completion must never be treated as a
                // normal f64 result. Catch-capable callers take the branch above;
                // top-level native entry terminates just as an uncaught throw does.
                let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
                    module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
                });
                builder.build_call(trap, &[], "dyn_call_unhandled_throw")?;
                builder.build_unreachable()?;
            }
            builder.position_at_end(continue_block);
            Ok(result)
        }
    }
}

fn lower_external_math_call<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    module: &Module<'ctx>,
    name: &str,
    args: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = module.get_function(name).unwrap_or_else(|| {
        let arg_types = args.iter().map(|_| f64_type.into()).collect::<Vec<_>>();
        let function = module.add_function(name, f64_type.fn_type(&arg_types, false), None);
        apply_math_function_attributes(function, module);
        function
    });
    apply_math_function_attributes(function, module);
    let call_args = args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>();
    Ok(builder
        .build_call(function, &call_args, "mathtmp")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target(format!("{name} returned void")))?
        .into_float_value())
}

fn lower_js_math_pow<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    module: &Module<'ctx>,
    args: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let base = args[0];
    let exponent = args[1];
    let abs_base = lower_external_math_call(builder, f64_type, module, "fabs", &[base])?;
    let abs_exponent = lower_external_math_call(builder, f64_type, module, "fabs", &[exponent])?;
    let one = f64_type.const_float(1.0);
    let inf = f64_type.const_float(f64::INFINITY);
    let abs_base_is_one =
        builder.build_float_compare(FloatPredicate::OEQ, abs_base, one, "pow_abs_base_one")?;
    let exponent_is_infinite = builder.build_float_compare(
        FloatPredicate::OEQ,
        abs_exponent,
        inf,
        "pow_exponent_infinite",
    )?;
    let abs_one_infinite_exponent = builder.build_and(
        abs_base_is_one,
        exponent_is_infinite,
        "pow_abs_one_infinite_exponent",
    )?;
    // ECMAScript returns NaN whenever the exponent is NaN, including for a base
    // of 1. C's pow(1, NaN) is 1, so the libm result cannot be used there.
    let exponent_is_nan = builder.build_float_compare(
        FloatPredicate::UNO,
        exponent,
        exponent,
        "pow_exponent_nan",
    )?;
    let js_nan_case = builder.build_or(
        abs_one_infinite_exponent,
        exponent_is_nan,
        "pow_js_nan_case",
    )?;
    let libm_result = lower_external_math_call(builder, f64_type, module, "pow", args)?;
    Ok(builder
        .build_select(
            js_nan_case,
            f64_type.const_float(f64::NAN),
            libm_result,
            "js_pow",
        )?
        .into_float_value())
}

fn apply_math_function_attributes<'ctx>(function: FunctionValue<'ctx>, module: &Module<'ctx>) {
    let context = module.get_context();
    let nounwind_id = Attribute::get_named_enum_kind_id("nounwind");
    if nounwind_id != 0 {
        function.add_attribute(
            AttributeLoc::Function,
            context.create_enum_attribute(nounwind_id, 0),
        );
    }
}

fn lower_xoshiro256pp_lane<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    args: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let lane = lower_js_to_u32_u64(
        context, module, builder, f64_type, function, args[0], "rng_lane",
    )?;
    let s0 = lower_rng_u64_state(
        context, module, builder, f64_type, function, args[1], args[2], "rng_s0",
    )?;
    let s1 = lower_rng_u64_state(
        context, module, builder, f64_type, function, args[3], args[4], "rng_s1",
    )?;
    let s2 = lower_rng_u64_state(
        context, module, builder, f64_type, function, args[5], args[6], "rng_s2",
    )?;
    let s3 = lower_rng_u64_state(
        context, module, builder, f64_type, function, args[7], args[8], "rng_s3",
    )?;

    let sum = builder.build_int_add(s0, s3, "rng_sum")?;
    let result = builder.build_int_add(
        lower_rotl_u64(builder, sum, 23, "rng_result_rot")?,
        s0,
        "rng_result",
    )?;
    let t = builder.build_left_shift(s1, i64_type.const_int(17, false), "rng_t")?;
    let next_s2 = builder.build_xor(s2, s0, "rng_s2_xor_s0")?;
    let next_s3 = builder.build_xor(s3, s1, "rng_s3_xor_s1")?;
    let next_s1 = builder.build_xor(s1, next_s2, "rng_s1_next")?;
    let next_s0 = builder.build_xor(s0, next_s3, "rng_s0_next")?;
    let next_s2 = builder.build_xor(next_s2, t, "rng_s2_next")?;
    let next_s3 = lower_rotl_u64(builder, next_s3, 45, "rng_s3_next")?;

    let values = [
        lower_low_u32_u64(builder, result, "rng_result_lo")?,
        lower_high_u32_u64(builder, result, "rng_result_hi")?,
        lower_low_u32_u64(builder, next_s0, "rng_s0_lo")?,
        lower_high_u32_u64(builder, next_s0, "rng_s0_hi")?,
        lower_low_u32_u64(builder, next_s1, "rng_s1_lo")?,
        lower_high_u32_u64(builder, next_s1, "rng_s1_hi")?,
        lower_low_u32_u64(builder, next_s2, "rng_s2_lo")?,
        lower_high_u32_u64(builder, next_s2, "rng_s2_hi")?,
        lower_low_u32_u64(builder, next_s3, "rng_s3_lo")?,
        lower_high_u32_u64(builder, next_s3, "rng_s3_hi")?,
    ];
    let mut selected = i64_type.const_zero();
    for (lane_index, value) in values.iter().enumerate().rev() {
        let matches_lane = builder.build_int_compare(
            inkwell::IntPredicate::EQ,
            lane,
            i64_type.const_int(lane_index as u64, false),
            "rng_lane_match",
        )?;
        selected = builder
            .build_select(matches_lane, *value, selected, "rng_lane_select")?
            .into_int_value();
    }
    Ok(builder.build_unsigned_int_to_float(selected, f64_type, "rng_float")?)
}

fn lower_rng_u64_state<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    low: FloatValue<'ctx>,
    high: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let low = lower_js_to_u32_u64(context, module, builder, f64_type, function, low, name)?;
    let high = lower_js_to_u32_u64(context, module, builder, f64_type, function, high, name)?;
    let shifted_high = builder.build_left_shift(high, i64_type.const_int(32, false), "rng_hi")?;
    Ok(builder.build_or(shifted_high, low, "rng_u64")?)
}

fn lower_rotl_u64<'ctx>(
    builder: &Builder<'ctx>,
    value: IntValue<'ctx>,
    amount: u64,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = value.get_type();
    let left = builder.build_left_shift(value, i64_type.const_int(amount, false), name)?;
    let right =
        builder.build_right_shift(value, i64_type.const_int(64 - amount, false), false, name)?;
    Ok(builder.build_or(left, right, name)?)
}

fn lower_low_u32_u64<'ctx>(
    builder: &Builder<'ctx>,
    value: IntValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = value.get_type();
    Ok(builder.build_and(value, i64_type.const_int(0xffff_ffff, false), name)?)
}

fn lower_high_u32_u64<'ctx>(
    builder: &Builder<'ctx>,
    value: IntValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = value.get_type();
    let shifted = builder.build_right_shift(value, i64_type.const_int(32, false), false, name)?;
    lower_low_u32_u64(builder, shifted, name)
}

fn allocate_bridge_arena<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    _f64_type: FloatType<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let ptr_type = context.ptr_type(AddressSpace::default());
    // Call into the Zig runtime to allocate the slab. hylo_arena_init owns
    // the slab for the process lifetime, initialises the offset cell to zero,
    // and returns the base pointer. This replaces the inline malloc call; the
    // hot-path bump (load offset / GEP / store offset) is still fully inline
    // in the generated LLVM IR — no Zig call per allocation.
    let init_fn = module.get_function("hylo_arena_init").unwrap_or_else(|| {
        module.add_function(
            "hylo_arena_init",
            ptr_type.fn_type(&[i64_type.into()], false),
            None,
        )
    });
    let capacity = i64_type.const_int(NATIVE_ARENA_SLOTS, false);
    Ok(builder
        .build_call(init_fn, &[capacity.into()], "native_arena_alloc")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("hylo_arena_init returned void".to_string()))?
        .into_pointer_value())
}

fn native_arena_pointer_global<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> GlobalValue<'ctx> {
    module.get_global("hylo_native_arena").unwrap_or_else(|| {
        let global = module.add_global(
            context.ptr_type(AddressSpace::default()),
            None,
            "hylo_native_arena",
        );
        global.set_initializer(&context.ptr_type(AddressSpace::default()).const_zero());
        global
    })
}

fn native_arena_offset_global<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> GlobalValue<'ctx> {
    module
        .get_global("hylo_native_arena_offset")
        .unwrap_or_else(|| {
            // Declare as an external global — no initializer — so the linker
            // resolves this symbol to the Zig-exported `hylo_native_arena_offset`
            // variable in hylo_arena.zig. The LLVM bump path (load / GEP /
            // store) runs inline against this cell; no Zig call per allocation.
            module.add_global(context.i64_type(), None, "hylo_native_arena_offset")
        })
}

/// B5 step 3b: the per-worker arena selected at chunk entry from the worker_id.
/// `base` is the slab base pointer (the value returned by `hylo_worker_arena_base`);
/// `offset_cell` is the i64 bump cell (`&hylo_worker_arena_offset[worker_id]`).
/// Threaded as `Option<WorkerArena>` down the chunk-body lowering: `Some` inside an
/// untagged frame-scoped parallel chunk routes every arena allocation to the worker's
/// private, lock-free arena; `None` everywhere else keeps the process-global arena, so
/// all existing codegen is byte-identical. `Copy` so forwarding is a trivial move.
#[derive(Clone, Copy)]
struct WorkerArena<'ctx> {
    base: PointerValue<'ctx>,
    offset_cell: PointerValue<'ctx>,
}

#[derive(Clone, Copy)]
struct ExceptionTarget<'ctx> {
    catch_block: BasicBlock<'ctx>,
    payload: PointerValue<'ctx>,
}

#[derive(Clone, Copy)]
struct ExceptionReturnTarget<'ctx> {
    status: PointerValue<'ctx>,
    payload: PointerValue<'ctx>,
}

/// Resolve the (slab base, offset cell) pair an allocation should bump: the
/// per-worker arena when inside an untagged frame-scoped chunk, else the
/// process-global arena (a load of the `hylo_native_arena` pointer + the
/// `hylo_native_arena_offset` cell).
fn resolve_arena_target<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<(PointerValue<'ctx>, PointerValue<'ctx>), InkwellBackendError> {
    match worker_arena {
        Some(w) => Ok((w.base, w.offset_cell)),
        None => {
            let arena = builder
                .build_load(
                    context.ptr_type(AddressSpace::default()),
                    native_arena_pointer_global(context, module).as_pointer_value(),
                    "native_arena",
                )?
                .into_pointer_value();
            let offset_slot = native_arena_offset_global(context, module).as_pointer_value();
            Ok((arena, offset_slot))
        }
    }
}

/// B5 step 3b: at the entry of an untagged frame-scoped chunk, resolve the per-worker
/// arena for `worker_id` (chunk param 3) by calling the Zig runtime exports once. The
/// base/offset_cell are then threaded into the body lowering so every arena allocation
/// bumps this worker's private slab. Both Zig functions return a pointer:
/// `hylo_worker_arena_base(worker_id) -> [*]f64` and
/// `hylo_worker_arena_offset_cell(worker_id) -> *u64`.
fn worker_arena_at_chunk_entry<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    worker_id: IntValue<'ctx>,
) -> Result<WorkerArena<'ctx>, InkwellBackendError> {
    let ptr_type = context.ptr_type(AddressSpace::default());
    let i64_type = context.i64_type();
    let base_fn = module
        .get_function("hylo_worker_arena_base")
        .unwrap_or_else(|| {
            module.add_function(
                "hylo_worker_arena_base",
                ptr_type.fn_type(&[i64_type.into()], false),
                None,
            )
        });
    let cell_fn = module
        .get_function("hylo_worker_arena_offset_cell")
        .unwrap_or_else(|| {
            module.add_function(
                "hylo_worker_arena_offset_cell",
                ptr_type.fn_type(&[i64_type.into()], false),
                None,
            )
        });
    let base = builder
        .build_call(base_fn, &[worker_id.into()], "worker_arena_base")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| {
            InkwellBackendError::Target("hylo_worker_arena_base returned void".to_string())
        })?
        .into_pointer_value();
    let offset_cell = builder
        .build_call(cell_fn, &[worker_id.into()], "worker_arena_offset_cell")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| {
            InkwellBackendError::Target("hylo_worker_arena_offset_cell returned void".to_string())
        })?
        .into_pointer_value();
    Ok(WorkerArena { base, offset_cell })
}

/// Store 0 into the per-worker arena offset cell — the per-iteration reset that bounds
/// the worker arena to one iteration's transients (frame-scoped within the chunk).
fn reset_worker_arena<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    worker_arena: WorkerArena<'ctx>,
) -> Result<(), InkwellBackendError> {
    builder.build_store(worker_arena.offset_cell, context.i64_type().const_zero())?;
    Ok(())
}

fn allocate_arena_slots<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    slot_count: u64,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let (arena, offset_slot) = resolve_arena_target(context, module, builder, worker_arena)?;
    let offset = builder
        .build_load(i64_type, offset_slot, "native_arena_offset")?
        .into_int_value();
    let pointer = unsafe { builder.build_in_bounds_gep(f64_type, arena, &[offset], name)? };
    let next = builder.build_int_add(
        offset,
        i64_type.const_int(slot_count, false),
        "native_arena_next_offset",
    )?;
    builder.build_store(offset_slot, next)?;
    Ok(pointer)
}

fn allocate_arena_slots_dynamic<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    slot_count: IntValue<'ctx>,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let (arena, offset_slot) = resolve_arena_target(context, module, builder, worker_arena)?;
    let offset = builder
        .build_load(i64_type, offset_slot, "native_arena_offset")?
        .into_int_value();
    let pointer = unsafe { builder.build_in_bounds_gep(f64_type, arena, &[offset], name)? };
    let next = builder.build_int_add(offset, slot_count, "native_arena_next_offset")?;
    builder.build_store(offset_slot, next)?;
    Ok(pointer)
}

fn native_allocation_counter_global<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    name: &str,
) -> GlobalValue<'ctx> {
    let global_name = format!("hylo_native_allocation_{name}");
    module.get_global(&global_name).unwrap_or_else(|| {
        let global = module.add_global(context.i64_type(), None, &global_name);
        global.set_initializer(&context.i64_type().const_zero());
        global
    })
}

fn native_map_epoch_global<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> GlobalValue<'ctx> {
    module
        .get_global(NATIVE_MAP_EPOCH_GLOBAL)
        .unwrap_or_else(|| {
            let global = module.add_global(context.i64_type(), None, NATIVE_MAP_EPOCH_GLOBAL);
            global.set_initializer(&context.i64_type().const_zero());
            global
        })
}

fn next_native_map_generation<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot = native_map_epoch_global(context, module).as_pointer_value();
    let current = builder
        .build_load(context.i64_type(), slot, "map_epoch_current")?
        .into_int_value();
    let next = builder.build_int_add(
        current,
        context.i64_type().const_int(1, false),
        "map_epoch_next",
    )?;
    builder.build_store(slot, next)?;
    Ok(builder.build_unsigned_int_to_float(next, f64_type, "map_generation")?)
}

fn mark_native_diagnostics_disabled<'ctx>(context: &'ctx Context, module: &Module<'ctx>) {
    if module
        .get_global(NATIVE_DIAGNOSTICS_DISABLED_GLOBAL)
        .is_none()
    {
        let global = module.add_global(
            context.bool_type(),
            None,
            NATIVE_DIAGNOSTICS_DISABLED_GLOBAL,
        );
        global.set_initializer(&context.bool_type().const_int(1, false));
    }
}

fn native_diagnostics_enabled(module: &Module<'_>) -> bool {
    module
        .get_global(NATIVE_DIAGNOSTICS_DISABLED_GLOBAL)
        .is_none()
}

fn reset_native_allocation_counters<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
) -> Result<(), InkwellBackendError> {
    for name in [
        "record_count",
        "record_slots",
        "array_count",
        "array_slots",
        "array_capacity",
        "array_peak_length",
        "array_overflow_count",
        "map_count",
        "map_slots",
        "map_capacity",
        "map_peak_entries",
        "map_overflow_count",
        "map_get_calls",
        "map_get_probes",
        "map_get_found",
    ] {
        builder.build_store(
            native_allocation_counter_global(context, module, name).as_pointer_value(),
            context.i64_type().const_zero(),
        )?;
    }
    Ok(())
}

fn load_native_allocation_counter<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    Ok(builder
        .build_load(
            context.i64_type(),
            native_allocation_counter_global(context, module, name).as_pointer_value(),
            "native_allocation_counter",
        )?
        .into_int_value())
}

fn increment_native_allocation_counter<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    name: &str,
    delta: u64,
) -> Result<(), InkwellBackendError> {
    if !native_diagnostics_enabled(module) {
        return Ok(());
    }
    let slot = native_allocation_counter_global(context, module, name).as_pointer_value();
    let current = builder
        .build_load(context.i64_type(), slot, "native_allocation_current")?
        .into_int_value();
    let next = builder.build_int_add(
        current,
        context.i64_type().const_int(delta, false),
        "native_allocation_next",
    )?;
    builder.build_store(slot, next)?;
    Ok(())
}

fn increment_native_allocation_counter_value<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    name: &str,
    delta: IntValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    if !native_diagnostics_enabled(module) {
        return Ok(());
    }
    let slot = native_allocation_counter_global(context, module, name).as_pointer_value();
    let current = builder
        .build_load(context.i64_type(), slot, "native_allocation_current")?
        .into_int_value();
    let next = builder.build_int_add(current, delta, "native_allocation_next")?;
    builder.build_store(slot, next)?;
    Ok(())
}

fn record_native_allocation<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    class: &str,
    slot_count: u64,
) -> Result<(), InkwellBackendError> {
    increment_native_allocation_counter(context, module, builder, &format!("{class}_count"), 1)?;
    increment_native_allocation_counter(
        context,
        module,
        builder,
        &format!("{class}_slots"),
        slot_count,
    )
}

fn record_native_allocation_value<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    class: &str,
    slot_count: IntValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    increment_native_allocation_counter(context, module, builder, &format!("{class}_count"), 1)?;
    increment_native_allocation_counter_value(
        context,
        module,
        builder,
        &format!("{class}_slots"),
        slot_count,
    )
}

fn update_native_max_counter<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    name: &str,
    candidate: IntValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    if !native_diagnostics_enabled(module) {
        return Ok(());
    }
    let slot = native_allocation_counter_global(context, module, name).as_pointer_value();
    let current = builder
        .build_load(context.i64_type(), slot, "native_max_current")?
        .into_int_value();
    let should_update = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        candidate,
        current,
        "native_max_should_update",
    )?;
    let next = builder
        .build_select(should_update, candidate, current, "native_max_next")?
        .into_int_value();
    builder.build_store(slot, next)?;
    Ok(())
}

fn current_function<'ctx>(
    builder: &Builder<'ctx>,
) -> Result<FunctionValue<'ctx>, InkwellBackendError> {
    builder
        .get_insert_block()
        .and_then(|block| block.get_parent())
        .ok_or_else(|| InkwellBackendError::Target("missing current function".to_string()))
}

fn build_entry_alloca<'ctx, T: BasicType<'ctx>>(
    builder: &Builder<'ctx>,
    function: FunctionValue<'ctx>,
    ty: T,
    name: &str,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let current_block = builder
        .get_insert_block()
        .ok_or_else(|| InkwellBackendError::Target("missing insertion block".to_string()))?;
    let entry_block = function
        .get_first_basic_block()
        .ok_or_else(|| InkwellBackendError::Target("missing entry block".to_string()))?;
    if let Some(first_instruction) = entry_block.get_first_instruction() {
        builder.position_before(&first_instruction);
    } else {
        builder.position_at_end(entry_block);
    }
    let slot = builder.build_alloca(ty, name)?;
    builder.position_at_end(current_block);
    Ok(slot)
}

fn lower_container_method<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    target: FloatValue<'ctx>,
    method: P2IrMethod,
    args: &[FloatValue<'ctx>],
    value_tables: &InkwellValueTables,
    map_capacity: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    match method {
        P2IrMethod::ArrayPop => array_pop(context, builder, f64_type, target),
        P2IrMethod::ArrayIndexOf => {
            let search = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(NATIVE_UNDEFINED_VALUE));
            array_index_of(context, builder, f64_type, target, search)
        }
        P2IrMethod::ArrayIncludes => {
            let search = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(NATIVE_UNDEFINED_VALUE));
            let idx = array_index_of(context, builder, f64_type, target, search)?;
            // indexOf returns -1 when not found; includes returns 1.0 (true) or 0.0 (false).
            let not_found = builder.build_float_compare(
                FloatPredicate::OLT,
                idx,
                f64_type.const_zero(),
                "includes_not_found",
            )?;
            Ok(builder
                .build_select(
                    not_found,
                    f64_type.const_zero(),
                    f64_type.const_float(1.0),
                    "includes_result",
                )?
                .into_float_value())
        }
        P2IrMethod::ArraySlice => {
            let start = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_zero());
            let end_arg = args.get(1).copied();
            array_slice(context, module, builder, f64_type, target, start, end_arg)
        }
        P2IrMethod::ArrayConcat => array_concat(context, module, builder, f64_type, target, args),
        P2IrMethod::ArrayPush => array_push(
            context,
            module,
            builder,
            f64_type,
            target,
            args.first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(NATIVE_UNDEFINED_VALUE)),
        ),
        P2IrMethod::ArraySplice => {
            let start = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            let delete_count = args
                .get(1)
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            array_splice(
                context,
                module,
                builder,
                f64_type,
                target,
                start,
                delete_count,
            )?;
            Ok(f64_type.const_float(NATIVE_UNDEFINED_VALUE))
        }
        P2IrMethod::MapSet => {
            let key = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            let value = args
                .get(1)
                .copied()
                .unwrap_or_else(|| f64_type.const_float(NATIVE_UNDEFINED_VALUE));
            map_set(
                context,
                module,
                builder,
                f64_type,
                target,
                key,
                value,
                map_capacity,
                value_tables.has_container_delete,
                true,
            )?;
            Ok(target)
        }
        P2IrMethod::SetAdd => {
            let key = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            map_set(
                context,
                module,
                builder,
                f64_type,
                target,
                key,
                f64_type.const_float(1.0),
                map_capacity,
                value_tables.has_container_delete,
                false,
            )?;
            Ok(target)
        }
        P2IrMethod::ContainerDelete => {
            let key = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            map_delete(context, builder, f64_type, target, key, map_capacity)
        }
        P2IrMethod::MapGet => {
            let key = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            map_get(
                context,
                module,
                builder,
                f64_type,
                target,
                key,
                value_tables.has_container_delete,
                map_capacity,
            )
        }
        P2IrMethod::MapHas => {
            let key = args
                .first()
                .copied()
                .unwrap_or_else(|| f64_type.const_float(0.0));
            map_has(
                context,
                module,
                builder,
                f64_type,
                target,
                key,
                value_tables.has_container_delete,
                map_capacity,
            )
        }
        P2IrMethod::MapValues => map_entries_snapshot(
            context,
            module,
            builder,
            f64_type,
            target,
            MapSnapshotElement::Value,
            map_capacity,
        ),
        P2IrMethod::SetValues => map_entries_snapshot(
            context,
            module,
            builder,
            f64_type,
            target,
            MapSnapshotElement::Key,
            map_capacity,
        ),
        P2IrMethod::StringMapGet
        | P2IrMethod::StringMapSet
        | P2IrMethod::StringMapHas
        | P2IrMethod::StringMapDelete
        | P2IrMethod::StringMapSize => {
            string_map_method(context, module, builder, f64_type, &method, target, args)
        }
    }
}

fn allocate_pair_key<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    left: FloatValue<'ctx>,
    right: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let left = lower_external_math_call(builder, f64_type, module, "trunc", &[left])?;
    let right = lower_external_math_call(builder, f64_type, module, "trunc", &[right])?;
    let biased_left = builder.build_float_add(
        left,
        f64_type.const_float(NATIVE_PAIR_KEY_BIAS),
        "pair_left_biased",
    )?;
    let scaled_left = builder.build_float_mul(
        biased_left,
        f64_type.const_float(NATIVE_PAIR_KEY_SCALE),
        "pair_left_scaled",
    )?;
    let biased_right = builder.build_float_add(
        right,
        f64_type.const_float(NATIVE_PAIR_KEY_BIAS),
        "pair_right_biased",
    )?;
    Ok(builder.build_float_add(scaled_left, biased_right, "pair_key")?)
}

fn allocate_array<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    allocate_array_with_capacity(
        context,
        module,
        builder,
        f64_type,
        NATIVE_ARRAY_CAPACITY,
        "array_alloc",
        None,
    )
}

fn allocate_array_with_capacity<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: u64,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    allocate_array_with_element_width(
        context,
        module,
        builder,
        f64_type,
        capacity,
        1,
        capacity,
        name,
        worker_arena,
    )
}

fn allocate_array_with_runtime_capacity<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: FloatValue<'ctx>,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    allocate_array_with_runtime_element_width(
        context,
        module,
        builder,
        f64_type,
        capacity,
        1,
        name,
        worker_arena,
    )
}

fn allocate_struct_array<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: u64,
    element_width: u64,
    selected_capacity: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    allocate_array_with_element_width(
        context,
        module,
        builder,
        f64_type,
        capacity,
        element_width,
        selected_capacity,
        "struct_array_alloc",
        None,
    )
}

fn allocate_struct_array_with_runtime_capacity<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: FloatValue<'ctx>,
    element_width: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    allocate_array_with_runtime_element_width(
        context,
        module,
        builder,
        f64_type,
        capacity,
        element_width,
        "struct_array_alloc",
        None,
    )
}

/// Allocate a Struct-of-Arrays layout for a struct array with `num_fields`
/// fields and a fixed `capacity`.
///
/// SoA layout (total = header + num_fields * capacity slots):
///   slot 0  : length (0.0 initially)
///   slot 1  : capacity (capacity as f64)
///   slot 2  : NATIVE_SOA_LAYOUT_MARKER (0.0) — identifies this as SoA
///   slots [header .. header + num_fields*capacity): F columns × N elements
///     column f starts at NATIVE_ARRAY_HEADER_SLOTS + f*capacity
///
/// Address of field f, element i: base + header + f*capacity + i
/// This is unit-stride per field, which allows LLVM to SIMD-vectorize field loops.
fn allocate_soa_struct_array<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: u64,
    num_fields: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot_count = NATIVE_ARRAY_HEADER_SLOTS + num_fields * capacity;
    update_native_max_counter(
        context,
        module,
        builder,
        "array_capacity",
        context.i64_type().const_int(capacity, false),
    )?;
    record_native_allocation(context, module, builder, "array", slot_count)?;
    let array = allocate_slots(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        "soa_struct_array_alloc",
        false,
        None,
    )?;
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    // slot 0: length = 0
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        0,
        f64_type.const_zero(),
    )?;
    // slot 1: capacity
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        1,
        f64_type.const_float(capacity as f64),
    )?;
    // slot 2: SoA layout marker
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        2,
        f64_type.const_float(NATIVE_SOA_LAYOUT_MARKER),
    )?;
    Ok(array)
}

fn allocate_array_with_element_width<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: u64,
    element_width: u64,
    selected_capacity: u64,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot_count = NATIVE_ARRAY_HEADER_SLOTS + (capacity * element_width);
    update_native_max_counter(
        context,
        module,
        builder,
        "array_capacity",
        context.i64_type().const_int(selected_capacity, false),
    )?;
    record_native_allocation(context, module, builder, "array", slot_count)?;
    let array = allocate_slots(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        name,
        false,
        worker_arena,
    )?;
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        0,
        f64_type.const_zero(),
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        1,
        f64_type.const_float(capacity as f64),
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        2,
        f64_type.const_float(element_width as f64),
    )?;
    Ok(array)
}

fn allocate_array_with_runtime_element_width<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: FloatValue<'ctx>,
    element_width: u64,
    name: &str,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let zero = f64_type.const_zero();
    let is_positive = builder.build_float_compare(
        FloatPredicate::OGT,
        capacity,
        zero,
        "array_capacity_positive",
    )?;
    let positive_capacity =
        builder.build_select(is_positive, capacity, zero, "array_capacity_clamped")?;
    let capacity_index = builder.build_float_to_unsigned_int(
        positive_capacity.into_float_value(),
        i64_type,
        "array_capacity_i",
    )?;
    let selected_capacity = builder.build_select(
        builder.build_int_compare(
            inkwell::IntPredicate::UGT,
            capacity_index,
            i64_type.const_zero(),
            "array_capacity_nonzero",
        )?,
        capacity_index,
        i64_type.const_int(1, false),
        "array_selected_capacity",
    )?;
    let element_slots = builder.build_int_mul(
        selected_capacity.into_int_value(),
        i64_type.const_int(element_width, false),
        "array_element_slots",
    )?;
    let slot_count = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        element_slots,
        "array_slot_count",
    )?;
    update_native_max_counter(
        context,
        module,
        builder,
        "array_capacity",
        selected_capacity.into_int_value(),
    )?;
    record_native_allocation_value(context, module, builder, "array", slot_count)?;
    let pointer = allocate_arena_slots_dynamic(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        name,
        worker_arena,
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        0,
        f64_type.const_zero(),
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        1,
        builder.build_unsigned_int_to_float(
            selected_capacity.into_int_value(),
            f64_type,
            "array_capacity_f",
        )?,
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        2,
        f64_type.const_float(element_width as f64),
    )?;
    pointer_to_handle(context, builder, f64_type, pointer)
}

// ── String-map Zig ABI declarations ──────────────────────────────────────────

fn declare_str_intern<'ctx>(context: &'ctx Context, module: &Module<'ctx>) -> FunctionValue<'ctx> {
    if let Some(f) = module.get_function("hylo_str_intern") {
        return f;
    }
    let ptr_type = context.ptr_type(AddressSpace::default());
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_str_intern",
        i64_type.fn_type(&[ptr_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_str_intern_n_int<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    if let Some(f) = module.get_function("hylo_str_intern_n_int") {
        return f;
    }
    let ptr_type = context.ptr_type(AddressSpace::default());
    let i64_type = context.i64_type();
    module.add_function(
        "hylo_str_intern_n_int",
        i64_type.fn_type(&[ptr_type.into(), i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_smap_create<'ctx>(context: &'ctx Context, module: &Module<'ctx>) -> FunctionValue<'ctx> {
    if let Some(f) = module.get_function("hylo_smap_create") {
        return f;
    }
    let i64_type = context.i64_type();
    module.add_function("hylo_smap_create", i64_type.fn_type(&[], false), None)
}

fn declare_smap_fn1<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    name: &'static str,
) -> FunctionValue<'ctx> {
    // (i64 handle) → void
    if let Some(f) = module.get_function(name) {
        return f;
    }
    let i64_type = context.i64_type();
    let void_type = context.void_type();
    module.add_function(name, void_type.fn_type(&[i64_type.into()], false), None)
}

fn declare_smap_fn2_void<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    name: &'static str,
) -> FunctionValue<'ctx> {
    // (i64 handle, i64 key_id) → void
    if let Some(f) = module.get_function(name) {
        return f;
    }
    let i64_type = context.i64_type();
    let void_type = context.void_type();
    module.add_function(
        name,
        void_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_smap_fn2_i64<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    name: &'static str,
) -> FunctionValue<'ctx> {
    // (i64 handle, i64 key_id) → i64
    if let Some(f) = module.get_function(name) {
        return f;
    }
    let i64_type = context.i64_type();
    module.add_function(
        name,
        i64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_smap_fn2_f64<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    name: &'static str,
) -> FunctionValue<'ctx> {
    // (i64 handle, i64 key_id) → f64
    if let Some(f) = module.get_function(name) {
        return f;
    }
    let i64_type = context.i64_type();
    let f64_type = context.f64_type();
    module.add_function(
        name,
        f64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
        None,
    )
}

fn declare_smap_set<'ctx>(context: &'ctx Context, module: &Module<'ctx>) -> FunctionValue<'ctx> {
    // hylo_smap_set(handle: i64, key_id: i64, value: f64) → void
    if let Some(f) = module.get_function("hylo_smap_set") {
        return f;
    }
    let i64_type = context.i64_type();
    let f64_type = context.f64_type();
    let void_type = context.void_type();
    module.add_function(
        "hylo_smap_set",
        void_type.fn_type(&[i64_type.into(), i64_type.into(), f64_type.into()], false),
        None,
    )
}

fn allocate_string_map<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    record_native_allocation(context, module, builder, "string_map", 1)?;
    let create_fn = declare_smap_create(context, module);
    let handle_i64 = builder
        .build_call(create_fn, &[], "smap_create")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("smap_create returned void".to_string()))?
        .into_int_value();
    // Convert i64 handle to f64 so it fits the existing local-variable model.
    // All handles are small positive integers (≤ MAX_MAPS = 256), exact in f64.
    let handle_f64 = builder.build_signed_int_to_float(handle_i64, f64_type, "smap_handle_f64")?;
    Ok(handle_f64)
}

fn lower_string_template<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    parts: &[StringTemplatePart],
    number_values: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    // Fast path: single literal → intern a static global string.
    if parts.len() == 1 {
        if let StringTemplatePart::Literal(s) = &parts[0] {
            let ptr = builder.build_global_string_ptr(s.as_str(), "str_lit_ptr")?;
            let len = i64_type.const_int(s.len() as u64, false);
            let intern_fn = declare_str_intern(context, module);
            let id_i64 = builder
                .build_call(
                    intern_fn,
                    &[ptr.as_pointer_value().into(), len.into()],
                    "str_intern",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("str_intern returned void".to_string()))?
                .into_int_value();
            return Ok(builder.build_signed_int_to_float(id_i64, f64_type, "str_id_f64")?);
        }
    }
    // Common case: prefix_literal + number (e.g. `n${id}`).
    // Use hylo_str_intern_n_int for this pattern to avoid a heap alloc.
    if parts.len() == 2 {
        if let (StringTemplatePart::Literal(prefix), StringTemplatePart::Number(_)) =
            (&parts[0], &parts[1])
        {
            let ptr = builder.build_global_string_ptr(prefix.as_str(), "tmpl_prefix_ptr")?;
            let prefix_len = i64_type.const_int(prefix.len() as u64, false);
            let num_f64 = number_values[0];
            let num_i64 = builder.build_float_to_signed_int(num_f64, i64_type, "tmpl_num_i64")?;
            let intern_n_fn = declare_str_intern_n_int(context, module);
            let id_i64 = builder
                .build_call(
                    intern_n_fn,
                    &[
                        ptr.as_pointer_value().into(),
                        prefix_len.into(),
                        num_i64.into(),
                    ],
                    "str_intern_n",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target("str_intern_n_int returned void".to_string())
                })?
                .into_int_value();
            return Ok(builder.build_signed_int_to_float(id_i64, f64_type, "str_id_f64")?);
        }
    }
    // General fallback: format via snprintf into a stack buffer.
    let buf_type = context.i8_type().array_type(256);
    let buf = builder.build_alloca(buf_type, "tmpl_buf")?;
    let ptr_type = context.ptr_type(AddressSpace::default());
    let i32_type = context.i32_type();
    let snprintf_fn = module.get_function("snprintf").unwrap_or_else(|| {
        module.add_function(
            "snprintf",
            i32_type.fn_type(&[ptr_type.into(), i64_type.into()], true),
            None,
        )
    });
    // Build format string from parts.
    let mut fmt_string = String::new();
    for part in parts {
        match part {
            StringTemplatePart::Literal(s) => {
                fmt_string.push_str(&s.replace('%', "%%"));
            }
            StringTemplatePart::Number(_) => fmt_string.push_str("%lld"),
        }
    }
    let fmt_ptr = builder.build_global_string_ptr(&fmt_string, "tmpl_fmt")?;
    let size_256 = i64_type.const_int(256, false);
    // buf is already an opaque pointer (LLVM 17+ / inkwell opaque pointers).
    let buf_ptr = buf;
    let mut call_args: Vec<inkwell::values::BasicMetadataValueEnum> = vec![
        buf_ptr.into(),
        size_256.into(),
        fmt_ptr.as_pointer_value().into(),
    ];
    let mut num_idx = 0;
    for part in parts {
        if matches!(part, StringTemplatePart::Number(_)) {
            let num_f64 = number_values[num_idx];
            let num_i64 = builder.build_float_to_signed_int(num_f64, i64_type, "tmpl_narg")?;
            call_args.push(num_i64.into());
            num_idx += 1;
        }
    }
    let written = builder
        .build_call(snprintf_fn, &call_args, "snprintf_result")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("snprintf returned void".to_string()))?
        .into_int_value();
    let written_i64 = builder.build_int_z_extend(written, i64_type, "snprintf_len")?;
    let intern_fn = declare_str_intern(context, module);
    let id_i64 = builder
        .build_call(
            intern_fn,
            &[buf_ptr.into(), written_i64.into()],
            "str_intern_gen",
        )?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("str_intern returned void".to_string()))?
        .into_int_value();
    Ok(builder.build_signed_int_to_float(id_i64, f64_type, "str_id_f64")?)
}

fn string_map_method<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    method: &P2IrMethod,
    handle_f64: FloatValue<'ctx>,
    args: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let handle_i64 = builder.build_float_to_signed_int(handle_f64, i64_type, "smap_handle_i64")?;
    let undefined = f64_type.const_float(NATIVE_UNDEFINED_VALUE);

    match method {
        P2IrMethod::StringMapSet => {
            let key_f64 = args.first().copied().unwrap_or(undefined);
            let val_f64 = args.get(1).copied().unwrap_or(undefined);
            let key_i64 = builder.build_float_to_signed_int(key_f64, i64_type, "smap_key_i64")?;
            let set_fn = declare_smap_set(context, module);
            builder.build_call(
                set_fn,
                &[handle_i64.into(), key_i64.into(), val_f64.into()],
                "smap_set",
            )?;
            Ok(handle_f64)
        }
        P2IrMethod::StringMapGet => {
            let key_f64 = args.first().copied().unwrap_or(undefined);
            let key_i64 = builder.build_float_to_signed_int(key_f64, i64_type, "smap_key_i64")?;
            let get_fn = declare_smap_fn2_f64(context, module, "hylo_smap_get");
            let result = builder
                .build_call(get_fn, &[handle_i64.into(), key_i64.into()], "smap_get")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("smap_get returned void".to_string()))?
                .into_float_value();
            Ok(result)
        }
        P2IrMethod::StringMapHas => {
            let key_f64 = args.first().copied().unwrap_or(undefined);
            let key_i64 = builder.build_float_to_signed_int(key_f64, i64_type, "smap_key_i64")?;
            let has_fn = declare_smap_fn2_i64(context, module, "hylo_smap_has");
            let result_i64 = builder
                .build_call(has_fn, &[handle_i64.into(), key_i64.into()], "smap_has")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("smap_has returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "smap_has_f64")?)
        }
        P2IrMethod::StringMapDelete => {
            let key_f64 = args.first().copied().unwrap_or(undefined);
            let key_i64 = builder.build_float_to_signed_int(key_f64, i64_type, "smap_key_i64")?;
            let has_fn = declare_smap_fn2_i64(context, module, "hylo_smap_has");
            let has_i64 = builder
                .build_call(
                    has_fn,
                    &[handle_i64.into(), key_i64.into()],
                    "smap_delete_has",
                )?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("smap_has returned void".to_string()))?
                .into_int_value();
            let del_fn = declare_smap_fn2_void(context, module, "hylo_smap_delete");
            builder.build_call(del_fn, &[handle_i64.into(), key_i64.into()], "smap_del")?;
            Ok(builder.build_signed_int_to_float(has_i64, f64_type, "smap_delete_f64")?)
        }
        P2IrMethod::StringMapSize => {
            let size_fn = declare_smap_fn1(context, module, "hylo_smap_size");
            let result_i64 = builder
                .build_call(size_fn, &[handle_i64.into()], "smap_size")?
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| InkwellBackendError::Target("smap_size returned void".to_string()))?
                .into_int_value();
            Ok(builder.build_signed_int_to_float(result_i64, f64_type, "smap_size_f64")?)
        }
        _ => unreachable!("string_map_method called with non-StringMap method"),
    }
}

fn allocate_map<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    capacity: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    if capacity == 0 || !capacity.is_power_of_two() {
        return Err(InkwellBackendError::Target(format!(
            "native map capacity must be a non-zero power of two, got {capacity}",
        )));
    }
    let slot_count = NATIVE_MAP_HEADER_SLOTS + (capacity * NATIVE_MAP_ENTRY_SLOTS) + capacity;
    record_native_allocation(context, module, builder, "map", slot_count)?;
    update_native_max_counter(
        context,
        module,
        builder,
        "map_capacity",
        context.i64_type().const_int(capacity, false),
    )?;
    let map = allocate_slots(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        "map_alloc",
        false,
        None,
    )?;
    let pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let generation = next_native_map_generation(context, module, builder, f64_type)?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        0,
        f64_type.const_zero(),
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        1,
        f64_type.const_zero(),
    )?;
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        2,
        f64_type.const_float(capacity as f64),
    )?;
    store_slot(context, builder, f64_type, pointer, 3, generation)?;
    Ok(map)
}

fn allocate_slots<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    slot_count: u64,
    name: &str,
    initialize_slots: bool,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let pointer = allocate_arena_slots(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        name,
        worker_arena,
    )?;
    if initialize_slots {
        for index in 0..slot_count {
            store_slot(
                context,
                builder,
                f64_type,
                pointer,
                index,
                f64_type.const_zero(),
            )?;
        }
    }
    pointer_to_handle(context, builder, f64_type, pointer)
}

/// Direct numeric append for a frontend-certified closed buffer.
///
/// The StaticArrayPush lane gate requires a native handle and numeric scalar,
/// and the frontend emits this operation only after it has accounted for the
/// target's entire mutation lifetime against its static capacity. Consequently
/// this helper intentionally does not read capacity or element width and emits
/// no overflow, tag, unbox, or representation branch.
fn static_array_push<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    value: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index =
        builder.build_float_to_unsigned_int(length, context.i64_type(), "static_array_len_i")?;
    let element_index = builder.build_int_add(
        length_index,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "static_array_push_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "static_array_push_slot",
    )?;
    builder.build_store(slot, value)?;
    let next_length = builder.build_float_add(
        length,
        f64_type.const_float(1.0),
        "static_array_next_length",
    )?;
    store_slot(context, builder, f64_type, pointer, 0, next_length)?;
    Ok(())
}

fn array_push<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    value: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let capacity = load_slot(context, builder, f64_type, pointer, 1)?;
    let element_width = load_slot(context, builder, f64_type, pointer, 2)?;
    let length_index =
        builder.build_float_to_unsigned_int(length, context.i64_type(), "array_len_i")?;
    let capacity_index =
        builder.build_float_to_unsigned_int(capacity, context.i64_type(), "array_capacity_i")?;
    let element_width_index = builder.build_float_to_unsigned_int(
        element_width,
        context.i64_type(),
        "array_element_width_i",
    )?;
    let next_length_index = builder.build_int_add(
        length_index,
        context.i64_type().const_int(1, false),
        "array_peak_candidate",
    )?;
    update_native_max_counter(
        context,
        module,
        builder,
        "array_peak_length",
        next_length_index,
    )?;
    let result_slot = builder.build_alloca(f64_type, "array_push_result")?;
    let has_capacity = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        length_index,
        capacity_index,
        "array_has_capacity",
    )?;
    let write_block = context.append_basic_block(function, "array_push.write");
    let overflow_block = context.append_basic_block(function, "array_push.overflow");
    let after_block = context.append_basic_block(function, "array_push.after");
    builder.build_conditional_branch(has_capacity, write_block, overflow_block)?;

    builder.position_at_end(overflow_block);
    increment_native_allocation_counter(context, module, builder, "array_overflow_count", 1)?;
    // Past capacity the element used to be dropped and the push reported the old
    // length, so a program that pushed more than NATIVE_ARRAY_CAPACITY items
    // silently lost them and read a short array afterwards -- a wrong answer, not
    // a frontier. The dense layout cannot grow, so this fails hard instead.
    // Whoever makes arrays growable should delete this trap, not the check.
    let trap = module.get_function("llvm.trap").unwrap_or_else(|| {
        module.add_function("llvm.trap", context.void_type().fn_type(&[], false), None)
    });
    builder.build_call(trap, &[], "array_push_overflow_trap")?;
    builder.build_store(result_slot, length)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(write_block);
    let element_offset = builder.build_int_mul(
        length_index,
        element_width_index,
        "array_push_element_offset",
    )?;
    let element_index = builder.build_int_add(
        element_offset,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "array_push_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "array_push_slot",
    )?;
    let is_value_array = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        element_width_index,
        context.i64_type().const_int(1, false),
        "array_push_is_value_array",
    )?;
    let value_write_block = context.append_basic_block(function, "array_push.value");
    let record_write_block = context.append_basic_block(function, "array_push.record");
    let after_write_block = context.append_basic_block(function, "array_push.after_write");
    builder.build_conditional_branch(is_value_array, value_write_block, record_write_block)?;

    builder.position_at_end(value_write_block);
    builder.build_store(slot, value)?;
    builder.build_unconditional_branch(after_write_block)?;

    builder.position_at_end(record_write_block);
    let source = handle_to_pointer(context, builder, f64_type, value)?;
    let copy_index_slot = builder.build_alloca(context.i64_type(), "array_push_copy_index")?;
    builder.build_store(copy_index_slot, context.i64_type().const_zero())?;
    let copy_condition_block = context.append_basic_block(function, "array_push.copy_condition");
    let copy_body_block = context.append_basic_block(function, "array_push.copy_body");
    builder.build_unconditional_branch(copy_condition_block)?;

    builder.position_at_end(copy_condition_block);
    let copy_index = builder
        .build_load(
            context.i64_type(),
            copy_index_slot,
            "array_push_copy_index_load",
        )?
        .into_int_value();
    let should_copy = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        copy_index,
        element_width_index,
        "array_push_should_copy",
    )?;
    builder.build_conditional_branch(should_copy, copy_body_block, after_write_block)?;

    builder.position_at_end(copy_body_block);
    let source_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        source,
        copy_index,
        "array_push_source_slot",
    )?;
    let target_index =
        builder.build_int_add(element_index, copy_index, "array_push_target_index")?;
    let target_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        target_index,
        "array_push_target_slot",
    )?;
    let copied = builder
        .build_load(f64_type, source_slot, "array_push_copied")?
        .into_float_value();
    builder.build_store(target_slot, copied)?;
    let next_copy_index = builder.build_int_add(
        copy_index,
        context.i64_type().const_int(1, false),
        "array_push_copy_next",
    )?;
    builder.build_store(copy_index_slot, next_copy_index)?;
    builder.build_unconditional_branch(copy_condition_block)?;

    builder.position_at_end(after_write_block);
    let next = builder.build_float_add(length, f64_type.const_float(1.0), "array_len_next")?;
    store_slot(context, builder, f64_type, pointer, 0, next)?;
    builder.build_store(result_slot, next)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "array_push_result_value")?
        .into_float_value())
}

fn array_splice<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    start: FloatValue<'ctx>,
    delete_count: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let element_width = load_slot(context, builder, f64_type, pointer, 2)?;
    let length_index = builder.build_float_to_signed_int(length, i64_type, "splice_len_i")?;
    let element_width_index =
        builder.build_float_to_signed_int(element_width, i64_type, "splice_width_i")?;
    let raw_start = lower_external_math_call(builder, f64_type, module, "trunc", &[start])?;
    let raw_delete = lower_external_math_call(builder, f64_type, module, "trunc", &[delete_count])?;
    let raw_start_index =
        builder.build_float_to_signed_int(raw_start, i64_type, "splice_start_i")?;
    let raw_delete_index =
        builder.build_float_to_signed_int(raw_delete, i64_type, "splice_delete_i")?;
    let zero = i64_type.const_zero();
    let raw_start_negative = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        raw_start_index,
        zero,
        "splice_start_negative",
    )?;
    let negative_start_candidate =
        builder.build_int_add(length_index, raw_start_index, "splice_negative_start")?;
    let negative_start_below_zero = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        negative_start_candidate,
        zero,
        "splice_negative_start_below_zero",
    )?;
    let negative_start = builder
        .build_select(
            negative_start_below_zero,
            zero,
            negative_start_candidate,
            "splice_negative_start_clamped",
        )?
        .into_int_value();
    let positive_start_above_length = builder.build_int_compare(
        inkwell::IntPredicate::SGT,
        raw_start_index,
        length_index,
        "splice_positive_start_above_length",
    )?;
    let positive_start = builder
        .build_select(
            positive_start_above_length,
            length_index,
            raw_start_index,
            "splice_positive_start_clamped",
        )?
        .into_int_value();
    let start_index = builder
        .build_select(
            raw_start_negative,
            negative_start,
            positive_start,
            "splice_start_clamped",
        )?
        .into_int_value();
    let raw_delete_negative = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        raw_delete_index,
        zero,
        "splice_delete_negative",
    )?;
    let non_negative_delete = builder
        .build_select(
            raw_delete_negative,
            zero,
            raw_delete_index,
            "splice_delete_non_negative",
        )?
        .into_int_value();
    let remaining = builder.build_int_sub(length_index, start_index, "splice_remaining")?;
    let delete_above_remaining = builder.build_int_compare(
        inkwell::IntPredicate::SGT,
        non_negative_delete,
        remaining,
        "splice_delete_above_remaining",
    )?;
    let delete_index = builder
        .build_select(
            delete_above_remaining,
            remaining,
            non_negative_delete,
            "splice_delete_clamped",
        )?
        .into_int_value();
    let source_index = builder.build_int_add(start_index, delete_index, "splice_source_start")?;
    let write_slot = builder.build_alloca(i64_type, "splice_write")?;
    let source_slot = builder.build_alloca(i64_type, "splice_source")?;
    builder.build_store(write_slot, start_index)?;
    builder.build_store(source_slot, source_index)?;
    let condition_block = context.append_basic_block(function, "array_splice.condition");
    let body_block = context.append_basic_block(function, "array_splice.body");
    let after_block = context.append_basic_block(function, "array_splice.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let source = builder
        .build_load(i64_type, source_slot, "splice_source_load")?
        .into_int_value();
    let should_copy = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        source,
        length_index,
        "splice_should_copy",
    )?;
    builder.build_conditional_branch(should_copy, body_block, after_block)?;

    builder.position_at_end(body_block);
    let write = builder
        .build_load(i64_type, write_slot, "splice_write_load")?
        .into_int_value();
    let width_slot = builder.build_alloca(i64_type, "splice_width_slot")?;
    builder.build_store(width_slot, zero)?;
    let width_condition_block =
        context.append_basic_block(function, "array_splice.width_condition");
    let width_body_block = context.append_basic_block(function, "array_splice.width_body");
    let width_after_block = context.append_basic_block(function, "array_splice.width_after");
    builder.build_unconditional_branch(width_condition_block)?;

    builder.position_at_end(width_condition_block);
    let offset = builder
        .build_load(i64_type, width_slot, "splice_width_load")?
        .into_int_value();
    let should_copy_slot = builder.build_int_compare(
        inkwell::IntPredicate::SLT,
        offset,
        element_width_index,
        "splice_should_copy_slot",
    )?;
    builder.build_conditional_branch(should_copy_slot, width_body_block, width_after_block)?;

    builder.position_at_end(width_body_block);
    let header = i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false);
    let source_element_offset =
        builder.build_int_mul(source, element_width_index, "splice_source_element_offset")?;
    let source_element_index =
        builder.build_int_add(header, source_element_offset, "splice_source_element_index")?;
    let source_index =
        builder.build_int_add(source_element_index, offset, "splice_source_index")?;
    let target_element_offset =
        builder.build_int_mul(write, element_width_index, "splice_target_element_offset")?;
    let target_element_index =
        builder.build_int_add(header, target_element_offset, "splice_target_element_index")?;
    let target_index =
        builder.build_int_add(target_element_index, offset, "splice_target_index")?;
    let source_pointer = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        source_index,
        "splice_source_slot",
    )?;
    let target_pointer = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        target_index,
        "splice_target_slot",
    )?;
    let copied = builder
        .build_load(f64_type, source_pointer, "splice_copied")?
        .into_float_value();
    builder.build_store(target_pointer, copied)?;
    let next_offset =
        builder.build_int_add(offset, i64_type.const_int(1, false), "splice_next_offset")?;
    builder.build_store(width_slot, next_offset)?;
    builder.build_unconditional_branch(width_condition_block)?;

    builder.position_at_end(width_after_block);
    let next_source =
        builder.build_int_add(source, i64_type.const_int(1, false), "splice_next_source")?;
    let next_write =
        builder.build_int_add(write, i64_type.const_int(1, false), "splice_next_write")?;
    builder.build_store(source_slot, next_source)?;
    builder.build_store(write_slot, next_write)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    let next_length = builder.build_int_sub(length_index, delete_index, "splice_next_length")?;
    let next_length_float =
        builder.build_signed_int_to_float(next_length, f64_type, "splice_next_length_f")?;
    store_slot(context, builder, f64_type, pointer, 0, next_length_float)?;
    Ok(())
}

/// Remove and return the last element of a value array. Returns
/// `NATIVE_UNDEFINED_VALUE` when the array is empty, matching JS semantics.
/// Only value arrays (element_width == 1) are supported; struct arrays are
/// outside the static surface targeted by Phase 0.
fn array_pop<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index = builder.build_float_to_unsigned_int(length, i64_type, "pop_len_i")?;

    let result_slot = builder.build_alloca(f64_type, "pop_result")?;
    builder.build_store(result_slot, f64_type.const_float(NATIVE_UNDEFINED_VALUE))?;

    let is_nonempty = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        length_index,
        i64_type.const_zero(),
        "pop_nonempty",
    )?;
    let write_block = context.append_basic_block(function, "array_pop.read");
    let after_block = context.append_basic_block(function, "array_pop.after");
    builder.build_conditional_branch(is_nonempty, write_block, after_block)?;

    builder.position_at_end(write_block);
    let last_index =
        builder.build_int_sub(length_index, i64_type.const_int(1, false), "pop_last_i")?;
    let element_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        last_index,
        "pop_element_slot",
    )?;
    let element_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_slot_index,
        "pop_element_ptr",
    )?;
    let value = builder
        .build_load(f64_type, element_ptr, "pop_value")?
        .into_float_value();
    builder.build_store(result_slot, value)?;
    let new_length = builder.build_unsigned_int_to_float(last_index, f64_type, "pop_new_len_f")?;
    store_slot(context, builder, f64_type, pointer, 0, new_length)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "pop_result_val")?
        .into_float_value())
}

/// Return the first index of `search` in a value array, or -1.0 if not found.
/// Uses IEEE-754 ordered equality (OEQ) — matches JS `===` for numeric values.
/// Block structure:
///   entry → condition → body → found → after
///                     → next → condition
///                   → after (out-of-bounds)
fn array_index_of<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    search: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index = builder.build_float_to_unsigned_int(length, i64_type, "indexof_len_i")?;

    let result_slot = builder.build_alloca(f64_type, "indexof_result")?;
    builder.build_store(result_slot, f64_type.const_float(-1.0))?;
    let index_slot = builder.build_alloca(i64_type, "indexof_i")?;
    builder.build_store(index_slot, i64_type.const_zero())?;

    let condition_block = context.append_basic_block(function, "array_indexof.condition");
    let body_block = context.append_basic_block(function, "array_indexof.body");
    let found_block = context.append_basic_block(function, "array_indexof.found");
    let next_block = context.append_basic_block(function, "array_indexof.next");
    let after_block = context.append_basic_block(function, "array_indexof.after");

    builder.build_unconditional_branch(condition_block)?;

    // condition: i < length?
    builder.position_at_end(condition_block);
    let i = builder
        .build_load(i64_type, index_slot, "indexof_i_load")?
        .into_int_value();
    let in_bounds = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        i,
        length_index,
        "indexof_in_bounds",
    )?;
    builder.build_conditional_branch(in_bounds, body_block, after_block)?;

    // body: load element, check equality
    builder.position_at_end(body_block);
    let element_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        i,
        "indexof_element_slot",
    )?;
    let element_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_slot_index,
        "indexof_element_ptr",
    )?;
    let element = builder
        .build_load(f64_type, element_ptr, "indexof_element")?
        .into_float_value();
    // Array.prototype.indexOf uses IsStrictlyEqual, which is an ordered float
    // compare for two numbers (so +0 matches -0 and NaN matches nothing) and a
    // bit compare for two NaN-boxed values (so `undefined` matches `undefined`).
    // A plain OEQ answers false for every boxed operand, because an ordered
    // compare against a NaN is false.
    let numeric_match =
        builder.build_float_compare(FloatPredicate::OEQ, element, search, "indexof_match_num")?;
    let element_bits = builder
        .build_bit_cast(element, i64_type, "indexof_element_bits")?
        .into_int_value();
    let search_bits = builder
        .build_bit_cast(search, i64_type, "indexof_search_bits")?
        .into_int_value();
    let masked = builder.build_and(
        search_bits,
        i64_type.const_int(HYLO_NAN_MASK, false),
        "indexof_search_masked",
    )?;
    let search_is_tagged = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        masked,
        i64_type.const_int(HYLO_NAN_TAG, false),
        "indexof_search_tagged",
    )?;
    let bits_equal = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        element_bits,
        search_bits,
        "indexof_match_bits",
    )?;
    let tagged_match = builder.build_and(search_is_tagged, bits_equal, "indexof_match_tagged")?;
    let is_match = builder.build_or(numeric_match, tagged_match, "indexof_match")?;
    builder.build_conditional_branch(is_match, found_block, next_block)?;

    // found: store result and jump to after
    builder.position_at_end(found_block);
    let i_as_f64 = builder.build_unsigned_int_to_float(i, f64_type, "indexof_i_f64")?;
    builder.build_store(result_slot, i_as_f64)?;
    builder.build_unconditional_branch(after_block)?;

    // next: increment i and loop
    builder.position_at_end(next_block);
    let next_i = builder.build_int_add(i, i64_type.const_int(1, false), "indexof_next_i")?;
    builder.build_store(index_slot, next_i)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "indexof_result_val")?
        .into_float_value())
}

/// Return a new value array containing elements from `start` (inclusive) to
/// `end` (exclusive). `end` defaults to the array length if not provided.
/// Negative indices are not supported (blocked at the frontend for Phase 0).
/// The new array is allocated with the same default capacity as `allocate_array`.
fn array_slice<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    start: FloatValue<'ctx>,
    end_arg: Option<FloatValue<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index = builder.build_float_to_unsigned_int(length, i64_type, "slice_len_i")?;

    // Compute clamped start index.
    let raw_start = builder.build_float_to_unsigned_int(start, i64_type, "slice_start_i")?;
    let start_above_length = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        raw_start,
        length_index,
        "slice_start_above_len",
    )?;
    let start_index = builder
        .build_select(
            start_above_length,
            length_index,
            raw_start,
            "slice_start_clamped",
        )?
        .into_int_value();

    // Compute clamped end index.
    let end_index = if let Some(end_val) = end_arg {
        let raw_end = builder.build_float_to_unsigned_int(end_val, i64_type, "slice_end_i")?;
        let end_above_length = builder.build_int_compare(
            inkwell::IntPredicate::UGT,
            raw_end,
            length_index,
            "slice_end_above_len",
        )?;
        builder
            .build_select(end_above_length, length_index, raw_end, "slice_end_clamped")?
            .into_int_value()
    } else {
        length_index
    };

    // count = max(0, end - start)
    let end_below_start = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        end_index,
        start_index,
        "slice_end_below_start",
    )?;
    let count = builder
        .build_select(
            end_below_start,
            i64_type.const_zero(),
            builder.build_int_sub(end_index, start_index, "slice_raw_count")?,
            "slice_count",
        )?
        .into_int_value();
    let count_float = builder.build_unsigned_int_to_float(count, f64_type, "slice_count_f")?;

    // Allocate new value array with runtime capacity = count.
    let result_array = allocate_array_with_runtime_capacity(
        context,
        module,
        builder,
        f64_type,
        count_float,
        "slice_alloc",
        None,
    )?;
    let result_pointer = handle_to_pointer(context, builder, f64_type, result_array)?;

    // Copy elements from [start_index, end_index) into the new array.
    let copy_slot = builder.build_alloca(i64_type, "slice_copy_i")?;
    builder.build_store(copy_slot, i64_type.const_zero())?;

    let condition_block = context.append_basic_block(function, "array_slice.condition");
    let body_block = context.append_basic_block(function, "array_slice.body");
    let after_block = context.append_basic_block(function, "array_slice.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let ci = builder
        .build_load(i64_type, copy_slot, "slice_ci")?
        .into_int_value();
    let should_copy =
        builder.build_int_compare(inkwell::IntPredicate::ULT, ci, count, "slice_should_copy")?;
    builder.build_conditional_branch(should_copy, body_block, after_block)?;

    builder.position_at_end(body_block);
    let src_idx = builder.build_int_add(start_index, ci, "slice_src_idx")?;
    let src_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        src_idx,
        "slice_src_slot",
    )?;
    let src_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        src_slot_index,
        "slice_src_ptr",
    )?;
    let dst_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        ci,
        "slice_dst_slot",
    )?;
    let dst_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        result_pointer,
        dst_slot_index,
        "slice_dst_ptr",
    )?;
    let val = builder
        .build_load(f64_type, src_ptr, "slice_val")?
        .into_float_value();
    builder.build_store(dst_ptr, val)?;
    let next_ci = builder.build_int_add(ci, i64_type.const_int(1, false), "slice_next_ci")?;
    builder.build_store(copy_slot, next_ci)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    // Set length of result array.
    store_slot(context, builder, f64_type, result_pointer, 0, count_float)?;
    Ok(result_array)
}

fn array_concat<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    args: &[FloatValue<'ctx>],
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let source_pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let source_length = load_slot(context, builder, f64_type, source_pointer, 0)?;
    let source_length_i =
        builder.build_float_to_unsigned_int(source_length, i64_type, "concat_source_len_i")?;
    let total_slot = builder.build_alloca(i64_type, "concat_total_len")?;
    builder.build_store(total_slot, source_length_i)?;

    for arg in args {
        let arg_pointer = handle_to_pointer(context, builder, f64_type, *arg)?;
        let arg_length = load_slot(context, builder, f64_type, arg_pointer, 0)?;
        let arg_length_i =
            builder.build_float_to_unsigned_int(arg_length, i64_type, "concat_arg_len_i")?;
        let current_total = builder
            .build_load(i64_type, total_slot, "concat_total_load")?
            .into_int_value();
        let next_total = builder.build_int_add(current_total, arg_length_i, "concat_total_next")?;
        builder.build_store(total_slot, next_total)?;
    }

    let total_i = builder
        .build_load(i64_type, total_slot, "concat_total_final")?
        .into_int_value();
    let total_f = builder.build_unsigned_int_to_float(total_i, f64_type, "concat_total_f")?;
    let result = allocate_array_with_runtime_capacity(
        context,
        module,
        builder,
        f64_type,
        total_f,
        "concat_alloc",
        None,
    )?;
    let result_pointer = handle_to_pointer(context, builder, f64_type, result)?;
    let write_slot = builder.build_alloca(i64_type, "concat_write_index")?;
    builder.build_store(write_slot, i64_type.const_zero())?;

    copy_value_array_slots(
        context,
        builder,
        f64_type,
        result_pointer,
        write_slot,
        source_pointer,
        source_length_i,
        "concat_self",
    )?;
    for arg in args {
        let arg_pointer = handle_to_pointer(context, builder, f64_type, *arg)?;
        let arg_length = load_slot(context, builder, f64_type, arg_pointer, 0)?;
        let arg_length_i =
            builder.build_float_to_unsigned_int(arg_length, i64_type, "concat_arg_copy_len_i")?;
        copy_value_array_slots(
            context,
            builder,
            f64_type,
            result_pointer,
            write_slot,
            arg_pointer,
            arg_length_i,
            "concat_arg",
        )?;
    }

    store_slot(context, builder, f64_type, result_pointer, 0, total_f)?;
    Ok(result)
}

fn copy_value_array_slots<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    result_pointer: PointerValue<'ctx>,
    write_slot: PointerValue<'ctx>,
    source_pointer: PointerValue<'ctx>,
    source_length: IntValue<'ctx>,
    name: &str,
) -> Result<(), InkwellBackendError> {
    let function = current_function(builder)?;
    let i64_type = context.i64_type();
    let read_slot = builder.build_alloca(i64_type, &format!("{name}_read_index"))?;
    builder.build_store(read_slot, i64_type.const_zero())?;
    let condition_block = context.append_basic_block(function, &format!("{name}.condition"));
    let body_block = context.append_basic_block(function, &format!("{name}.body"));
    let after_block = context.append_basic_block(function, &format!("{name}.after"));
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let read_index = builder
        .build_load(i64_type, read_slot, &format!("{name}_read_load"))?
        .into_int_value();
    let should_copy = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        read_index,
        source_length,
        &format!("{name}_should_copy"),
    )?;
    builder.build_conditional_branch(should_copy, body_block, after_block)?;

    builder.position_at_end(body_block);
    let write_index = builder
        .build_load(i64_type, write_slot, &format!("{name}_write_load"))?
        .into_int_value();
    let source_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        read_index,
        &format!("{name}_source_slot"),
    )?;
    let target_slot_index = builder.build_int_add(
        i64_type.const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        write_index,
        &format!("{name}_target_slot"),
    )?;
    let source_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        source_pointer,
        source_slot_index,
        &format!("{name}_source_ptr"),
    )?;
    let target_ptr = dynamic_slot(
        context,
        builder,
        f64_type,
        result_pointer,
        target_slot_index,
        &format!("{name}_target_ptr"),
    )?;
    let copied = builder
        .build_load(f64_type, source_ptr, &format!("{name}_copied"))?
        .into_float_value();
    builder.build_store(target_ptr, copied)?;
    let next_read = builder.build_int_add(
        read_index,
        i64_type.const_int(1, false),
        &format!("{name}_next_read"),
    )?;
    let next_write = builder.build_int_add(
        write_index,
        i64_type.const_int(1, false),
        &format!("{name}_next_write"),
    )?;
    builder.build_store(read_slot, next_read)?;
    builder.build_store(write_slot, next_write)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(())
}

fn load_array_element<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    element_width: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let index = builder.build_float_to_unsigned_int(index, context.i64_type(), "array_index_i")?;
    load_array_element_i64(context, builder, f64_type, array, index, element_width)
}

/// Element read with an index already lowered to `i64`. Used by the gather-index
/// fast path: a proven integer shadow (loop IV or a hoisted `const x = arr[i]`
/// index) reaches the GEP without re-emitting the per-access `fptoui`. The body is
/// identical to `load_array_element` after the conversion, so the two paths are
/// bit-identical for any index value.
fn load_array_element_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: IntValue<'ctx>,
    element_width: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_width_index = context.i64_type().const_int(element_width, false);
    let element_offset =
        builder.build_int_mul(index, element_width_index, "array_element_offset")?;
    let element_index = builder.build_int_add(
        element_offset,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "array_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "array_element_slot",
    )?;
    let result_slot = builder.build_alloca(f64_type, "array_element_result")?;
    let is_value_array = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        element_width_index,
        context.i64_type().const_int(1, false),
        "array_element_is_value_array",
    )?;
    let value_block = context.append_basic_block(function, "array_element.value");
    let record_block = context.append_basic_block(function, "array_element.record");
    let after_block = context.append_basic_block(function, "array_element.after");
    builder.build_conditional_branch(is_value_array, value_block, record_block)?;

    builder.position_at_end(value_block);
    let value = builder
        .build_load(f64_type, slot, "array_element_value")?
        .into_float_value();
    builder.build_store(result_slot, value)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(record_block);
    let record = pointer_to_handle(context, builder, f64_type, slot)?;
    builder.build_store(result_slot, record)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "array_element_result_value")?
        .into_float_value())
}

/// Frontend-certified S1 numeric array read. Unlike the generic helper, this
/// never branches on element width and never re-boxes record handles.
fn load_static_array_element_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: IntValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_index = builder.build_int_add(
        index,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "static_array_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "static_array_element_slot",
    )?;
    Ok(builder
        .build_load(f64_type, slot, "static_array_element_value")?
        .into_float_value())
}

fn store_array_element<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    value: FloatValue<'ctx>,
    element_width: u64,
) -> Result<(), InkwellBackendError> {
    let index = builder.build_float_to_unsigned_int(index, context.i64_type(), "store_index_i")?;
    store_array_element_i64(
        context,
        builder,
        f64_type,
        array,
        index,
        value,
        element_width,
    )
}

/// Element write with an index already lowered to `i64` (gather-index fast path).
/// Identical to `store_array_element` after the conversion.
fn store_array_element_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: IntValue<'ctx>,
    value: FloatValue<'ctx>,
    element_width: u64,
) -> Result<(), InkwellBackendError> {
    let function = current_function(builder)?;
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_width_index = context.i64_type().const_int(element_width, false);
    let element_offset =
        builder.build_int_mul(index, element_width_index, "store_element_offset")?;
    let element_index = builder.build_int_add(
        element_offset,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "store_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "store_element_slot",
    )?;
    let is_value_array = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        element_width_index,
        context.i64_type().const_int(1, false),
        "store_element_is_value_array",
    )?;
    let value_block = context.append_basic_block(function, "store_element.value");
    let record_block = context.append_basic_block(function, "store_element.record");
    let after_block = context.append_basic_block(function, "store_element.after");
    builder.build_conditional_branch(is_value_array, value_block, record_block)?;

    // Dense value array: store f64 directly.
    builder.position_at_end(value_block);
    builder.build_store(slot, value)?;
    builder.build_unconditional_branch(after_block)?;

    // Record array: the handle is a float-encoded pointer; store back into the slot.
    builder.position_at_end(record_block);
    builder.build_store(slot, value)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(after_block);
    let current_length = load_slot(context, builder, f64_type, pointer, 0)?;
    let current_length_i =
        builder.build_float_to_unsigned_int(current_length, context.i64_type(), "store_len_i")?;
    let next_index = builder.build_int_add(
        index,
        context.i64_type().const_int(1, false),
        "store_next_index",
    )?;
    let extends_length = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        next_index,
        current_length_i,
        "store_extends_length",
    )?;
    let next_length_i = builder
        .build_select(
            extends_length,
            next_index,
            current_length_i,
            "store_next_length_i",
        )?
        .into_int_value();
    let next_length =
        builder.build_unsigned_int_to_float(next_length_i, f64_type, "store_next_length")?;
    store_slot(context, builder, f64_type, pointer, 0, next_length)?;
    Ok(())
}

/// Frontend-certified S1 numeric array write. The dense-index proof accounts for
/// bounds; the helper emits one direct f64 store and preserves JS `.length` by
/// writing max(old_length, index + 1).
fn store_static_array_element_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: IntValue<'ctx>,
    value: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_index = builder.build_int_add(
        index,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "static_store_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "static_store_element_slot",
    )?;
    builder.build_store(slot, value)?;

    let current_length = load_slot(context, builder, f64_type, pointer, 0)?;
    let current_length_i = builder.build_float_to_unsigned_int(
        current_length,
        context.i64_type(),
        "static_store_len_i",
    )?;
    let next_index = builder.build_int_add(
        index,
        context.i64_type().const_int(1, false),
        "static_store_next_index",
    )?;
    let extends_length = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        next_index,
        current_length_i,
        "static_store_extends_length",
    )?;
    let next_length_i = builder
        .build_select(
            extends_length,
            next_index,
            current_length_i,
            "static_store_next_length_i",
        )?
        .into_int_value();
    let next_length =
        builder.build_unsigned_int_to_float(next_length_i, f64_type, "static_store_next_length")?;
    store_slot(context, builder, f64_type, pointer, 0, next_length)?;
    Ok(())
}

/// Frontend-certified S1 numeric array write whose `.length` is unobservable for
/// the target's lifetime. Emits only the direct element store.
fn store_static_array_element_no_length_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: IntValue<'ctx>,
    value: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_index = builder.build_int_add(
        index,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "static_store_no_length_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "static_store_no_length_element_slot",
    )?;
    builder.build_store(slot, value)?;
    Ok(())
}

fn load_struct_array_element<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    element_width: usize,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let index = builder.build_float_to_unsigned_int(index, context.i64_type(), "struct_index_i")?;
    let element_offset = builder.build_int_mul(
        index,
        context.i64_type().const_int(element_width as u64, false),
        "struct_element_offset",
    )?;
    let element_index = builder.build_int_add(
        element_offset,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        "struct_element_index",
    )?;
    let slot = dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        element_index,
        "struct_element_slot",
    )?;
    pointer_to_handle(context, builder, f64_type, slot)
}

fn materialize_struct_array_element<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    fields: &[String],
    value_tables: &InkwellValueTables,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let record_fields = fields
        .iter()
        .map(|field| P2IrRecordField {
            name: field.clone(),
            value: P2IrExpr::Const(0.0),
        })
        .collect::<Vec<_>>();
    let record = allocate_record(
        context,
        module,
        builder,
        f64_type,
        &record_fields,
        value_tables,
        None,
    )?;
    for field in fields {
        // materialize_struct_array_element is only reached from StructIndex which
        // is an incoherence trigger: SoA arrays never have StructIndex accesses,
        // so is_soa is always false here. AoS path is always correct.
        let value = load_struct_array_field(
            context, builder, f64_type, array, index, fields, field, false, None,
        )?;
        store_record_field(
            context,
            builder,
            f64_type,
            record,
            field,
            value,
            value_tables,
        )?;
    }
    Ok(record)
}

fn load_struct_array_field<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    fields: &[String],
    field: &str,
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot = if is_soa {
        soa_struct_array_field_slot(
            context, builder, f64_type, array, index, fields, field, soa_cap,
        )?
    } else {
        struct_array_field_slot(context, builder, f64_type, array, index, fields, field)?
    };
    let loaded = builder
        .build_load(f64_type, slot, "struct_array_field")?
        .into_float_value();
    tag_struct_array_field_access(context, loaded.as_instruction(), field);
    Ok(loaded)
}

fn store_struct_array_field<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    fields: &[String],
    field: &str,
    value: FloatValue<'ctx>,
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<(), InkwellBackendError> {
    let slot = if is_soa {
        soa_struct_array_field_slot(
            context, builder, f64_type, array, index, fields, field, soa_cap,
        )?
    } else {
        struct_array_field_slot(context, builder, f64_type, array, index, fields, field)?
    };
    let store = builder.build_store(slot, value)?;
    tag_struct_array_field_access(context, Some(store), field);
    Ok(())
}

/// i64-index variants of `load_struct_array_field` / `store_struct_array_field`.
/// Used when the loop induction variable is a proven integer counter lowered as
/// an i64 alloca.  The SoA path passes `element_i` directly to
/// `soa_struct_array_field_slot_i64`, skipping the `fptoui` round-trip that
/// defeats the LLVM loop vectorizer's IV recognition.  The AoS path has no
/// analogous issue (it is not the vectorization target), so it falls back to
/// `uitofp` → `fptoui` via the existing float slot — correct and unambiguous.
fn load_struct_array_field_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    element_i: IntValue<'ctx>,
    fields: &[String],
    field: &str,
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot = if is_soa {
        soa_struct_array_field_slot_i64(
            context, builder, f64_type, array, element_i, fields, field, soa_cap,
        )?
    } else {
        // AoS: convert i64 → f64 and reuse the existing float path.
        let index_f64 = builder.build_unsigned_int_to_float(element_i, f64_type, "aosfield_i2f")?;
        struct_array_field_slot(context, builder, f64_type, array, index_f64, fields, field)?
    };
    let loaded = builder
        .build_load(f64_type, slot, "struct_array_field")?
        .into_float_value();
    tag_struct_array_field_access(context, loaded.as_instruction(), field);
    Ok(loaded)
}

fn store_struct_array_field_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    element_i: IntValue<'ctx>,
    fields: &[String],
    field: &str,
    value: FloatValue<'ctx>,
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<(), InkwellBackendError> {
    let slot = if is_soa {
        soa_struct_array_field_slot_i64(
            context, builder, f64_type, array, element_i, fields, field, soa_cap,
        )?
    } else {
        let index_f64 = builder.build_unsigned_int_to_float(element_i, f64_type, "aosfield_i2f")?;
        struct_array_field_slot(context, builder, f64_type, array, index_f64, fields, field)?
    };
    let store = builder.build_store(slot, value)?;
    tag_struct_array_field_access(context, Some(store), field);
    Ok(())
}

/// Attach a TBAA access tag to a struct-array field load/store so LLVM knows
/// distinct fields never alias through the shared arena pointer. This is the
/// frontend-proven disjoint-field fact reaching LLVM: each field name maps to a
/// distinct scalar type descriptor under a common root, so an access of field
/// `x` is provably independent of an access of field `y`. Accesses of the same
/// field share one type (conservative may-alias), and every untagged arena
/// bookkeeping access stays conservatively aliasing, so the only no-alias claim
/// made here is field-vs-field, which always holds: distinct fields occupy
/// distinct element slots and distinct arrays occupy disjoint arena regions.
fn tag_struct_array_field_access<'ctx>(
    context: &'ctx Context,
    instruction: Option<inkwell::values::InstructionValue<'ctx>>,
    field: &str,
) {
    let Some(instruction) = instruction else {
        return;
    };
    let tag = struct_array_field_tbaa_tag(context, field);
    let kind_id = context.get_kind_id("tbaa");
    let _ = instruction.set_metadata(tag, kind_id);
}

fn struct_array_field_tbaa_tag<'ctx>(context: &'ctx Context, field: &str) -> MetadataValue<'ctx> {
    let root = context.metadata_node(&[context.metadata_string("hylo-tbaa-root").into()]);
    let field_type = context.metadata_node(&[
        context
            .metadata_string(&format!("hylo-field-{field}"))
            .into(),
        root.into(),
    ]);
    context.metadata_node(&[
        field_type.into(),
        field_type.into(),
        context.i64_type().const_zero().into(),
    ])
}

fn struct_array_push<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    fields: &[String],
    value: FloatValue<'ctx>,
    value_tables: &InkwellValueTables,
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index =
        builder.build_float_to_unsigned_int(length, context.i64_type(), "struct_push_len_i")?;
    let next_length_index = builder.build_int_add(
        length_index,
        context.i64_type().const_int(1, false),
        "struct_push_peak_candidate",
    )?;
    update_native_max_counter(
        context,
        module,
        builder,
        "array_peak_length",
        next_length_index,
    )?;
    for field in fields {
        let field_value =
            load_record_field(context, builder, f64_type, value, field, value_tables)?;
        store_struct_array_field(
            context,
            builder,
            f64_type,
            array,
            length,
            fields,
            field,
            field_value,
            is_soa,
            soa_cap,
        )?;
    }
    let next =
        builder.build_float_add(length, f64_type.const_float(1.0), "struct_push_len_next")?;
    store_slot(context, builder, f64_type, pointer, 0, next)
}

fn struct_array_push_fields<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    fields: &[String],
    values: &[(&str, FloatValue<'ctx>)],
    is_soa: bool,
    soa_cap: Option<u64>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let length = load_slot(context, builder, f64_type, pointer, 0)?;
    let length_index =
        builder.build_float_to_unsigned_int(length, context.i64_type(), "struct_push_len_i")?;
    let next_length_index = builder.build_int_add(
        length_index,
        context.i64_type().const_int(1, false),
        "struct_push_peak_candidate",
    )?;
    update_native_max_counter(
        context,
        module,
        builder,
        "array_peak_length",
        next_length_index,
    )?;
    if is_soa {
        // SoA path: each field is a separate column.  Column f starts at
        // NATIVE_ARRAY_HEADER_SLOTS + f * capacity.
        // Fast path: use the compile-time constant capacity to keep the address
        // expression affine; otherwise fall back to a header load + fptoui.
        let capacity_i = if let Some(cap) = soa_cap {
            context.i64_type().const_int(cap, false)
        } else {
            let capacity_f64 = load_slot(context, builder, f64_type, pointer, 1)?;
            builder.build_float_to_unsigned_int(
                capacity_f64,
                context.i64_type(),
                "soa_push_cap_i",
            )?
        };
        for (field_idx, field) in fields.iter().enumerate() {
            let field_value = values
                .iter()
                .find(|(name, _)| *name == field)
                .map(|(_, value)| *value)
                .ok_or_else(|| {
                    InkwellBackendError::Target(format!(
                        "soa struct array push field `{field}` is missing from projected values"
                    ))
                })?;
            // column_start = header + field_idx * capacity
            let col_offset = builder.build_int_mul(
                context.i64_type().const_int(field_idx as u64, false),
                capacity_i,
                "soa_push_col_offset",
            )?;
            let col_base = builder.build_int_add(
                context
                    .i64_type()
                    .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
                col_offset,
                "soa_push_col_base",
            )?;
            // slot = col_base + length_index (element index)
            let slot_index =
                builder.build_int_add(col_base, length_index, "soa_push_slot_index")?;
            let slot = dynamic_slot(
                context,
                builder,
                f64_type,
                pointer,
                slot_index,
                "soa_push_field_slot",
            )?;
            builder.build_store(slot, field_value)?;
        }
    } else {
        // AoS path: original layout
        let element_width = fields.len() as u64 + 1;
        let element_offset = builder.build_int_mul(
            length_index,
            context.i64_type().const_int(element_width, false),
            "struct_push_element_offset",
        )?;
        let element_base_index = builder.build_int_add(
            element_offset,
            context
                .i64_type()
                .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
            "struct_push_element_base_index",
        )?;
        for (offset, field) in fields.iter().enumerate() {
            let field_value = values
                .iter()
                .find(|(name, _)| *name == field)
                .map(|(_, value)| *value)
                .ok_or_else(|| {
                    InkwellBackendError::Target(format!(
                        "struct array push field `{field}` is missing from projected values"
                    ))
                })?;
            let field_index = builder.build_int_add(
                element_base_index,
                context.i64_type().const_int(offset as u64 + 1, false),
                "struct_push_field_index",
            )?;
            let slot = dynamic_slot(
                context,
                builder,
                f64_type,
                pointer,
                field_index,
                "struct_push_field_slot",
            )?;
            builder.build_store(slot, field_value)?;
        }
    }
    let next =
        builder.build_float_add(length, f64_type.const_float(1.0), "struct_push_len_next")?;
    store_slot(context, builder, f64_type, pointer, 0, next)
}

/// Compute the arena slot pointer for a SoA struct-array field access.
///
/// SoA address formula: base + header + field_idx * capacity + element_index
///
/// This produces unit-stride access per field (step = 1 slot = 8 bytes),
/// enabling LLVM to auto-vectorize loops over a single field column.
///
/// `soa_cap` — when `Some(c)`, the column-base offset is computed entirely from
/// LLVM integer constants (no header load, no fptoui), keeping the full address
/// expression affine in the loop index so the vectorizer can recognise it.
/// When `None` the original header-load + fptoui path is used (correct for
/// arrays whose capacity is only known at runtime).
fn soa_struct_array_field_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    fields: &[String],
    field: &str,
    soa_cap: Option<u64>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let element_i =
        builder.build_float_to_unsigned_int(index, context.i64_type(), "soa_field_elem_i")?;
    let field_idx = fields
        .iter()
        .position(|candidate| candidate == field)
        .ok_or_else(|| {
            InkwellBackendError::Target(format!(
                "soa struct array field `{field}` is missing from proven field set"
            ))
        })? as u64;
    // column_start = header + field_idx * capacity
    // Fast path: capacity is a compile-time constant — no header load, no fptoui.
    // The entire col_base expression folds to a single i64 constant, giving LLVM
    // a clean affine index on every field access.
    let capacity_i = if let Some(cap) = soa_cap {
        context.i64_type().const_int(cap, false)
    } else {
        // Fallback: load capacity from header slot 1 (runtime value).
        let capacity_f64 = load_slot(context, builder, f64_type, pointer, 1)?;
        builder.build_float_to_unsigned_int(capacity_f64, context.i64_type(), "soa_field_cap_i")?
    };
    let col_offset = builder.build_int_mul(
        context.i64_type().const_int(field_idx, false),
        capacity_i,
        "soa_field_col_offset",
    )?;
    let col_base = builder.build_int_add(
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        col_offset,
        "soa_field_col_base",
    )?;
    // slot = col_base + element_index  → unit-stride per field
    let slot_index = builder.build_int_add(col_base, element_i, "soa_field_slot_index")?;
    dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        slot_index,
        "soa_field_slot",
    )
}

/// i64 variant of `soa_struct_array_field_slot`: accepts a native i64 index
/// directly, skipping the `fptoui` round-trip.  Used when the loop induction
/// variable is a proven integer counter lowered as an i64 alloca.
fn soa_struct_array_field_slot_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    element_i: IntValue<'ctx>,
    fields: &[String],
    field: &str,
    soa_cap: Option<u64>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let field_idx = fields
        .iter()
        .position(|candidate| candidate == field)
        .ok_or_else(|| {
            InkwellBackendError::Target(format!(
                "soa struct array field `{field}` is missing from proven field set"
            ))
        })? as u64;
    let capacity_i = if let Some(cap) = soa_cap {
        context.i64_type().const_int(cap, false)
    } else {
        let capacity_f64 = load_slot(context, builder, f64_type, pointer, 1)?;
        builder.build_float_to_unsigned_int(capacity_f64, context.i64_type(), "soa_field_cap_i")?
    };
    let col_offset = builder.build_int_mul(
        context.i64_type().const_int(field_idx, false),
        capacity_i,
        "soa_field_col_offset",
    )?;
    let col_base = builder.build_int_add(
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS, false),
        col_offset,
        "soa_field_col_base",
    )?;
    let slot_index = builder.build_int_add(col_base, element_i, "soa_field_slot_index")?;
    dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        slot_index,
        "soa_field_slot",
    )
}

fn struct_array_field_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    index: FloatValue<'ctx>,
    fields: &[String],
    field: &str,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    let index = builder.build_float_to_unsigned_int(index, context.i64_type(), "struct_field_i")?;
    let field_offset = fields
        .iter()
        .position(|candidate| candidate == field)
        .map(|offset| offset as u64 + 1)
        .ok_or_else(|| {
            InkwellBackendError::Target(format!(
                "struct array field `{field}` is missing from proven field set"
            ))
        })?;
    let element_width = fields.len() as u64 + 1;
    let element_offset = builder.build_int_mul(
        index,
        context.i64_type().const_int(element_width, false),
        "struct_field_element_offset",
    )?;
    let field_index = builder.build_int_add(
        element_offset,
        context
            .i64_type()
            .const_int(NATIVE_ARRAY_HEADER_SLOTS + field_offset, false),
        "struct_field_index",
    )?;
    dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        field_index,
        "struct_field_slot",
    )
}

fn load_array_length<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    load_slot(context, builder, f64_type, pointer, 0)
}

fn store_array_length<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    array: FloatValue<'ctx>,
    length: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let pointer = handle_to_pointer(context, builder, f64_type, array)?;
    store_slot(context, builder, f64_type, pointer, 0, length)
}

fn map_set<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    value: FloatValue<'ctx>,
    capacity_hint: Option<u64>,
    has_container_delete: bool,
    store_existing_value: bool,
) -> Result<(), InkwellBackendError> {
    let function = current_function(builder)?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let length = load_slot(context, builder, f64_type, map_pointer, 0)?;
    let next_order = load_slot(context, builder, f64_type, map_pointer, 1)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let length_index =
        builder.build_float_to_unsigned_int(length, context.i64_type(), "map_len_i")?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_set_probe")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;
    let condition_block = context.append_basic_block(function, "map_set.condition");
    let body_block = context.append_basic_block(function, "map_set.body");
    let insert_block = context.append_basic_block(function, "map_set.insert");
    let compare_block = context.append_basic_block(function, "map_set.compare");
    let update_block = context.append_basic_block(function, "map_set.update");
    let next_block = context.append_basic_block(function, "map_set.next");
    let overflow_block = context.append_basic_block(function, "map_set.overflow");
    let after_block = context.append_basic_block(function, "map_set.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_set_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_set_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, overflow_block)?;

    builder.position_at_end(body_block);
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_used")
        .map_err(InkwellBackendError::from)?
        .into_float_value();
    let empty = if has_container_delete {
        map_used_is_empty(builder, f64_type, used, generation, "map_slot_empty")?
    } else {
        map_used_is_empty_no_delete(builder, used, generation, "map_slot_empty")?
    };
    builder.build_conditional_branch(empty, insert_block, compare_block)?;

    builder.position_at_end(overflow_block);
    increment_native_allocation_counter(context, module, builder, "map_overflow_count", 1)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(insert_block);
    builder.build_store(used_slot, generation)?;
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_key_offset",
        )?,
        "map_key_slot",
    )?;
    builder.build_store(key_slot, key)?;
    let value_slot = map_value_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    builder.build_store(value_slot, value)?;
    let order_slot = map_order_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    builder.build_store(order_slot, next_order)?;
    store_map_order_index(
        context,
        builder,
        f64_type,
        map_pointer,
        capacity,
        next_order,
        index,
    )?;
    let next = builder.build_float_add(length, f64_type.const_float(1.0), "map_len_next")?;
    let next_order_value =
        builder.build_float_add(next_order, f64_type.const_float(1.0), "map_order_next")?;
    store_slot(context, builder, f64_type, map_pointer, 0, next)?;
    store_slot(context, builder, f64_type, map_pointer, 1, next_order_value)?;
    let next_length_index = builder.build_int_add(
        length_index,
        context.i64_type().const_int(1, false),
        "map_peak_candidate",
    )?;
    update_native_max_counter(
        context,
        module,
        builder,
        "map_peak_entries",
        next_length_index,
    )?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_compare_key_offset",
        )?,
        "map_compare_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_compare_key")?
        .into_float_value();
    let matches = builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_set_eq")?;
    builder.build_conditional_branch(matches, update_block, next_block)?;

    builder.position_at_end(update_block);
    if has_container_delete {
        let was_deleted =
            map_used_is_deleted(builder, f64_type, used, generation, "map_set_was_deleted")?;
        builder.build_store(used_slot, generation)?;
        let order_slot = map_order_slot(context, builder, f64_type, map_pointer, entry_offset)?;
        let current_order = builder
            .build_load(f64_type, order_slot, "map_set_current_order")?
            .into_float_value();
        let selected_order = builder
            .build_select(
                was_deleted,
                next_order,
                current_order,
                "map_set_selected_order",
            )?
            .into_float_value();
        builder.build_store(order_slot, selected_order)?;
        store_map_order_index(
            context,
            builder,
            f64_type,
            map_pointer,
            capacity,
            selected_order,
            index,
        )?;
        let next_order_value = builder.build_float_add(
            next_order,
            f64_type.const_float(1.0),
            "map_reinsert_order_next",
        )?;
        let selected_next_order = builder
            .build_select(
                was_deleted,
                next_order_value,
                next_order,
                "map_set_selected_next_order",
            )?
            .into_float_value();
        store_slot(
            context,
            builder,
            f64_type,
            map_pointer,
            1,
            selected_next_order,
        )?;
    }
    if store_existing_value {
        let value_slot = map_value_slot_named(
            context,
            builder,
            f64_type,
            map_pointer,
            entry_offset,
            "map_update_value_offset",
            "map_update_value_slot",
        )?;
        builder.build_store(value_slot, value)?;
    }
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(next_block);
    let next_probe = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_set_next_probe",
    )?;
    builder.build_store(probe_slot, next_probe)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(())
}

fn map_value_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    entry_offset: IntValue<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    map_value_slot_named(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_value_offset",
        "map_value_slot",
    )
}

fn map_value_slot_named<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    entry_offset: IntValue<'ctx>,
    offset_name: &str,
    slot_name: &str,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(2, false),
            offset_name,
        )?,
        slot_name,
    )
}

fn map_key_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    entry_offset: IntValue<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_key_offset",
        )?,
        "map_key_slot",
    )
}

fn map_order_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    entry_offset: IntValue<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(3, false),
            "map_order_offset",
        )?,
        "map_order_slot",
    )
}

fn load_map_capacity<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let capacity = load_slot(context, builder, f64_type, map_pointer, 2)?;
    Ok(builder.build_float_to_unsigned_int(capacity, context.i64_type(), "map_capacity_i")?)
}

fn load_map_generation<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    load_slot(context, builder, f64_type, map_pointer, 3)
}

fn map_deleted_marker<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    generation: FloatValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    Ok(builder.build_float_sub(f64_type.const_zero(), generation, "map_deleted_marker")?)
}

fn map_used_is_present<'ctx>(
    builder: &Builder<'ctx>,
    used: FloatValue<'ctx>,
    generation: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    Ok(builder.build_float_compare(FloatPredicate::OEQ, used, generation, name)?)
}

fn map_used_is_empty_no_delete<'ctx>(
    builder: &Builder<'ctx>,
    used: FloatValue<'ctx>,
    generation: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    Ok(builder.build_float_compare(FloatPredicate::ONE, used, generation, name)?)
}

fn map_used_is_deleted<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    used: FloatValue<'ctx>,
    generation: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let deleted = map_deleted_marker(builder, f64_type, generation)?;
    Ok(builder.build_float_compare(FloatPredicate::OEQ, used, deleted, name)?)
}

fn map_used_is_empty<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    used: FloatValue<'ctx>,
    generation: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let present = map_used_is_present(builder, used, generation, &format!("{name}_present"))?;
    let deleted = map_used_is_deleted(
        builder,
        f64_type,
        used,
        generation,
        &format!("{name}_deleted"),
    )?;
    let active = builder.build_or(present, deleted, &format!("{name}_active"))?;
    Ok(builder.build_not(active, name)?)
}

fn map_capacity_index<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    capacity_hint: Option<u64>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    match capacity_hint {
        Some(capacity) => Ok(context.i64_type().const_int(capacity, false)),
        None => load_map_capacity(context, builder, f64_type, map_pointer),
    }
}

fn map_order_index_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    capacity: IntValue<'ctx>,
    order_index: IntValue<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let entries_width = builder.build_int_mul(
        capacity,
        context.i64_type().const_int(NATIVE_MAP_ENTRY_SLOTS, false),
        "map_order_entries_width",
    )?;
    let base = builder.build_int_add(
        entries_width,
        context.i64_type().const_int(NATIVE_MAP_HEADER_SLOTS, false),
        "map_order_index_base",
    )?;
    dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(base, order_index, "map_order_index_offset")?,
        "map_order_index_slot",
    )
}

fn store_map_order_index<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map_pointer: PointerValue<'ctx>,
    capacity: IntValue<'ctx>,
    order: FloatValue<'ctx>,
    bucket_index: IntValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let order_index =
        builder.build_float_to_unsigned_int(order, context.i64_type(), "map_order_index_i")?;
    let slot = map_order_index_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        capacity,
        order_index,
    )?;
    let one_based_index = builder.build_int_add(
        bucket_index,
        context.i64_type().const_int(1, false),
        "map_order_bucket_one_based",
    )?;
    let value =
        builder.build_unsigned_int_to_float(one_based_index, f64_type, "map_order_bucket_f")?;
    builder.build_store(slot, value)?;
    Ok(())
}

fn map_hash_index<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    key: FloatValue<'ctx>,
    capacity: IntValue<'ctx>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let key = builder.build_float_to_unsigned_int(key, context.i64_type(), "map_hash_key")?;
    let shifted = builder.build_right_shift(
        key,
        context.i64_type().const_int(33, false),
        false,
        "map_hash_shifted",
    )?;
    let folded = builder.build_xor(key, shifted, "map_hash_folded")?;
    let mixed = builder.build_int_mul(
        folded,
        context.i64_type().const_int(2_654_435_761, false),
        "map_hash_mixed",
    )?;
    let mask = builder.build_int_sub(
        capacity,
        context.i64_type().const_int(1, false),
        "map_hash_mask",
    )?;
    Ok(builder.build_and(mixed, mask, "map_hash_index")?)
}

fn map_probe_index<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    start_index: IntValue<'ctx>,
    probe: IntValue<'ctx>,
    capacity: IntValue<'ctx>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let candidate = builder.build_int_add(start_index, probe, "map_probe_candidate")?;
    let mask = builder.build_int_sub(
        capacity,
        context.i64_type().const_int(1, false),
        "map_probe_mask",
    )?;
    Ok(builder.build_and(candidate, mask, "map_probe_index")?)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum MapSnapshotElement {
    Key,
    Value,
}

fn map_entries_snapshot<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    element: MapSnapshotElement,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let next_order = load_slot(context, builder, f64_type, map_pointer, 1)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let next_order_index = builder.build_float_to_unsigned_int(
        next_order,
        context.i64_type(),
        "map_values_order_n",
    )?;
    let values = allocate_array_with_runtime_capacity(
        context,
        module,
        builder,
        f64_type,
        next_order,
        "map_values_alloc",
        None,
    )?;

    let order_slot = builder.build_alloca(context.i64_type(), "map_values_order")?;
    builder.build_store(order_slot, context.i64_type().const_zero())?;
    let order_condition_block = context.append_basic_block(function, "map.values.order.condition");
    let order_body_block = context.append_basic_block(function, "map.values.order.body");
    let after_block = context.append_basic_block(function, "map.values.after");
    builder.build_unconditional_branch(order_condition_block)?;

    builder.position_at_end(order_condition_block);
    let order = builder
        .build_load(context.i64_type(), order_slot, "map_values_order_load")?
        .into_int_value();
    let has_order = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        order,
        next_order_index,
        "map_values_has_order",
    )?;
    builder.build_conditional_branch(has_order, order_body_block, after_block)?;

    builder.position_at_end(order_body_block);
    let order_index_slot =
        map_order_index_slot(context, builder, f64_type, map_pointer, capacity, order)?;
    let stored_entry = builder
        .build_load(f64_type, order_index_slot, "map_values_order_entry")?
        .into_float_value();
    let stored_entry_index = builder.build_float_to_unsigned_int(
        stored_entry,
        context.i64_type(),
        "map_values_order_entry_i",
    )?;
    let has_entry = builder.build_int_compare(
        inkwell::IntPredicate::UGT,
        stored_entry_index,
        context.i64_type().const_zero(),
        "map_values_has_order_entry",
    )?;
    let maybe_push_block = context.append_basic_block(function, "map.values.maybe_push");
    let push_block = context.append_basic_block(function, "map.values.push");
    let order_next_block = context.append_basic_block(function, "map.values.order.next");
    builder.build_conditional_branch(has_entry, maybe_push_block, order_next_block)?;

    builder.position_at_end(maybe_push_block);
    let entry_index = builder.build_int_sub(
        stored_entry_index,
        context.i64_type().const_int(1, false),
        "map_values_entry_index",
    )?;
    let entry_offset = map_entry_offset(context, builder, entry_index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_values_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_values_used")?
        .into_float_value();
    let occupied = map_used_is_present(builder, used, generation, "map_values_occupied")?;
    let order_value_slot = map_order_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    let entry_order = builder
        .build_load(f64_type, order_value_slot, "map_values_entry_order")?
        .into_float_value();
    let entry_order_index = builder.build_float_to_unsigned_int(
        entry_order,
        context.i64_type(),
        "map_values_entry_i",
    )?;
    let same_order = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        entry_order_index,
        order,
        "map_values_same_order",
    )?;
    let active_order = builder.build_and(occupied, same_order, "map_values_active_order")?;
    builder.build_conditional_branch(active_order, push_block, order_next_block)?;

    builder.position_at_end(push_block);
    let value_slot = map_value_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    let value = builder
        .build_load(f64_type, value_slot, "map_values_value")?
        .into_float_value();
    let pushed = match element {
        MapSnapshotElement::Value => value,
        MapSnapshotElement::Key => {
            let key_slot = map_key_slot(context, builder, f64_type, map_pointer, entry_offset)?;
            builder
                .build_load(f64_type, key_slot, "map_values_key")?
                .into_float_value()
        }
    };
    array_push(context, module, builder, f64_type, values, pushed)?;
    builder.build_unconditional_branch(order_next_block)?;

    builder.position_at_end(order_next_block);
    let next_order_value = builder.build_int_add(
        order,
        context.i64_type().const_int(1, false),
        "map_values_order_next",
    )?;
    builder.build_store(order_slot, next_order_value)?;
    builder.build_unconditional_branch(order_condition_block)?;

    builder.position_at_end(after_block);
    Ok(values)
}

fn map_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    has_container_delete: bool,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    if !has_container_delete {
        return map_get_no_delete(context, module, builder, f64_type, map, key, capacity_hint);
    }
    increment_native_allocation_counter(context, module, builder, "map_get_calls", 1)?;
    let function = builder
        .get_insert_block()
        .and_then(|block| block.get_parent())
        .ok_or_else(|| InkwellBackendError::Target("map.get has no parent function".to_string()))?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_get_probe")?;
    let result_slot = builder.build_alloca(f64_type, "map_get_result")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;
    builder.build_store(result_slot, f64_type.const_float(NATIVE_UNDEFINED_VALUE))?;

    let condition_block = context.append_basic_block(function, "map.get.condition");
    let body_block = context.append_basic_block(function, "map.get.body");
    let empty_block = context.append_basic_block(function, "map.get.empty");
    let compare_block = context.append_basic_block(function, "map.get.compare");
    let found_block = context.append_basic_block(function, "map.get.found");
    let present_block = context.append_basic_block(function, "map.get.present");
    let next_block = context.append_basic_block(function, "map.get.next");
    let after_block = context.append_basic_block(function, "map.get.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_get_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_get_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, after_block)?;

    builder.position_at_end(body_block);
    increment_native_allocation_counter(context, module, builder, "map_get_probes", 1)?;
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_get_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_get_used")?
        .into_float_value();
    let empty = if has_container_delete {
        map_used_is_empty(builder, f64_type, used, generation, "map_get_empty")?
    } else {
        map_used_is_empty_no_delete(builder, used, generation, "map_get_empty")?
    };
    builder.build_conditional_branch(empty, empty_block, compare_block)?;

    builder.position_at_end(empty_block);
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_get_key_offset",
        )?,
        "map_get_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_get_key")?
        .into_float_value();
    let matches = builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_get_eq")?;
    builder.build_conditional_branch(matches, found_block, next_block)?;

    builder.position_at_end(found_block);
    if has_container_delete {
        let present = map_used_is_present(builder, used, generation, "map_get_present")?;
        builder.build_conditional_branch(present, present_block, after_block)?;
    } else {
        builder.build_unconditional_branch(present_block)?;
    }

    builder.position_at_end(present_block);
    increment_native_allocation_counter(context, module, builder, "map_get_found", 1)?;
    let value_slot = map_value_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    let value = builder
        .build_load(f64_type, value_slot, "map_get_value")?
        .into_float_value();
    builder.build_store(result_slot, value)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(next_block);
    let next = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_get_next_probe",
    )?;
    builder.build_store(probe_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "map_get_result_value")?
        .into_float_value())
}

fn map_get_no_delete<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    increment_native_allocation_counter(context, module, builder, "map_get_calls", 1)?;
    let function = builder
        .get_insert_block()
        .and_then(|block| block.get_parent())
        .ok_or_else(|| InkwellBackendError::Target("map.get has no parent function".to_string()))?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_get_probe")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;

    let condition_block = context.append_basic_block(function, "map.get.condition");
    let body_block = context.append_basic_block(function, "map.get.body");
    let empty_block = context.append_basic_block(function, "map.get.empty");
    let compare_block = context.append_basic_block(function, "map.get.compare");
    let found_block = context.append_basic_block(function, "map.get.found");
    let next_block = context.append_basic_block(function, "map.get.next");
    let after_block = context.append_basic_block(function, "map.get.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_get_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_get_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, after_block)?;

    builder.position_at_end(body_block);
    increment_native_allocation_counter(context, module, builder, "map_get_probes", 1)?;
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_get_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_get_used")?
        .into_float_value();
    let empty = map_used_is_empty_no_delete(builder, used, generation, "map_get_empty")?;
    builder.build_conditional_branch(empty, empty_block, compare_block)?;

    builder.position_at_end(empty_block);
    let empty_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("map.get empty block has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_get_key_offset",
        )?,
        "map_get_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_get_key")?
        .into_float_value();
    let matches = builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_get_eq")?;
    builder.build_conditional_branch(matches, found_block, next_block)?;

    builder.position_at_end(found_block);
    increment_native_allocation_counter(context, module, builder, "map_get_found", 1)?;
    let value_slot = map_value_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    let value = builder
        .build_load(f64_type, value_slot, "map_get_value")?
        .into_float_value();
    let found_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("map.get found block has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(next_block);
    let next = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_get_next_probe",
    )?;
    builder.build_store(probe_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    let undefined = f64_type.const_float(NATIVE_UNDEFINED_VALUE);
    let result = builder.build_phi(f64_type, "map_get_value_direct")?;
    result.add_incoming(&[
        (&undefined, condition_block),
        (&undefined, empty_value_block),
        (&value, found_value_block),
    ]);
    Ok(result.as_basic_value().into_float_value())
}

fn map_has<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    has_container_delete: bool,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    if !has_container_delete {
        return map_has_no_delete(context, module, builder, f64_type, map, key, capacity_hint);
    }
    increment_native_allocation_counter(context, module, builder, "map_get_calls", 1)?;
    let function = builder
        .get_insert_block()
        .and_then(|block| block.get_parent())
        .ok_or_else(|| InkwellBackendError::Target("map.has has no parent function".to_string()))?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_has_probe")?;
    let result_slot = builder.build_alloca(f64_type, "map_has_result")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;
    builder.build_store(result_slot, f64_type.const_zero())?;

    let condition_block = context.append_basic_block(function, "map.has.condition");
    let body_block = context.append_basic_block(function, "map.has.body");
    let empty_block = context.append_basic_block(function, "map.has.empty");
    let compare_block = context.append_basic_block(function, "map.has.compare");
    let found_block = context.append_basic_block(function, "map.has.found");
    let present_block =
        has_container_delete.then(|| context.append_basic_block(function, "map.has.present"));
    let next_block = context.append_basic_block(function, "map.has.next");
    let after_block = context.append_basic_block(function, "map.has.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_has_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_has_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, after_block)?;

    builder.position_at_end(body_block);
    increment_native_allocation_counter(context, module, builder, "map_get_probes", 1)?;
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_has_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_has_used")?
        .into_float_value();
    let empty = if has_container_delete {
        map_used_is_empty(builder, f64_type, used, generation, "map_has_empty")?
    } else {
        map_used_is_empty_no_delete(builder, used, generation, "map_has_empty")?
    };
    builder.build_conditional_branch(empty, empty_block, compare_block)?;

    builder.position_at_end(empty_block);
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_has_key_offset",
        )?,
        "map_has_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_has_key")?
        .into_float_value();
    let matches = builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_has_eq")?;
    builder.build_conditional_branch(matches, found_block, next_block)?;

    builder.position_at_end(found_block);
    if has_container_delete {
        let present = map_used_is_present(builder, used, generation, "map_has_present")?;
        builder.build_conditional_branch(
            present,
            present_block.expect("present block exists for delete-aware map.has"),
            after_block,
        )?;

        builder
            .position_at_end(present_block.expect("present block exists for delete-aware map.has"));
        increment_native_allocation_counter(context, module, builder, "map_get_found", 1)?;
        builder.build_store(result_slot, f64_type.const_float(1.0))?;
        builder.build_unconditional_branch(after_block)?;
    } else {
        increment_native_allocation_counter(context, module, builder, "map_get_found", 1)?;
        builder.build_store(result_slot, f64_type.const_float(1.0))?;
        builder.build_unconditional_branch(after_block)?;
    }

    builder.position_at_end(next_block);
    let next = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_has_next_probe",
    )?;
    builder.build_store(probe_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "map_has_result_value")?
        .into_float_value())
}

fn map_has_no_delete<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    increment_native_allocation_counter(context, module, builder, "map_get_calls", 1)?;
    let function = builder
        .get_insert_block()
        .and_then(|block| block.get_parent())
        .ok_or_else(|| InkwellBackendError::Target("map.has has no parent function".to_string()))?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_has_probe")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;

    let condition_block = context.append_basic_block(function, "map.has.condition");
    let body_block = context.append_basic_block(function, "map.has.body");
    let empty_block = context.append_basic_block(function, "map.has.empty");
    let compare_block = context.append_basic_block(function, "map.has.compare");
    let found_block = context.append_basic_block(function, "map.has.found");
    let next_block = context.append_basic_block(function, "map.has.next");
    let after_block = context.append_basic_block(function, "map.has.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_has_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_has_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, after_block)?;

    builder.position_at_end(body_block);
    increment_native_allocation_counter(context, module, builder, "map_get_probes", 1)?;
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_has_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_has_used")?
        .into_float_value();
    let empty = map_used_is_empty_no_delete(builder, used, generation, "map_has_empty")?;
    builder.build_conditional_branch(empty, empty_block, compare_block)?;

    builder.position_at_end(empty_block);
    let empty_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("map.has empty block has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_has_key_offset",
        )?,
        "map_has_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_has_key")?
        .into_float_value();
    let matches = builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_has_eq")?;
    builder.build_conditional_branch(matches, found_block, next_block)?;

    builder.position_at_end(found_block);
    increment_native_allocation_counter(context, module, builder, "map_get_found", 1)?;
    let found_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("map.has found block has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(next_block);
    let next = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_has_next_probe",
    )?;
    builder.build_store(probe_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    let zero = f64_type.const_zero();
    let one = f64_type.const_float(1.0);
    let result = builder.build_phi(f64_type, "map_has_bool")?;
    result.add_incoming(&[
        (&zero, condition_block),
        (&zero, empty_value_block),
        (&one, found_value_block),
    ]);
    Ok(result.as_basic_value().into_float_value())
}

fn map_delete<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    map: FloatValue<'ctx>,
    key: FloatValue<'ctx>,
    capacity_hint: Option<u64>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let function = current_function(builder)?;
    let map_pointer = handle_to_pointer(context, builder, f64_type, map)?;
    let capacity = map_capacity_index(context, builder, f64_type, map_pointer, capacity_hint)?;
    let generation = load_map_generation(context, builder, f64_type, map_pointer)?;
    let start_index = map_hash_index(context, builder, f64_type, key, capacity)?;
    let probe_slot = builder.build_alloca(context.i64_type(), "map_delete_probe")?;
    let result_slot = builder.build_alloca(f64_type, "map_delete_result")?;
    builder.build_store(probe_slot, context.i64_type().const_zero())?;
    builder.build_store(result_slot, f64_type.const_zero())?;

    let condition_block = context.append_basic_block(function, "map.delete.condition");
    let body_block = context.append_basic_block(function, "map.delete.body");
    let compare_block = context.append_basic_block(function, "map.delete.compare");
    let found_block = context.append_basic_block(function, "map.delete.found");
    let next_block = context.append_basic_block(function, "map.delete.next");
    let after_block = context.append_basic_block(function, "map.delete.after");
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(condition_block);
    let probe = builder
        .build_load(context.i64_type(), probe_slot, "map_delete_probe_load")?
        .into_int_value();
    let has_probe = builder.build_int_compare(
        inkwell::IntPredicate::ULT,
        probe,
        capacity,
        "map_delete_has_probe",
    )?;
    builder.build_conditional_branch(has_probe, body_block, after_block)?;

    builder.position_at_end(body_block);
    let index = map_probe_index(context, builder, start_index, probe, capacity)?;
    let entry_offset = map_entry_offset(context, builder, index)?;
    let used_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        entry_offset,
        "map_delete_used_slot",
    )?;
    let used = builder
        .build_load(f64_type, used_slot, "map_delete_used")?
        .into_float_value();
    let empty = map_used_is_empty(builder, f64_type, used, generation, "map_delete_empty")?;
    builder.build_conditional_branch(empty, after_block, compare_block)?;

    builder.position_at_end(compare_block);
    let key_slot = dynamic_slot(
        context,
        builder,
        f64_type,
        map_pointer,
        builder.build_int_add(
            entry_offset,
            context.i64_type().const_int(1, false),
            "map_delete_key_offset",
        )?,
        "map_delete_key_slot",
    )?;
    let entry_key = builder
        .build_load(f64_type, key_slot, "map_delete_key")?
        .into_float_value();
    let matches =
        builder.build_float_compare(FloatPredicate::OEQ, entry_key, key, "map_delete_eq")?;
    builder.build_conditional_branch(matches, found_block, next_block)?;

    builder.position_at_end(found_block);
    let value_slot = map_value_slot(context, builder, f64_type, map_pointer, entry_offset)?;
    let was_present = map_used_is_present(builder, used, generation, "map_delete_was_present")?;
    let result = builder
        .build_select(
            was_present,
            f64_type.const_float(1.0),
            f64_type.const_zero(),
            "map_delete_bool",
        )?
        .into_float_value();
    let deleted = map_deleted_marker(builder, f64_type, generation)?;
    builder.build_store(used_slot, deleted)?;
    builder.build_store(value_slot, f64_type.const_float(NATIVE_UNDEFINED_VALUE))?;
    builder.build_store(result_slot, result)?;
    builder.build_unconditional_branch(after_block)?;

    builder.position_at_end(next_block);
    let next = builder.build_int_add(
        probe,
        context.i64_type().const_int(1, false),
        "map_delete_next_probe",
    )?;
    builder.build_store(probe_slot, next)?;
    builder.build_unconditional_branch(condition_block)?;

    builder.position_at_end(after_block);
    Ok(builder
        .build_load(f64_type, result_slot, "map_delete_result_value")?
        .into_float_value())
}

fn map_entry_offset<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    index: IntValue<'ctx>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let scaled = builder.build_int_mul(
        index,
        context.i64_type().const_int(NATIVE_MAP_ENTRY_SLOTS, false),
        "map_entry_scaled",
    )?;
    Ok(builder.build_int_add(
        scaled,
        context.i64_type().const_int(NATIVE_MAP_HEADER_SLOTS, false),
        "map_entry_offset",
    )?)
}

fn allocate_record<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    fields: &[P2IrRecordField],
    value_tables: &InkwellValueTables,
    worker_arena: Option<WorkerArena<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let shape_id = record_shape_id(value_tables, fields)?;
    let slot_count = if shape_id == 0 {
        value_tables.field_ids.len() as u64 + 1
    } else {
        fields.len() as u64 + 1
    };
    record_native_allocation(context, module, builder, "record", slot_count)?;
    let pointer = allocate_arena_slots(
        context,
        module,
        builder,
        f64_type,
        slot_count,
        "record_alloc",
        worker_arena,
    )?;
    for index in 0..slot_count {
        let slot = unsafe {
            builder.build_in_bounds_gep(
                f64_type,
                pointer,
                &[context.i64_type().const_int(index, false)],
                "record_init_slot",
            )?
        };
        builder.build_store(slot, f64_type.const_zero())?;
    }
    store_slot(
        context,
        builder,
        f64_type,
        pointer,
        0,
        f64_type.const_float(shape_id as f64),
    )?;
    pointer_to_handle(context, builder, f64_type, pointer)
}

fn load_record_field<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    record: FloatValue<'ctx>,
    field: &str,
    value_tables: &InkwellValueTables,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let location = record_field_location(context, builder, f64_type, record, field, value_tables)?;
    let loaded = builder
        .build_load(f64_type, location.slot, "record_field")?
        .into_float_value();
    if location.always_found {
        return Ok(loaded);
    }
    Ok(builder
        .build_select(
            location.found,
            loaded,
            f64_type.const_zero(),
            "record_field_or_zero",
        )?
        .into_float_value())
}

fn store_record_field<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    record: FloatValue<'ctx>,
    field: &str,
    value: FloatValue<'ctx>,
    value_tables: &InkwellValueTables,
) -> Result<(), InkwellBackendError> {
    let location = record_field_location(context, builder, f64_type, record, field, value_tables)?;
    if location.always_found {
        builder.build_store(location.slot, value)?;
        return Ok(());
    }
    let previous = builder
        .build_load(f64_type, location.slot, "record_field_previous")?
        .into_float_value();
    let value = builder
        .build_select(location.found, value, previous, "record_field_store_value")?
        .into_float_value();
    builder.build_store(location.slot, value)?;
    Ok(())
}

struct RecordFieldLocation<'ctx> {
    slot: PointerValue<'ctx>,
    found: IntValue<'ctx>,
    always_found: bool,
}

fn record_field_location<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    record: FloatValue<'ctx>,
    field: &str,
    value_tables: &InkwellValueTables,
) -> Result<RecordFieldLocation<'ctx>, InkwellBackendError> {
    let global_index = field_id(value_tables, field)? + 1;
    let pointer = handle_to_pointer(context, builder, f64_type, record)?;
    if value_tables.force_wide_records || value_tables.record_shapes.is_empty() {
        let slot = const_slot(
            context,
            builder,
            f64_type,
            pointer,
            global_index,
            "record_field_slot",
        )?;
        return Ok(RecordFieldLocation {
            slot,
            found: context.bool_type().const_int(1, false),
            always_found: true,
        });
    }
    let shape_id = builder.build_float_to_unsigned_int(
        load_slot(context, builder, f64_type, pointer, 0)?,
        context.i64_type(),
        "record_shape_id",
    )?;
    let is_wide_record = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        shape_id,
        context.i64_type().const_zero(),
        "record_is_wide",
    )?;
    let mut selected_index = builder
        .build_select(
            is_wide_record,
            context.i64_type().const_int(global_index, false),
            context.i64_type().const_zero(),
            "record_field_index",
        )?
        .into_int_value();
    let mut found = is_wide_record;
    for shape in &value_tables.record_shapes {
        if let Some(offset) = shape.field_offsets.get(field) {
            let matches_shape = builder.build_int_compare(
                inkwell::IntPredicate::EQ,
                shape_id,
                context.i64_type().const_int(shape.id, false),
                "record_shape_matches",
            )?;
            selected_index = builder
                .build_select(
                    matches_shape,
                    context.i64_type().const_int(*offset, false),
                    selected_index,
                    "record_shape_field_index",
                )?
                .into_int_value();
            found = builder.build_or(found, matches_shape, "record_field_found")?;
        }
    }
    Ok(unsafe {
        let slot = builder.build_in_bounds_gep(
            f64_type,
            pointer,
            &[selected_index],
            "record_field_slot",
        )?;
        RecordFieldLocation {
            slot,
            found,
            always_found: false,
        }
    })
}

fn load_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    pointer: PointerValue<'ctx>,
    index: u64,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let slot = const_slot(context, builder, f64_type, pointer, index, "load_slot_ptr")?;
    Ok(builder
        .build_load(f64_type, slot, "load_slot")?
        .into_float_value())
}

fn store_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    pointer: PointerValue<'ctx>,
    index: u64,
    value: FloatValue<'ctx>,
) -> Result<(), InkwellBackendError> {
    let slot = const_slot(context, builder, f64_type, pointer, index, "store_slot_ptr")?;
    builder.build_store(slot, value)?;
    Ok(())
}

fn const_slot<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    pointer: PointerValue<'ctx>,
    index: u64,
    name: &str,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    dynamic_slot(
        context,
        builder,
        f64_type,
        pointer,
        context.i64_type().const_int(index, false),
        name,
    )
}

fn dynamic_slot<'ctx>(
    _context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    pointer: PointerValue<'ctx>,
    index: IntValue<'ctx>,
    name: &str,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    Ok(unsafe { builder.build_in_bounds_gep(f64_type, pointer, &[index], name)? })
}

fn pointer_to_handle<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    pointer: PointerValue<'ctx>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let pointer_int = builder.build_ptr_to_int(pointer, context.i64_type(), "ptr_int")?;
    Ok(builder.build_unsigned_int_to_float(pointer_int, f64_type, "ptr_handle")?)
}

fn handle_to_pointer<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    handle: FloatValue<'ctx>,
) -> Result<PointerValue<'ctx>, InkwellBackendError> {
    let pointer_int =
        builder.build_float_to_unsigned_int(handle, context.i64_type(), "handle_int")?;
    Ok(builder.build_int_to_ptr(
        pointer_int,
        f64_type.ptr_type(AddressSpace::default()),
        "handle_ptr",
    )?)
}

fn field_id(value_tables: &InkwellValueTables, field: &str) -> Result<u64, InkwellBackendError> {
    value_tables
        .field_ids
        .get(field)
        .copied()
        .ok_or_else(|| InkwellBackendError::Target(format!("missing record field `{field}`")))
}

fn record_shape_id(
    value_tables: &InkwellValueTables,
    fields: &[P2IrRecordField],
) -> Result<u64, InkwellBackendError> {
    if value_tables.force_wide_records || fields.is_empty() {
        return Ok(0);
    }
    let shape_fields = fields
        .iter()
        .map(|field| field.name.clone())
        .collect::<Vec<_>>();
    value_tables
        .record_shape_ids
        .get(&shape_fields)
        .copied()
        .ok_or_else(|| {
            InkwellBackendError::Target(format!(
                "missing record shape `{}`",
                shape_fields.join(","),
            ))
        })
}

fn tag_id(value_tables: &InkwellValueTables, value: &str) -> Result<u64, InkwellBackendError> {
    value_tables
        .tag_ids
        .get(value)
        .copied()
        .ok_or_else(|| InkwellBackendError::Target(format!("missing tag literal `{value}`")))
}

fn lower_js_to_i32<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    value: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let u64_value = lower_js_to_u32_u64(context, module, builder, f64_type, function, value, name)?;
    Ok(builder.build_int_cast(u64_value, context.i32_type(), name)?)
}

fn lower_js_to_u32_u64<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    value: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    // ECMAScript ToUint32 — JS semantics: truncate toward zero, mod 2^32.
    //
    // Fast path (|x| < 2^63): `fptosi` to i64 truncates toward zero and is
    // well-defined for all finite values in that range.
    // Masking the low 32 bits is the mod-2^32 step; two's complement makes the
    // low word the correct *unsigned* value even for negative truncations, so
    // no sign-correction branch is needed. This covers every value that a JS
    // runtime can ordinarily produce via integer arithmetic (the common case).
    //
    // Slow path (|x| >= 2^63): reduce via `fmod(trunc(x), 2^32)` — the
    // textbook ECMAScript ToUint32 algorithm — then fptosi the reduced value,
    // which is guaranteed to lie in [0, 2^32) before masking. NaN and ±Inf
    // must never reach `fptosi`: LLVM treats float-to-int of NaN/Inf/OOB as
    // poison, and poison can propagate through `select`. Keep unsafe
    // conversions in guarded basic blocks instead of speculative select arms.
    //
    // LLVM eliminates the fmod branch for compile-time constants and for
    // values that the front-end has already proven in-range (the positive-int
    // bitwise family). The fast/slow split preserves the performance of
    // lcg/RNG hot loops (all seeds stay < 2^32) while fixing miscompiles for
    // out-of-range intermediates such as `(large * large) | 0`.
    let i64_type = context.i64_type();
    let pow2_63 = f64_type.const_float(9_223_372_036_854_775_808.0_f64); // 2^63
    let pow2_32 = f64_type.const_float(4_294_967_296.0_f64); // 2^32

    let abs_val = lower_external_math_call(builder, f64_type, module, "fabs", &[value])?;
    let in_range = builder.build_float_compare(
        FloatPredicate::OLT,
        abs_val,
        pow2_63,
        &format!("{name}_in_range"),
    )?;

    let fast_block = context.append_basic_block(function, &format!("{name}.tou32.fast"));
    let slow_block = context.append_basic_block(function, &format!("{name}.tou32.slow"));
    let slow_finite_block =
        context.append_basic_block(function, &format!("{name}.tou32.slow.finite"));
    let slow_zero_block = context.append_basic_block(function, &format!("{name}.tou32.slow.zero"));
    let slow_merge_block =
        context.append_basic_block(function, &format!("{name}.tou32.slow.merge"));
    let merge_block = context.append_basic_block(function, &format!("{name}.tou32.merge"));
    builder.build_conditional_branch(in_range, fast_block, slow_block)?;

    // --- fast path: |value| < 2^63 ---
    builder.position_at_end(fast_block);
    let fast_trunc =
        builder.build_float_to_signed_int(value, i64_type, &format!("{name}_fast_trunc"))?;
    let fast_masked = builder.build_and(
        fast_trunc,
        i64_type.const_int(0xffff_ffff, false),
        &format!("{name}_fast"),
    )?;
    let fast_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target(format!("{name} ToUint32 fast path has no insert block"))
    })?;
    builder.build_unconditional_branch(merge_block)?;

    // --- slow path: finite guard before any unsafe conversion ---
    builder.position_at_end(slow_block);
    let is_finite = builder.build_float_compare(
        FloatPredicate::OLT,
        abs_val,
        f64_type.const_float(f64::INFINITY),
        &format!("{name}_is_finite"),
    )?;
    builder.build_conditional_branch(is_finite, slow_finite_block, slow_zero_block)?;

    // --- finite slow path: fmod(trunc(value), 2^32), sign-adjusted ---
    builder.position_at_end(slow_finite_block);
    let truncated = lower_external_math_call(builder, f64_type, module, "trunc", &[value])?;
    let modded =
        lower_external_math_call(builder, f64_type, module, "fmod", &[truncated, pow2_32])?;
    // fmod result is in (-2^32, 2^32); shift negative values into [0, 2^32).
    let mod_neg = builder.build_float_compare(
        FloatPredicate::OLT,
        modded,
        f64_type.const_zero(),
        &format!("{name}_mod_neg"),
    )?;
    let mod_shifted = builder.build_float_add(modded, pow2_32, &format!("{name}_mod_shifted"))?;
    let mod_positive = builder
        .build_select(mod_neg, mod_shifted, modded, &format!("{name}_mod_pos"))?
        .into_float_value();
    let slow_raw =
        builder.build_float_to_signed_int(mod_positive, i64_type, &format!("{name}_slow_trunc"))?;
    let slow_masked = builder.build_and(
        slow_raw,
        i64_type.const_int(0xffff_ffff, false),
        &format!("{name}_slow_masked"),
    )?;
    let slow_finite_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target(format!(
            "{name} ToUint32 finite slow path has no insert block"
        ))
    })?;
    builder.build_unconditional_branch(slow_merge_block)?;

    // --- NaN/±Inf slow path: spec result is +0 ---
    builder.position_at_end(slow_zero_block);
    let zero_i64 = i64_type.const_int(0, false);
    let slow_zero_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target(format!(
            "{name} ToUint32 zero slow path has no insert block"
        ))
    })?;
    builder.build_unconditional_branch(slow_merge_block)?;

    builder.position_at_end(slow_merge_block);
    let slow_phi = builder.build_phi(i64_type, &format!("{name}_slow"))?;
    slow_phi.add_incoming(&[
        (&slow_masked, slow_finite_value_block),
        (&zero_i64, slow_zero_value_block),
    ]);
    let slow_value = slow_phi.as_basic_value().into_int_value();
    let slow_value_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target(format!("{name} ToUint32 slow merge has no insert block"))
    })?;
    builder.build_unconditional_branch(merge_block)?;

    builder.position_at_end(merge_block);
    let result_phi = builder.build_phi(i64_type, name)?;
    result_phi.add_incoming(&[
        (&fast_masked, fast_value_block),
        (&slow_value, slow_value_block),
    ]);
    Ok(result_phi.as_basic_value().into_int_value())
}

fn lower_i32_bitwise<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    left: FloatValue<'ctx>,
    right: FloatValue<'ctx>,
    op: P2IrBinaryOp,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i32_type = context.i32_type();
    let left32 = lower_js_to_i32(
        context,
        module,
        builder,
        f64_type,
        function,
        left,
        "bit_left32",
    )?;
    let right32 = lower_js_to_i32(
        context,
        module,
        builder,
        f64_type,
        function,
        right,
        "bit_right32",
    )?;
    let shift_count =
        builder.build_and(right32, i32_type.const_int(31, false), "bit_shift_count")?;
    let result32 = match op {
        P2IrBinaryOp::BitAnd => builder.build_and(left32, right32, "bitandtmp")?,
        P2IrBinaryOp::BitOr => builder.build_or(left32, right32, "bitortmp")?,
        P2IrBinaryOp::BitXor => builder.build_xor(left32, right32, "bitxortmp")?,
        P2IrBinaryOp::LeftShift => builder.build_left_shift(left32, shift_count, "shltmp")?,
        P2IrBinaryOp::SignedRightShift => {
            builder.build_right_shift(left32, shift_count, true, "ashrtmp")?
        }
        P2IrBinaryOp::UnsignedRightShift => {
            builder.build_right_shift(left32, shift_count, false, "lshrtmp")?
        }
        _ => unreachable!("lower_i32_bitwise only handles bitwise operators"),
    };
    if op == P2IrBinaryOp::UnsignedRightShift {
        Ok(builder.build_unsigned_int_to_float(result32, f64_type, "bit_float")?)
    } else {
        Ok(builder.build_signed_int_to_float(result32, f64_type, "bit_float")?)
    }
}

/// Lower a bitwise op whose operands are proven non-negative integers.
/// Converts f64 -> i64 (unsigned, safe because values are >= 0), applies the
/// integer bitwise op, and converts back to f64. No fmod, no external call,
/// no JS ToInt32 dance — LLVM can vectorize the result.
fn lower_positive_int_bitwise<'ctx>(
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    left: FloatValue<'ctx>,
    right: FloatValue<'ctx>,
    op: P2IrBinaryOp,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let i64_type = f64_type.get_context().i64_type();
    let i32_type = f64_type.get_context().i32_type();
    let left_int = builder.build_float_to_unsigned_int(left, i64_type, "pib_left")?;
    let right_int = builder.build_float_to_unsigned_int(right, i64_type, "pib_right")?;
    // Truncate to i32 for correct JS-width bit operations.
    let left32 = builder.build_int_cast(left_int, i32_type, "pib_left32")?;
    let right32 = builder.build_int_cast(right_int, i32_type, "pib_right32")?;
    let shift_count =
        builder.build_and(right32, i32_type.const_int(31, false), "pib_shift_count")?;
    let result32 = match op {
        P2IrBinaryOp::PositiveIntBitAnd => builder.build_and(left32, right32, "pib_and")?,
        P2IrBinaryOp::PositiveIntBitOr => builder.build_or(left32, right32, "pib_or")?,
        P2IrBinaryOp::PositiveIntBitXor => builder.build_xor(left32, right32, "pib_xor")?,
        P2IrBinaryOp::PositiveIntLeftShift => {
            builder.build_left_shift(left32, shift_count, "pib_shl")?
        }
        P2IrBinaryOp::PositiveIntSignedRightShift => {
            builder.build_right_shift(left32, shift_count, true, "pib_ashr")?
        }
        P2IrBinaryOp::PositiveIntUnsignedRightShift => {
            builder.build_right_shift(left32, shift_count, false, "pib_lshr")?
        }
        _ => unreachable!("lower_positive_int_bitwise only handles positive-int bitwise operators"),
    };
    if op == P2IrBinaryOp::PositiveIntUnsignedRightShift {
        Ok(builder.build_unsigned_int_to_float(result32, f64_type, "pib_float")?)
    } else {
        Ok(builder.build_signed_int_to_float(result32, f64_type, "pib_float")?)
    }
}

/// True for both the general and proven-positive bitwise op families.
fn is_int_bitwise_op(op: P2IrBinaryOp) -> bool {
    matches!(
        op,
        P2IrBinaryOp::BitAnd
            | P2IrBinaryOp::BitOr
            | P2IrBinaryOp::BitXor
            | P2IrBinaryOp::LeftShift
            | P2IrBinaryOp::SignedRightShift
            | P2IrBinaryOp::UnsignedRightShift
            | P2IrBinaryOp::PositiveIntBitAnd
            | P2IrBinaryOp::PositiveIntBitOr
            | P2IrBinaryOp::PositiveIntBitXor
            | P2IrBinaryOp::PositiveIntLeftShift
            | P2IrBinaryOp::PositiveIntSignedRightShift
            | P2IrBinaryOp::PositiveIntUnsignedRightShift
    )
}

/// Integer-mode bitwise op: both operands are already sign/zero-correct i64
/// integer values, and the result is returned the same way, with no f64 round
/// trip. The JS int32 semantics are identical to `lower_i32_bitwise`: truncate
/// each operand to i32, apply the op, then re-extend (sign for signed ops, zero
/// for `>>>`) so the carried value is the exact JS number.
fn lower_i32_bitwise_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    left: IntValue<'ctx>,
    right: IntValue<'ctx>,
    op: P2IrBinaryOp,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i32_type = context.i32_type();
    let i64_type = context.i64_type();
    let left32 = builder.build_int_truncate(left, i32_type, "ibit_left32")?;
    let right32 = builder.build_int_truncate(right, i32_type, "ibit_right32")?;
    let shift_count = builder.build_and(right32, i32_type.const_int(31, false), "ibit_shift")?;
    let unsigned = matches!(
        op,
        P2IrBinaryOp::UnsignedRightShift | P2IrBinaryOp::PositiveIntUnsignedRightShift
    );
    let result32 = match op {
        P2IrBinaryOp::BitAnd | P2IrBinaryOp::PositiveIntBitAnd => {
            builder.build_and(left32, right32, "ibit_and")?
        }
        P2IrBinaryOp::BitOr | P2IrBinaryOp::PositiveIntBitOr => {
            builder.build_or(left32, right32, "ibit_or")?
        }
        P2IrBinaryOp::BitXor | P2IrBinaryOp::PositiveIntBitXor => {
            builder.build_xor(left32, right32, "ibit_xor")?
        }
        P2IrBinaryOp::LeftShift | P2IrBinaryOp::PositiveIntLeftShift => {
            builder.build_left_shift(left32, shift_count, "ibit_shl")?
        }
        P2IrBinaryOp::SignedRightShift | P2IrBinaryOp::PositiveIntSignedRightShift => {
            builder.build_right_shift(left32, shift_count, true, "ibit_ashr")?
        }
        P2IrBinaryOp::UnsignedRightShift | P2IrBinaryOp::PositiveIntUnsignedRightShift => {
            builder.build_right_shift(left32, shift_count, false, "ibit_lshr")?
        }
        _ => unreachable!("lower_i32_bitwise_i64 only handles bitwise operators"),
    };
    if unsigned {
        Ok(builder.build_int_z_extend(result32, i64_type, "ibit_zext")?)
    } else {
        Ok(builder.build_int_s_extend(result32, i64_type, "ibit_sext")?)
    }
}

fn expr_uses_int_iv(expr: &P2IrExpr, int_ivs: &HashMap<String, PointerValue<'_>>) -> bool {
    match expr {
        P2IrExpr::Local(name) => int_ivs.contains_key(name.as_str()),
        P2IrExpr::Binary { left, right, .. }
        | P2IrExpr::Logical { left, right, .. }
        | P2IrExpr::PairKey { left, right } => {
            expr_uses_int_iv(left, int_ivs) || expr_uses_int_iv(right, int_ivs)
        }
        P2IrExpr::Not { value }
        | P2IrExpr::Field { target: value, .. }
        | P2IrExpr::HyloArrayLength { target: value }
        | P2IrExpr::DynOwnPropertyNames { target: value, .. } => expr_uses_int_iv(value, int_ivs),
        P2IrExpr::Index { target, index }
        | P2IrExpr::StaticArrayIndex { target, index }
        | P2IrExpr::HyloIndex { target, index }
        | P2IrExpr::StructIndex { target, index, .. }
        | P2IrExpr::StructField { target, index, .. } => {
            expr_uses_int_iv(target, int_ivs) || expr_uses_int_iv(index, int_ivs)
        }
        P2IrExpr::Intrinsic { args, .. } | P2IrExpr::Call { args, .. } => {
            args.iter().any(|arg| expr_uses_int_iv(arg, int_ivs))
        }
        P2IrExpr::Method { target, args, .. } => {
            expr_uses_int_iv(target, int_ivs)
                || args.iter().any(|arg| expr_uses_int_iv(arg, int_ivs))
        }
        P2IrExpr::Update { .. } => false,
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            expr_uses_int_iv(condition, int_ivs)
                || expr_uses_int_iv(when_true, int_ivs)
                || expr_uses_int_iv(when_false, int_ivs)
        }
        P2IrExpr::Record { fields, .. } => fields
            .iter()
            .any(|field| expr_uses_int_iv(&field.value, int_ivs)),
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
            elements.iter().any(|element| expr_uses_int_iv(element, int_ivs))
                || capacity_expr
                    .as_deref()
                    .map_or(false, |expr| expr_uses_int_iv(expr, int_ivs))
        }
        P2IrExpr::StructArray { capacity_expr, .. } => capacity_expr
            .as_deref()
            .map_or(false, |expr| expr_uses_int_iv(expr, int_ivs)),
        P2IrExpr::StringTemplate { parts } => parts
            .iter()
            .any(|part| matches!(part, StringTemplatePart::Number(expr) if expr_uses_int_iv(expr, int_ivs))),
        P2IrExpr::HyloArraySameValue { left, right } => {
            expr_uses_int_iv(left, int_ivs) || expr_uses_int_iv(right, int_ivs)
        }
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        | P2IrExpr::FnVal { .. } => false,
        P2IrExpr::ClosureVal { captures, .. } => captures
            .iter()
            .any(|capture| expr_uses_int_iv(capture.expr(), int_ivs)),
    }
}

/// Integer-mode `Math.imul`: i64 operands in, sign-correct i64 out. Mirrors the
/// f64 `MathImul` path (truncate to i32, multiply, sign-extend) without the
/// surrounding `fptosi`/`sitofp`.
fn lower_imul_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    left: IntValue<'ctx>,
    right: IntValue<'ctx>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i32_type = context.i32_type();
    let i64_type = context.i64_type();
    let left32 = builder.build_int_truncate(left, i32_type, "iimul_left32")?;
    let right32 = builder.build_int_truncate(right, i32_type, "iimul_right32")?;
    let result32 = builder.build_int_mul(left32, right32, "iimul")?;
    Ok(builder.build_int_s_extend(result32, i64_type, "iimul_sext")?)
}

/// Lower a frontend-certified static array index expression to i64 when every
/// dynamic leaf already has a carried i64 shadow. This is not used for generic
/// array indexing: `static-array-index` / `static-assign-index*` are emitted only
/// after the frontend has proven the index is a non-negative integer in range.
/// Under that proof, add/sub/mul over carried exact integers is bit-identical to
/// lowering the same affine tree as f64 and converting once with `fptoui`.
fn lower_static_index_expr_i64<'ctx>(
    context: &'ctx Context,
    builder: &Builder<'ctx>,
    expr: &P2IrExpr,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
) -> Result<Option<IntValue<'ctx>>, InkwellBackendError> {
    let i64_type = context.i64_type();
    match expr {
        P2IrExpr::Const(c) if c.fract() == 0.0 && !(*c == 0.0 && c.is_sign_negative()) && c.abs() < 4_503_599_627_370_496.0 => {
            Ok(Some(i64_type.const_int((*c as i64) as u64, false)))
        }
        P2IrExpr::Local(name) => {
            if let Some(&shadow) = int_ivs.get(name.as_str()) {
                Ok(Some(
                    builder
                        .build_load(i64_type, shadow, "static_index_iv")?
                        .into_int_value(),
                ))
            } else {
                Ok(None)
            }
        }
        P2IrExpr::Binary { op, left, right }
            if matches!(
                op,
                P2IrBinaryOp::Add | P2IrBinaryOp::Sub | P2IrBinaryOp::Mul
            ) =>
        {
            let Some(left_i) = lower_static_index_expr_i64(context, builder, left, int_ivs)? else {
                return Ok(None);
            };
            let Some(right_i) = lower_static_index_expr_i64(context, builder, right, int_ivs)?
            else {
                return Ok(None);
            };
            let lowered = match op {
                P2IrBinaryOp::Add => builder.build_int_add(left_i, right_i, "static_index_add")?,
                P2IrBinaryOp::Sub => builder.build_int_sub(left_i, right_i, "static_index_sub")?,
                P2IrBinaryOp::Mul => builder.build_int_mul(left_i, right_i, "static_index_mul")?,
                _ => unreachable!("guard admits only add/sub/mul"),
            };
            Ok(Some(lowered))
        }
        _ => Ok(None),
    }
}

/// Lower an integer-safe expression straight to an i64, keeping the value in
/// integer registers and avoiding the per-operation f64 round trips of the
/// general path. Integer-carried locals / IVs are read from their i64 shadow;
/// bit-ops, `Math.imul`, integer add/sub/mul, integer literals, and calls to
/// integer-pure functions stay integer; any sub-expression outside this set
/// falls back to the general f64 lowering and is converted in once (`fptosi`).
///
/// Soundness: `collect_integer_scalars` proves every value flowing through this
/// path stays within (-2^53, 2^53), where i64 arithmetic is bit-identical to the
/// f64 path, and the i64 bit-op cores preserve JS int32 truncation exactly. The
/// `as i64` reinterpretation of a constant matches what `fptosi` of the f64
/// constant would produce for any integer in range.
#[allow(clippy::too_many_arguments)]
fn lower_int_expr<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    expr: &P2IrExpr,
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let convert_in = |builder: &Builder<'ctx>,
                      f: FloatValue<'ctx>|
     -> Result<IntValue<'ctx>, InkwellBackendError> {
        Ok(builder.build_float_to_signed_int(f, i64_type, "int_in")?)
    };
    match expr {
        P2IrExpr::Const(c) if c.fract() == 0.0 && !(*c == 0.0 && c.is_sign_negative()) && c.abs() < 9.007_199_254_740_992e15 => {
            Ok(i64_type.const_int((*c as i64) as u64, false))
        }
        P2IrExpr::Local(name) => {
            if let Some(&shadow) = int_ivs.get(name.as_str()) {
                Ok(builder
                    .build_load(i64_type, shadow, name.as_str())?
                    .into_int_value())
            } else {
                let f = lower_expr(
                    context,
                    module,
                    builder,
                    f64_type,
                    function,
                    expr,
                    locals,
                    functions,
                    value_tables,
                    int_ivs,
                    worker_arena,
                    exception_target,
                )?;
                convert_in(builder, f)
            }
        }
        P2IrExpr::Binary { op, left, right } if is_int_bitwise_op(*op) => {
            let l = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                left,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let r = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                right,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            lower_i32_bitwise_i64(context, builder, l, r, *op)
        }
        P2IrExpr::Binary { op, left, right }
            if matches!(
                op,
                P2IrBinaryOp::Add | P2IrBinaryOp::Sub | P2IrBinaryOp::Mul
            ) =>
        {
            let l = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                left,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let r = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                right,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            match op {
                P2IrBinaryOp::Add => Ok(builder.build_int_add(l, r, "iadd")?),
                P2IrBinaryOp::Sub => Ok(builder.build_int_sub(l, r, "isub")?),
                P2IrBinaryOp::Mul => Ok(builder.build_int_mul(l, r, "imul64")?),
                _ => unreachable!(),
            }
        }
        P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathImul,
            args,
        } if args.len() == 2 => {
            let l = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                &args[0],
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            let r = lower_int_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                &args[1],
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            lower_imul_i64(context, builder, l, r)
        }
        P2IrExpr::Call { callee, args } if value_tables.integer_functions.contains(callee) => {
            let callee_function = *functions.get(callee).ok_or_else(|| {
                InkwellBackendError::Target(format!("missing function `{callee}`"))
            })?;
            let lowered_args = args
                .iter()
                .map(|arg| {
                    lower_int_expr(
                        context,
                        module,
                        builder,
                        f64_type,
                        function,
                        arg,
                        locals,
                        functions,
                        value_tables,
                        int_ivs,
                        worker_arena,
                        exception_target,
                    )
                    .map(BasicMetadataValueEnum::from)
                })
                .collect::<Result<Vec<_>, _>>()?;
            let call = builder.build_call(callee_function, &lowered_args, "icalltmp")?;
            Ok(call
                .try_as_basic_value()
                .basic()
                .ok_or_else(|| {
                    InkwellBackendError::Target(format!("integer-pure `{callee}` returned void"))
                })?
                .into_int_value())
        }
        _ => {
            let f = lower_expr(
                context,
                module,
                builder,
                f64_type,
                function,
                expr,
                locals,
                functions,
                value_tables,
                int_ivs,
                worker_arena,
                exception_target,
            )?;
            convert_in(builder, f)
        }
    }
}

fn lower_condition<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    expr: &P2IrExpr,
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let value = lower_expr(
        context,
        module,
        builder,
        f64_type,
        function,
        expr,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    if !condition_needs_full_to_boolean(expr) {
        return Ok(builder.build_float_compare(
            FloatPredicate::ONE,
            value,
            f64_type.const_zero(),
            "cond",
        )?);
    }
    build_value_lane_to_boolean(context, module, builder, f64_type, function, value, "cond")
}

/// True when a condition expression can hand the truth test something other
/// than a real number. The f64 value lane is a union: real numbers and
/// NaN-boxed values. Arithmetic, comparisons, `!` and the dyn intrinsics all
/// answer a genuine number, so those keep the plain `!= 0` test and every loop
/// condition stays two instructions. A value merely *read back* -- out of a
/// local, a parameter, a field, an element, a call, a merge -- can be either.
///
/// This is a backstop, not the primary route. When the frontend can prove the
/// value carries the HyloValue lane it emits `dyn-to-boolean` itself and the
/// condition here is already a number. What reaches this path is what the
/// frontend had no fact about -- most sharply a `v: any` parameter, whose kind
/// defaults to "number" inside the callee while the caller passes a box.
fn condition_needs_full_to_boolean(expr: &P2IrExpr) -> bool {
    matches!(
        expr,
        P2IrExpr::Undefined
            | P2IrExpr::Local(_)
            | P2IrExpr::Field { .. }
            | P2IrExpr::Index { .. }
            | P2IrExpr::HyloIndex { .. }
            | P2IrExpr::Call { .. }
            | P2IrExpr::Method { .. }
            | P2IrExpr::Conditional { .. }
            | P2IrExpr::Logical { .. }
            | P2IrExpr::FnVal { .. }
            | P2IrExpr::ClosureVal { .. }
    )
}

/// ECMAScript ToBoolean over the whole f64 value lane.
///
/// `!= 0` is ToBoolean for real numbers only. It answers *false* for every
/// NaN-boxed value, because an ordered compare against a NaN is false, so a
/// boxed string, object, array, function or `true` all read as falsy. A boxed
/// value is handed to the runtime ToBoolean, which classifies the tag space
/// exactly; the number path keeps the ordered compare, unchanged.
///
/// There is no sentinel term here. `undefined` is the TAG_UNDEFINED box, so it
/// is *inside* the box space: `is_boxed` catches it and `hylo_to_boolean`
/// answers 0. An ordered compare against it would be false for every operand,
/// which is why the finite-sentinel version of this function cannot be ported
/// verbatim.
///
/// The sign bit is what marks box space, so a *negative* quiet NaN aliases
/// TAG_OBJECT. `-(0/0)` is exactly `0xFFF8_0000_0000_0000`: tag 0, payload 0.
/// A real object handle is never null, so a zero payload under TAG_OBJECT is
/// the arithmetic NaN and not a box, and it takes the number path.
fn build_value_lane_to_boolean<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    value: FloatValue<'ctx>,
    name: &str,
) -> Result<IntValue<'ctx>, InkwellBackendError> {
    let i64_type = context.i64_type();
    let plain =
        builder.build_float_compare(FloatPredicate::ONE, value, f64_type.const_zero(), name)?;
    let bits = builder
        .build_bit_cast(value, i64_type, "tobool_bits")?
        .into_int_value();
    let box_mask = i64_type.const_int(HYLO_NAN_MASK, false);
    let masked = builder.build_and(bits, box_mask, "tobool_box_masked")?;
    let masked_is_box = builder.build_int_compare(
        inkwell::IntPredicate::EQ,
        masked,
        box_mask,
        "tobool_masked_is_box",
    )?;
    let is_boxed = masked_is_box;
    let plain_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("condition value has no insert block".to_string())
    })?;
    let boxed_block = context.append_basic_block(function, "tobool.boxed");
    let merge_block = context.append_basic_block(function, "tobool.merge");
    builder.build_conditional_branch(is_boxed, boxed_block, merge_block)?;

    builder.position_at_end(boxed_block);
    let to_boolean = module.get_function("hylo_to_boolean").unwrap_or_else(|| {
        module.add_function(
            "hylo_to_boolean",
            f64_type.fn_type(&[f64_type.into()], false),
            None,
        )
    });
    let boxed = builder
        .build_call(to_boolean, &[value.into()], "tobool_boxed_call")?
        .try_as_basic_value()
        .basic()
        .ok_or_else(|| InkwellBackendError::Target("hylo_to_boolean returned void".to_string()))?
        .into_float_value();
    let boxed_cond = builder.build_float_compare(
        FloatPredicate::ONE,
        boxed,
        f64_type.const_zero(),
        "tobool_boxed",
    )?;
    builder.build_unconditional_branch(merge_block)?;

    builder.position_at_end(merge_block);
    let phi = builder.build_phi(context.bool_type(), "tobool")?;
    phi.add_incoming(&[(&plain, plain_block), (&boxed_cond, boxed_block)]);
    Ok(phi.as_basic_value().into_int_value())
}

fn lower_logical_expr<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    op: P2IrLogicalOp,
    left: &P2IrExpr,
    right: &P2IrExpr,
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let right_block = context.append_basic_block(function, "logic.right");
    let merge_block = context.append_basic_block(function, "logic.merge");
    let left_value = lower_expr(
        context,
        module,
        builder,
        f64_type,
        function,
        left,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    let left_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("logical left expression has no insert block".to_string())
    })?;
    let condition = builder.build_float_compare(
        FloatPredicate::ONE,
        left_value,
        f64_type.const_zero(),
        "logic",
    )?;
    match op {
        P2IrLogicalOp::And => {
            builder.build_conditional_branch(condition, right_block, merge_block)?;
        }
        P2IrLogicalOp::Or => {
            builder.build_conditional_branch(condition, merge_block, right_block)?;
        }
    }

    builder.position_at_end(right_block);
    let right_value = lower_expr(
        context,
        module,
        builder,
        f64_type,
        function,
        right,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    let right_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("logical right expression has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(merge_block)?;

    builder.position_at_end(merge_block);
    let phi = builder.build_phi(f64_type, "logictmp")?;
    phi.add_incoming(&[(&left_value, left_block), (&right_value, right_block)]);
    Ok(phi.as_basic_value().into_float_value())
}

fn lower_conditional_expr<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
    builder: &Builder<'ctx>,
    f64_type: FloatType<'ctx>,
    function: FunctionValue<'ctx>,
    condition: &P2IrExpr,
    when_true: &P2IrExpr,
    when_false: &P2IrExpr,
    locals: &HashMap<String, PointerValue<'ctx>>,
    functions: &HashMap<String, FunctionValue<'ctx>>,
    value_tables: &InkwellValueTables,
    int_ivs: &HashMap<String, PointerValue<'ctx>>,
    worker_arena: Option<WorkerArena<'ctx>>,
    exception_target: Option<ExceptionTarget<'ctx>>,
) -> Result<FloatValue<'ctx>, InkwellBackendError> {
    let then_block = context.append_basic_block(function, "cond.then");
    let else_block = context.append_basic_block(function, "cond.else");
    let merge_block = context.append_basic_block(function, "cond.merge");
    let condition = lower_condition(
        context,
        module,
        builder,
        f64_type,
        function,
        condition,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    builder.build_conditional_branch(condition, then_block, else_block)?;

    builder.position_at_end(then_block);
    let true_value = lower_expr(
        context,
        module,
        builder,
        f64_type,
        function,
        when_true,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    let true_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("conditional true branch has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(merge_block)?;

    builder.position_at_end(else_block);
    let false_value = lower_expr(
        context,
        module,
        builder,
        f64_type,
        function,
        when_false,
        locals,
        functions,
        value_tables,
        int_ivs,
        worker_arena,
        exception_target,
    )?;
    let false_block = builder.get_insert_block().ok_or_else(|| {
        InkwellBackendError::Target("conditional false branch has no insert block".to_string())
    })?;
    builder.build_unconditional_branch(merge_block)?;

    builder.position_at_end(merge_block);
    let phi = builder.build_phi(f64_type, "condtmp")?;
    phi.add_incoming(&[(&true_value, true_block), (&false_value, false_block)]);
    Ok(phi.as_basic_value().into_float_value())
}

fn current_block_is_terminated(builder: &Builder<'_>) -> bool {
    builder
        .get_insert_block()
        .and_then(|block| block.get_terminator())
        .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{lower_native_exec_to_ir, parse_native_exec_json};

    #[test]
    fn compile_and_run_inkwell_ir_cleans_test_output_dir() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "test_temp_cleanup".to_string(),
            expected: 7,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Const(7.0),
                }],
            },
        };
        let out_dir =
            std::env::temp_dir().join(format!("hylo-inkwell-test-cleanup-{}", std::process::id()));

        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 7);
        assert!(!out_dir.exists(), "test output dir leaked: {out_dir:?}");
    }

    #[test]
    fn emits_native_hylo_arrays_and_ordinary_own_property_names() {
        let boxed_name = || P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynBoxTag,
            args: vec![P2IrExpr::Tag("name".to_string())],
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "hylo_array_own_names".to_string(),
            expected: 1,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynObjCreate,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Let {
                        name: "actual".to_string(),
                        value: P2IrExpr::DynOwnPropertyNames {
                            target: Box::new(P2IrExpr::Local("object".to_string())),
                            mode: DynOwnPropertyNamesMode::OwnPropertyNames,
                        },
                    },
                    P2IrStmt::Let {
                        name: "expected".to_string(),
                        value: P2IrExpr::HyloArray {
                            elements: vec![boxed_name()],
                            capacity: None,
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::HyloArraySameValue {
                            left: Box::new(P2IrExpr::Local("actual".to_string())),
                            right: Box::new(P2IrExpr::Local("expected".to_string())),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("@hylo_dyn_own_property_names_count"),
            "{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("@hylo_dyn_own_property_names_get"),
            "{llvm_ir}"
        );
        assert!(llvm_ir.contains("own_names_array_alloc"), "{llvm_ir}");
        assert!(llvm_ir.contains("same_array.condition"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_same_value"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_reset_all"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_closure_reset_all"), "{llvm_ir}");
    }

    #[test]
    fn emits_exact_ordinary_has_own_intrinsic() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "ordinary_has_own".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynObjCreate,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynHasOwn,
                            args: vec![
                                P2IrExpr::Local("object".to_string()),
                                P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynBoxTag,
                                    args: vec![P2IrExpr::Tag("present".to_string())],
                                },
                            ],
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(llvm_ir.contains("@hylo_dyn_has_own"), "{llvm_ir}");
        assert!(llvm_ir.contains("dyn_has_own_result"), "{llvm_ir}");
    }

    #[test]
    fn add_later_record_field_forces_wide_layout() {
        let node_fields = || {
            vec![P2IrRecordField {
                name: "id".to_string(),
                value: P2IrExpr::Const(1.0),
            }]
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "record_add_later_field".to_string(),
            expected: 42,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "node".to_string(),
                        value: P2IrExpr::Record {
                            fields: node_fields(),
                            simd: None,
                        },
                    },
                    P2IrStmt::AssignField {
                        target: P2IrExpr::Local("node".to_string()),
                        field: "next".to_string(),
                        value: P2IrExpr::Const(42.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Field {
                            target: Box::new(P2IrExpr::Local("node".to_string())),
                            field: "next".to_string(),
                        },
                    },
                ],
            },
        };

        let tables = collect_value_tables(&ir);
        assert!(tables.force_wide_records);
        assert_eq!(
            record_shape_id(&tables, &node_fields()).expect("shape id"),
            0
        );
        assert!(
            inkwell_layout_summary(&ir).contains("record-access=direct-wide"),
            "wide record layout should report direct-wide access"
        );
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("record_shape_id"),
            "forced-wide record access should not load or test shape ids:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("record_field_or_zero"),
            "forced-wide record reads should load the wide slot directly:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("record_field_store_value"),
            "forced-wide record writes should store the wide slot directly:\n{llvm_ir}"
        );
    }

    #[test]
    fn in_shape_record_field_assignment_keeps_compact_layout() {
        let node_fields = || {
            vec![P2IrRecordField {
                name: "value".to_string(),
                value: P2IrExpr::Const(1.0),
            }]
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "record_in_shape_assignment".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "node".to_string(),
                        value: P2IrExpr::Record {
                            fields: node_fields(),
                            simd: None,
                        },
                    },
                    P2IrStmt::AssignField {
                        target: P2IrExpr::Local("node".to_string()),
                        field: "value".to_string(),
                        value: P2IrExpr::Const(2.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Field {
                            target: Box::new(P2IrExpr::Local("node".to_string())),
                            field: "value".to_string(),
                        },
                    },
                ],
            },
        };

        let tables = collect_value_tables(&ir);
        assert!(!tables.force_wide_records);
        assert_ne!(
            record_shape_id(&tables, &node_fields()).expect("shape id"),
            0
        );
        assert!(
            inkwell_layout_summary(&ir).contains("record-access=shape-dispatch"),
            "compact shaped records should report shape-dispatch access"
        );
    }

    fn llvm_function_body<'a>(llvm_ir: &'a str, name: &str) -> &'a str {
        let signature = format!("@{name}(");
        let start = llvm_ir
            .match_indices(&signature)
            .find_map(|(index, _)| {
                let line_start = llvm_ir[..index].rfind('\n').map_or(0, |offset| offset + 1);
                llvm_ir[line_start..index]
                    .contains("define ")
                    .then_some(line_start)
            })
            .unwrap_or_else(|| panic!("missing LLVM function `{name}`:\n{llvm_ir}"));
        let after_signature = &llvm_ir[start..];
        let end = after_signature
            .find("\n}\n")
            .unwrap_or_else(|| panic!("unterminated LLVM function `{name}`:\n{llvm_ir}"));
        &after_signature[..end + 3]
    }

    fn assert_stratum_one_body_is_dynamic_free(llvm_ir: &str, name: &str) {
        let body = llvm_function_body(llvm_ir, name);
        for forbidden in [
            "@hylo_dyn_",
            "@hylo_to_boolean",
            "@hylo_strict_eq",
            "@hylo_strict_ne",
            "@hylo_is_undefined",
            "box_",
            "unbox_",
            "tagged_",
        ] {
            assert!(
                !body.contains(forbidden),
                "stratum-1 function `{name}` contains `{forbidden}`:\n{body}"
            );
        }
    }


    #[test]
    fn emits_llvm_ir_for_loop_fixture() {
        let fixture = parse_native_exec_json(include_str!("../testdata/native-exec/loop.v0.json"))
            .expect("fixture parses");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers");

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert_stratum_one_body_is_dynamic_free(&llvm_ir, "hylo_entry");
        assert!(llvm_ir.contains("@hylo_native_main()"));
        assert!(llvm_ir.contains("ret double 1.000000e+01"));
        assert!(llvm_ir.contains("ret i32 0"));
        assert!(
            !llvm_ir.contains("hylo_dyn_"),
            "static loop must not declare or call dynamic runtime helpers:\n{llvm_ir}"
        );
    }

    #[test]
    fn emits_llvm_ir_for_scoped_block_fixture() {
        let fixture = parse_native_exec_json(include_str!("../testdata/native-exec/block.v0.json"))
            .expect("fixture parses");
        let ir = lower_native_exec_to_ir(&fixture).expect("fixture lowers");

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("@hylo_native_main()"));
        assert!(llvm_ir.contains("ret double 4.300000e+01"));
    }

    #[test]
    fn emits_llvm_ir_for_map_set_and_set_add_receiver_chaining() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let out_dir = std::env::temp_dir().join(format!(
            "hylo-map-set-set-add-return-receiver-{}",
            std::process::id()
        ));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 43);
    }

    #[test]
    fn emits_llvm_ir_for_capacity_specialized_map_and_set() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "capacity_specialized_map_set".to_string(),
            expected: 43,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "map".to_string(),
                        value: P2IrExpr::MapWithCapacity { capacity: 4 },
                    },
                    P2IrStmt::Let {
                        name: "set".to_string(),
                        value: P2IrExpr::SetWithCapacity { capacity: 4 },
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(40.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(5.0), P2IrExpr::Const(2.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Method {
                                    target: Box::new(P2IrExpr::Local("map".to_string())),
                                    method: P2IrMethod::MapGet,
                                    args: vec![P2IrExpr::Const(1.0)],
                                }),
                                right: Box::new(P2IrExpr::Method {
                                    target: Box::new(P2IrExpr::Local("map".to_string())),
                                    method: P2IrMethod::MapGet,
                                    args: vec![P2IrExpr::Const(5.0)],
                                }),
                            }),
                            right: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Local("set".to_string())),
                                method: P2IrMethod::MapGet,
                                args: vec![P2IrExpr::Const(9.0)],
                            }),
                        },
                    },
                ],
            },
        };

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("map_capacity_i"),
            "capacity-specialized map/set operations should use constants instead of header loads:\n{llvm_ir}"
        );
        assert!(llvm_ir.contains("map_order_index_slot"), "{llvm_ir}");
        assert!(llvm_ir.contains("4.000000e+00"), "{llvm_ir}");

        let out_dir = std::env::temp_dir().join(format!(
            "hylo-capacity-specialized-map-set-{}",
            std::process::id()
        ));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 43);
        assert!(result.stdout.contains("map-count=2"), "{}", result.stdout);
        assert!(result.stdout.contains("map-slots=48"), "{}", result.stdout);
        assert!(
            result.stdout.contains("map-capacity=4"),
            "{}",
            result.stdout
        );
        assert!(
            result.stdout.contains("map-overflows=0"),
            "{}",
            result.stdout
        );
    }

    #[test]
    fn propagates_default_map_capacity_to_helper_parameters() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "helper_map_capacity".to_string(),
            expected: 1,
            functions: vec![P2IrFunction {
            span: None,
                name: "touch".to_string(),
                params: vec!["set".to_string()],
                body: vec![
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(7.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("set".to_string())),
                            method: P2IrMethod::MapHas,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                ],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "set".to_string(),
                        value: P2IrExpr::Set,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Call {
                            callee: "touch".to_string(),
                            args: vec![P2IrExpr::Local("set".to_string())],
                        },
                    },
                ],
            },
        };

        let tables = collect_value_tables(&ir);
        assert_eq!(
            tables
                .map_capacities
                .get("touch")
                .and_then(|caps| caps.get("set"))
                .copied(),
            Some(NATIVE_MAP_DEFAULT_CAPACITY)
        );

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("map_capacity_i"),
            "helper map/set operations should use propagated default capacity instead of header loads:\n{llvm_ir}"
        );

        let out_dir =
            std::env::temp_dir().join(format!("hylo-helper-map-capacity-{}", std::process::id()));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 1);
    }

    #[test]
    fn emits_llvm_ir_for_container_delete_boolean_return() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let out_dir = std::env::temp_dir().join(format!(
            "hylo-container-delete-returns-boolean-{}",
            std::process::id()
        ));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 2);
    }

    #[test]
    fn emits_llvm_ir_for_map_has_present_undefined_value() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let out_dir = std::env::temp_dir().join(format!(
            "hylo-map-has-present-undefined-{}",
            std::process::id()
        ));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 2);
    }

    #[test]
    fn no_delete_map_has_omits_deleted_state_check() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "map_has_without_delete".to_string(),
            expected: 1,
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
                    P2IrStmt::Return {
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::MapHas,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                ],
            },
        };

        let tables = collect_value_tables(&ir);
        assert!(
            !tables.has_container_delete,
            "fixture should prove no native container deletes"
        );
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(llvm_ir.contains("map.has.found"), "{llvm_ir}");
        assert!(
            !llvm_ir.contains("map_has_present"),
            "no-delete map.has should not test tombstone state:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_has_empty_deleted"),
            "no-delete map.has should not compare against a deleted marker:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("%map_has_result = alloca"),
            "no-delete map.has should not allocate a result slot:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_has_result_value"),
            "no-delete map.has should not reload a result slot after lookup:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("map_has_bool"),
            "no-delete map.has should merge the boolean result directly:\n{llvm_ir}"
        );
    }

    #[test]
    fn no_delete_map_set_omits_reinsert_state_update() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "map_set_without_delete".to_string(),
            expected: 14,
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
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(11.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(13.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Local("map".to_string())),
                                method: P2IrMethod::MapGet,
                                args: vec![P2IrExpr::Const(7.0)],
                            }),
                            right: Box::new(P2IrExpr::Method {
                                target: Box::new(P2IrExpr::Local("set".to_string())),
                                method: P2IrMethod::MapHas,
                                args: vec![P2IrExpr::Const(9.0)],
                            }),
                        },
                    },
                ],
            },
        };

        let tables = collect_value_tables(&ir);
        assert!(
            !tables.has_container_delete,
            "fixture should prove no native container deletes"
        );
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            !llvm_ir.contains("map_set_was_deleted"),
            "no-delete map.set should not test tombstone state:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_slot_empty_deleted"),
            "no-delete map.set should not compare against a deleted marker:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_get_present"),
            "no-delete map.get should not re-check present state after a key match:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_get_empty_deleted"),
            "no-delete map.get should not compare against a deleted marker:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("%map_get_result = alloca"),
            "no-delete map.get should not allocate a result slot:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_get_result_value"),
            "no-delete map.get should not reload a result slot after lookup:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("map_get_value_direct"),
            "no-delete map.get should merge undefined/match values directly:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_set_selected_order"),
            "no-delete map.set should not rewrite order state on existing keys:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("map_update_value_slot"),
            "map.set must still update values for existing keys:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("map_reinsert_order_next"),
            "no-delete map.set should not compute reinsert order state:\n{llvm_ir}"
        );

        let out_dir = std::env::temp_dir().join(format!(
            "hylo-map-set-without-delete-{}",
            std::process::id()
        ));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 14);
    }

    #[test]
    fn set_add_existing_key_omits_duplicate_value_store() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "set_add_existing_key".to_string(),
            expected: 1,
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
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("set".to_string()),
                        method: P2IrMethod::SetAdd,
                        args: vec![P2IrExpr::Const(9.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("set".to_string())),
                            method: P2IrMethod::MapHas,
                            args: vec![P2IrExpr::Const(9.0)],
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            !llvm_ir.contains("map_update_value_slot"),
            "duplicate Set.add should not rewrite the fixed set value payload:\n{llvm_ir}"
        );

        let out_dir =
            std::env::temp_dir().join(format!("hylo-set-add-existing-key-{}", std::process::id()));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 1);
    }

    #[test]
    fn map_set_with_delete_keeps_reinsert_state_update() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "map_set_with_delete".to_string(),
            expected: 3,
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
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(1.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::ContainerDelete,
                        args: vec![P2IrExpr::Const(7.0)],
                    },
                    P2IrStmt::Method {
                        target: P2IrExpr::Local("map".to_string()),
                        method: P2IrMethod::MapSet,
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(3.0)],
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

        let tables = collect_value_tables(&ir);
        assert!(
            tables.has_container_delete,
            "fixture should prove native container deletes"
        );
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(llvm_ir.contains("map_set_was_deleted"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_set_selected_order"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_reinsert_order_next"), "{llvm_ir}");

        let out_dir =
            std::env::temp_dir().join(format!("hylo-map-set-with-delete-{}", std::process::id()));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 3);
    }

    #[test]
    fn diagnostics_off_omits_hot_map_lookup_counters() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "map_has_without_diagnostics".to_string(),
            expected: 1,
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
                        args: vec![P2IrExpr::Const(7.0), P2IrExpr::Const(11.0)],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Method {
                            target: Box::new(P2IrExpr::Local("map".to_string())),
                            method: P2IrMethod::MapHas,
                            args: vec![P2IrExpr::Const(7.0)],
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(
            &ir,
            &NativeCodegenOptions {
                diagnostics: false,
                ..NativeCodegenOptions::default()
            },
            false,
        )
        .expect("LLVM IR emits");

        assert!(llvm_ir.contains("map.has.found"), "{llvm_ir}");
        assert!(
            !llvm_ir.contains("hylo_native_allocation_map_get_calls"),
            "diagnostics-off lookup should not emit hot call counters:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("hylo_native_allocation_map_get_probes"),
            "diagnostics-off lookup should not emit hot probe counters:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("native-map-lookup"),
            "diagnostics-off main should not print map lookup diagnostics:\n{llvm_ir}"
        );
    }

    #[test]
    fn emits_llvm_ir_for_map_values_in_insertion_order_after_reinsert() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");
        assert!(llvm_ir.contains("map_values_alloc"), "{llvm_ir}");
        assert!(llvm_ir.contains("array_slot_count"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_values_order_n"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_order_index_slot"), "{llvm_ir}");
        assert!(!llvm_ir.contains("map.values.scan"), "{llvm_ir}");

        let out_dir =
            std::env::temp_dir().join(format!("hylo-map-values-order-{}", std::process::id()));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 23);
    }

    #[test]
    fn emits_llvm_ir_for_set_values_in_insertion_order_after_reinsert() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");
        assert!(llvm_ir.contains("map_values_alloc"), "{llvm_ir}");
        assert!(llvm_ir.contains("array_slot_count"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_values_order_n"), "{llvm_ir}");
        assert!(llvm_ir.contains("map_order_index_slot"), "{llvm_ir}");
        assert!(!llvm_ir.contains("map.values.scan"), "{llvm_ir}");

        let out_dir =
            std::env::temp_dir().join(format!("hylo-set-values-order-{}", std::process::id()));
        let result = compile_and_run_inkwell_ir(&ir, &out_dir).expect("LLVM IR compiles and runs");

        assert_eq!(result.result, 21);
    }

    #[test]
    fn emits_llvm_ir_for_positive_constant_modulo() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "modulo".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "value".to_string(),
                        value: P2IrExpr::Const(17.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Mod,
                            left: Box::new(P2IrExpr::Local("value".to_string())),
                            right: Box::new(P2IrExpr::Const(5.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("ret double 2.000000e+00"));
    }

    #[test]
    fn emits_llvm_ir_for_positive_integer_modulo() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "integer_modulo".to_string(),
            expected: 2,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::PositiveIntMod,
                        left: Box::new(P2IrExpr::Const(17.0)),
                        right: Box::new(P2IrExpr::Const(5.0)),
                    },
                }],
            },
        };

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("ret double 2.000000e+00"));
    }

    #[test]
    fn emits_llvm_ir_for_do_while_continue() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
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

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("ret double 1.300000e+01"));
    }

    #[test]
    fn emits_llvm_ir_for_try_catch_throw() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "try_catch_throw".to_string(),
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
                            value: P2IrExpr::Const(-10.0),
                        },
                    ],
                    catch_name: "e".to_string(),
                    catch_body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Local("e".to_string()),
                    }],
                }],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("try.catch"), "{llvm_ir}");
        assert!(llvm_ir.contains("hylo.throw.payload"), "{llvm_ir}");
        assert!(!llvm_ir.contains("exception-control IR requires native D8 lowering"));
    }

    #[test]
    fn emits_llvm_ir_for_try_catch_throwing_helper_call() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "try_catch_throwing_helper_call".to_string(),
            expected: 42,
            functions: vec![P2IrFunction {
            span: None,
                name: "boom".to_string(),
                params: vec!["value".to_string()],
                body: vec![P2IrStmt::Throw {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Local("value".to_string())),
                        right: Box::new(P2IrExpr::Const(10.0)),
                    },
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::TryCatch {
                    try_body: vec![
                        P2IrStmt::Call {
                            callee: "boom".to_string(),
                            args: vec![P2IrExpr::Const(32.0)],
                        },
                        P2IrStmt::Return {
                            value: P2IrExpr::Const(-1.0),
                        },
                    ],
                    catch_name: "e".to_string(),
                    catch_body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Local("e".to_string()),
                    }],
                }],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(llvm_ir.contains("define double @boom(double"), "{llvm_ir}");
        assert!(llvm_ir.contains("ptr"), "{llvm_ir}");
        assert!(llvm_ir.contains("hylo.call.throw.status"), "{llvm_ir}");
        assert!(llvm_ir.contains("hylo.call.throw.payload"), "{llvm_ir}");
        assert!(llvm_ir.contains("call.throw"), "{llvm_ir}");
        assert!(llvm_ir.contains("call.cont"), "{llvm_ir}");
        assert!(llvm_ir.contains("store i1 true"), "{llvm_ir}");
    }

    #[test]
    fn emits_llvm_ir_for_helper_call() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "helper_call".to_string(),
            expected: 19,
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

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"));
        assert!(llvm_ir.contains("@bump"));
        assert!(llvm_ir.contains("define double @bump"));
        assert!(llvm_ir.contains("memory(none)"));
        assert!(llvm_ir.contains("readnone"));
        assert!(llvm_ir.contains("nounwind"));
        assert!(llvm_ir.contains("ret double 1.900000e+01"));
    }

    #[test]
    fn tags_local_intrinsic_helpers_as_readnone() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "intrinsic_helper_metadata".to_string(),
            expected: 42,
            functions: vec![P2IrFunction {
            span: None,
                name: "mix".to_string(),
                params: vec!["left".to_string(), "right".to_string()],
                body: vec![
                    P2IrStmt::Let {
                        name: "product".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::MathImul,
                            args: vec![
                                P2IrExpr::Local("left".to_string()),
                                P2IrExpr::Local("right".to_string()),
                            ],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("product".to_string()),
                    },
                ],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "mix".to_string(),
                        args: vec![P2IrExpr::Const(6.0), P2IrExpr::Const(7.0)],
                    },
                }],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        let mix_header = llvm_ir
            .lines()
            .find(|line| line.contains("define") && line.contains("@mix("))
            .unwrap_or_else(|| panic!("mix helper is emitted\n{llvm_ir}"));
        assert!(mix_header.contains("i64 @mix"), "{llvm_ir}");
        assert!(llvm_ir.contains("\"memory\"=\"none\""), "{llvm_ir}");
        assert!(llvm_ir.contains("\"readnone\""), "{llvm_ir}");
        assert!(llvm_ir.contains("\"nounwind\""), "{llvm_ir}");
    }

    #[test]
    fn tags_struct_array_field_access_with_disjoint_tbaa() {
        let fields = vec!["x".to_string(), "y".to_string()];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "tbaa".to_string(),
            expected: 3,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::AssignStructField {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(0.0),
                        field: "x".to_string(),
                        fields: fields.clone(),
                        value: P2IrExpr::Const(3.0),
                    },
                    P2IrStmt::AssignStructField {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(0.0),
                        field: "y".to_string(),
                        fields: fields.clone(),
                        value: P2IrExpr::Const(4.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::StructField {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(0.0)),
                            field: "x".to_string(),
                            fields: fields.clone(),
                        },
                    },
                ],
            },
        };

        // Assert on the pre-optimization module: the tag is the handoff the
        // optimizer consumes, and this tiny constant-index fixture would
        // otherwise fold the accesses away under O3.
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // The proven-disjoint struct-array field accesses must reach LLVM as TBAA
        // metadata so the optimizer knows distinct fields never alias through the
        // shared arena. Distinct fields get distinct type descriptors; same field
        // shares one (conservative may-alias).
        assert!(llvm_ir.contains("!tbaa"));
        assert!(llvm_ir.contains("hylo-tbaa-root"));
        assert!(llvm_ir.contains("hylo-field-x"));
        assert!(llvm_ir.contains("hylo-field-y"));
    }

    #[test]
    fn tags_proven_parallel_for_with_access_group_and_loop_metadata() {
        let fields = vec!["x".to_string(), "vx".to_string()];
        let read_field = |field: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("arr".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: field.to_string(),
            fields: fields.clone(),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "parfor".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::StructArrayPushFields {
                        target: P2IrExpr::Local("arr".to_string()),
                        fields: fields.clone(),
                        values: vec![
                            P2IrRecordField {
                                name: "x".to_string(),
                                value: P2IrExpr::Const(1.0),
                            },
                            P2IrRecordField {
                                name: "vx".to_string(),
                                value: P2IrExpr::Const(2.0),
                            },
                        ],
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        read_fields: vec!["vx".to_string()],
                        write_fields: vec!["x".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                        body: vec![
                            P2IrStmt::AssignStructField {
                                target: P2IrExpr::Local("arr".to_string()),
                                index: P2IrExpr::Local("i".to_string()),
                                field: "x".to_string(),
                                fields: fields.clone(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(read_field("x")),
                                    right: Box::new(read_field("vx")),
                                },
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
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        // Assert on the pre-optimization module: the frontend proved this loop's
        // iterations independent (it emitted parallel-for), and the backend must
        // hand that proof to LLVM as an access group plus llvm.loop.parallel_accesses
        // so the vectorizer can ignore its conservative arena-aliasing analysis.
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(llvm_ir.contains("!llvm.loop"), "{llvm_ir}");
        assert!(llvm_ir.contains("llvm.loop.parallel_accesses"), "{llvm_ir}");
        assert!(llvm_ir.contains("!llvm.access.group"), "{llvm_ir}");
    }

    #[test]
    fn does_not_mark_parallel_for_with_allocating_body() {
        let fields = vec!["x".to_string()];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "parfor_alloc".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        read_fields: vec![],
                        write_fields: vec![],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                        // Allocating a record in the body touches the shared arena
                        // offset counter across iterations: the backend must refuse
                        // to mark this loop parallel even though the IR says so.
                        body: vec![
                            P2IrStmt::Let {
                                name: "tmp".to_string(),
                                value: P2IrExpr::Record {
                                    fields: vec![P2IrRecordField {
                                        name: "a".to_string(),
                                        value: P2IrExpr::Const(1.0),
                                    }],
                                    simd: None,
                                },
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
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            !llvm_ir.contains("llvm.loop.parallel_accesses"),
            "{llvm_ir}"
        );
        assert!(!llvm_ir.contains("llvm.access.group"), "{llvm_ir}");
    }

    #[test]
    fn collect_captures_excludes_index_and_body_lets() {
        // Body references: arr (outer let), i (the index), n (outer let), ax (body let)
        // Expected captures: arr, n  (sorted; i is index, ax is body-local)
        let body = vec![
            P2IrStmt::Let {
                name: "ax".to_string(),
                value: P2IrExpr::Const(0.0),
            },
            P2IrStmt::Assign {
                name: "ax".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("ax".to_string())),
                    right: Box::new(P2IrExpr::Local("arr".to_string())),
                },
            },
            P2IrStmt::Assign {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Local("n".to_string())),
                },
            },
        ];
        // locals before loop: arr, i, n are present; ax is not
        let mut locals_before: HashSet<String> = HashSet::new();
        locals_before.insert("arr".to_string());
        locals_before.insert("i".to_string());
        locals_before.insert("n".to_string());
        let captures = collect_parallel_for_captures(&body, "i", &locals_before);
        assert_eq!(captures, vec!["arr".to_string(), "n".to_string()]);
    }

    #[test]
    fn collect_captures_includes_locals_read_in_nested_loop_conditions() {
        // A free local read only inside a nested loop's condition (never in a
        // body statement) is still a capture.  This is the NBody shape: the
        // outer parallel-for body has a nested `while j < n` whose condition is
        // the only place `n` appears inside the body.
        let body = vec![
            P2IrStmt::While {
                condition: P2IrExpr::Binary {
                    op: P2IrBinaryOp::LessThan,
                    left: Box::new(P2IrExpr::Local("j".to_string())),
                    right: Box::new(P2IrExpr::Local("n".to_string())),
                },
                body: vec![P2IrStmt::Assign {
                    name: "j".to_string(),
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Local("j".to_string())),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
                frame_scoped: false,
            },
            P2IrStmt::Assign {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        // n and j and i exist before the loop; n is the only capture (i is the
        // index, j here is also pre-declared so it would be a capture too).
        let mut locals_before: HashSet<String> = HashSet::new();
        locals_before.insert("i".to_string());
        locals_before.insert("j".to_string());
        locals_before.insert("n".to_string());
        let captures = collect_parallel_for_captures(&body, "i", &locals_before);
        assert!(
            captures.contains(&"n".to_string()),
            "expected n captured from nested while condition, got {captures:?}"
        );
    }

    #[test]
    fn parallel_for_clean_condition_detects_index_less_than_bound() {
        let cond = P2IrExpr::Binary {
            op: P2IrBinaryOp::LessThan,
            left: Box::new(P2IrExpr::Local("i".to_string())),
            right: Box::new(P2IrExpr::Local("n".to_string())),
        };
        let bound = parallel_for_clean_condition_bound(&cond, "i");
        assert!(bound.is_some());

        let bad = P2IrExpr::Binary {
            op: P2IrBinaryOp::LessThanOrEqual,
            left: Box::new(P2IrExpr::Local("i".to_string())),
            right: Box::new(P2IrExpr::Local("n".to_string())),
        };
        assert!(parallel_for_clean_condition_bound(&bad, "i").is_none());
    }

    #[test]
    fn parallel_for_body_has_standard_index_step_detects_step() {
        let body_with_step = vec![P2IrStmt::Assign {
            name: "i".to_string(),
            value: P2IrExpr::Binary {
                op: P2IrBinaryOp::Add,
                left: Box::new(P2IrExpr::Local("i".to_string())),
                right: Box::new(P2IrExpr::Const(1.0)),
            },
        }];
        assert!(parallel_for_body_has_standard_index_step(
            &body_with_step,
            "i"
        ));

        let body_without = vec![P2IrStmt::Assign {
            name: "i".to_string(),
            value: P2IrExpr::Binary {
                op: P2IrBinaryOp::Add,
                left: Box::new(P2IrExpr::Local("i".to_string())),
                right: Box::new(P2IrExpr::Const(2.0)),
            },
        }];
        assert!(!parallel_for_body_has_standard_index_step(
            &body_without,
            "i"
        ));
    }

    #[test]
    fn outlined_parallel_for_emits_chunk_function_and_call() {
        // Build a minimal taggable parallel-for with the clean shape:
        // let arr = StructArray([x, vx], capacity=4)
        // push { x: 1.0, vx: 2.0 }
        // let n = 1.0
        // let i = 0.0
        // parallel-for i < n: arr[i].x = arr[i].x + arr[i].vx; i = i + 1
        // return 0
        let fields = vec!["x".to_string(), "vx".to_string()];
        let read_field = |f: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("arr".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: f.to_string(),
            fields: fields.clone(),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "chunk_outline_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::StructArrayPushFields {
                        target: P2IrExpr::Local("arr".to_string()),
                        fields: fields.clone(),
                        values: vec![
                            P2IrRecordField {
                                name: "x".to_string(),
                                value: P2IrExpr::Const(1.0),
                            },
                            P2IrRecordField {
                                name: "vx".to_string(),
                                value: P2IrExpr::Const(2.0),
                            },
                        ],
                    },
                    P2IrStmt::Let {
                        name: "n".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        read_fields: vec!["vx".to_string()],
                        write_fields: vec!["x".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Local("n".to_string())),
                        },
                        body: vec![
                            P2IrStmt::AssignStructField {
                                target: P2IrExpr::Local("arr".to_string()),
                                index: P2IrExpr::Local("i".to_string()),
                                field: "x".to_string(),
                                fields: fields.clone(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(read_field("x")),
                                    right: Box::new(read_field("vx")),
                                },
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
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // The loop body must have been outlined into a standalone chunk function.
        assert!(
            llvm_ir.contains("@hylo_parallel_chunk_"),
            "expected chunk function definition in IR:\n{llvm_ir}"
        );
        // The caller must call the chunk via the serial path (trip count n=1 is
        // below the grain threshold).  With the context-pointer ABI the chunk
        // signature is (i64, i64, ptr) → f64 so the IR shows `call double
        // @hylo_parallel_chunk_` or the indirect form.
        assert!(
            llvm_ir.contains("call double @hylo_parallel_chunk_")
                || llvm_ir.contains("call double (i64, i64, ptr"),
            "expected call to chunk function in IR:\n{llvm_ir}"
        );
        // The context struct must be present (alloca for captures or dummy i8).
        assert!(
            llvm_ir.contains("ctx.captures") || llvm_ir.contains("ctx.empty"),
            "expected ctx alloca in IR:\n{llvm_ir}"
        );
        // Access-group and loop metadata must still be present inside the chunk.
        assert!(llvm_ir.contains("!llvm.loop"), "{llvm_ir}");
        assert!(llvm_ir.contains("llvm.loop.parallel_accesses"), "{llvm_ir}");
        assert!(llvm_ir.contains("!llvm.access.group"), "{llvm_ir}");
    }

    #[test]
    fn memory_bound_parallel_for_is_always_serial() {
        // A loop with 1 add per element and 2 f64 fields (16 bytes + 8 index = 24
        // bytes/element) has intensity ≈ 0.04 ops/byte, well below
        // MEMORY_BOUND_INTENSITY (0.5).  Even at n=1024 the profitability model
        // must classify it ineligible and emit the direct serial path — no
        // hylo_parallel_dispatch anywhere in the IR.  This is the zoo
        // stepMovement pattern: AoS layout, 1-add body, false-sharing risk on
        // boundary cache lines.
        let fields = vec!["x".to_string(), "vx".to_string()];
        let read_field = |f: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("arr".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: f.to_string(),
            fields: fields.clone(),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "memory_bound_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(1024),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "n".to_string(),
                        value: P2IrExpr::Const(1024.0),
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        read_fields: vec!["vx".to_string()],
                        write_fields: vec!["x".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Local("n".to_string())),
                        },
                        body: vec![
                            P2IrStmt::AssignStructField {
                                target: P2IrExpr::Local("arr".to_string()),
                                index: P2IrExpr::Local("i".to_string()),
                                field: "x".to_string(),
                                fields: fields.clone(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(read_field("x")),
                                    right: Box::new(read_field("vx")),
                                },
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
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // The chunk function must still be outlined (for LLVM vectorization
        // metadata), but the dispatch call must NOT appear.
        assert!(
            llvm_ir.contains("@hylo_parallel_chunk_"),
            "expected chunk definition:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("hylo_parallel_dispatch"),
            "memory-bound loop must NOT emit hylo_parallel_dispatch:\n{llvm_ir}"
        );
        // Vectorization metadata must still be present inside the chunk.
        assert!(llvm_ir.contains("!llvm.loop"), "{llvm_ir}");
        assert!(llvm_ir.contains("llvm.loop.parallel_accesses"), "{llvm_ir}");
        assert!(llvm_ir.contains("!llvm.access.group"), "{llvm_ir}");
    }

    #[test]
    fn compute_bound_parallel_for_emits_dispatch_above_break_even() {
        // A loop that is both compute-heavy and free of false-sharing risk:
        //
        //   - 8 fields per struct-array element → element_size = 64 bytes
        //     (exactly one cache line; NOT < CACHE_LINE_BYTES, so no false-
        //     sharing risk even with writes).
        //   - 2 read fields + 1 write field → bytes_per_element = 3*8+8 = 32.
        //   - Body: 8 intrinsic calls + 7 binary add ops = 15 ops, all per
        //     element (the index-step is excluded from counting).
        //     Intensity = 15 / 32 ≈ 0.47 ops/byte — just under 0.5.
        //
        // To be safely above MEMORY_BOUND_INTENSITY (0.5) use 2 write fields
        // (still only 1 distinct field in read+write union, no; let's use
        // 2 distinct read + 2 distinct write = 3 distinct fields after union).
        // Actually simplest: use 1 read + 1 write = 2 distinct fields → 24 bytes.
        // 15 ops / 24 bytes = 0.625 ops/byte > 0.5 ✓.  No false sharing because
        // element_size = 8 fields * 8 = 64 bytes ≥ CACHE_LINE_BYTES (64).
        let fields = vec![
            "x".to_string(),
            "vx".to_string(),
            "y".to_string(),
            "vy".to_string(),
            "z".to_string(),
            "vz".to_string(),
            "m".to_string(),
            "r".to_string(),
        ];
        let read_field = |f: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("arr".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: f.to_string(),
            fields: fields.clone(),
        };
        // 8 intrinsic calls + 7 binary adds = 15 ops (index step excluded).
        // Over 2 distinct fields (vx as read, x as write → union {vx, x}) =
        // 2 * 8 + 8 = 24 bytes → intensity = 15/24 = 0.625 > 0.5.
        let vx = || read_field("vx");
        let x = || read_field("x");
        let sin_vx = || P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathSin,
            args: vec![vx()],
        };
        let cos_vx = || P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathCos,
            args: vec![vx()],
        };
        let sqrt_x = || P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathSqrt,
            args: vec![x()],
        };
        let atan2_xvx = || P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::MathAtan2,
            args: vec![x(), vx()],
        };
        // chain: sin+cos+sqrt+atan2+sin+cos+sqrt+atan2 = 8 intrinsics + 7 adds = 15
        let combined = P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(P2IrExpr::Binary {
                op: P2IrBinaryOp::Add,
                left: Box::new(P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(sin_vx()),
                                    right: Box::new(cos_vx()),
                                }),
                                right: Box::new(sqrt_x()),
                            }),
                            right: Box::new(atan2_xvx()),
                        }),
                        right: Box::new(sin_vx()),
                    }),
                    right: Box::new(cos_vx()),
                }),
                right: Box::new(sqrt_x()),
            }),
            right: Box::new(atan2_xvx()),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "compute_bound_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(2048),
                            capacity_expr: None,
                        },
                    },
                    // n = 2048.0 — well above FORK_JOIN_BREAK_EVEN_TRIP (512)
                    P2IrStmt::Let {
                        name: "n".to_string(),
                        value: P2IrExpr::Const(2048.0),
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        // 2 distinct accessed fields → bytes_per_element = 2*8+8 = 24
                        read_fields: vec!["vx".to_string()],
                        write_fields: vec!["x".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Local("n".to_string())),
                        },
                        body: vec![
                            P2IrStmt::AssignStructField {
                                target: P2IrExpr::Local("arr".to_string()),
                                index: P2IrExpr::Local("i".to_string()),
                                field: "x".to_string(),
                                fields: fields.clone(),
                                value: combined,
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
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // Chunk must be outlined.
        assert!(
            llvm_ir.contains("@hylo_parallel_chunk_"),
            "expected chunk definition:\n{llvm_ir}"
        );
        // Compute-bound (intensity=0.625>0.5), no false-sharing (element=64 bytes),
        // n=2048 > 512 break-even → dispatch must appear.
        assert!(
            llvm_ir.contains("hylo_parallel_dispatch"),
            "compute-bound loop at n=2048 must emit hylo_parallel_dispatch:\n{llvm_ir}"
        );
        // Metadata must survive.
        assert!(llvm_ir.contains("!llvm.loop"), "{llvm_ir}");
        assert!(llvm_ir.contains("llvm.loop.parallel_accesses"), "{llvm_ir}");
        assert!(llvm_ir.contains("!llvm.access.group"), "{llvm_ir}");
    }

    #[test]
    fn frame_scoped_untaggable_parallel_for_emits_third_path() {
        // B5 step 3b: a parallel-for with frame_scoped=true whose body contains an
        // array literal (P2IrExpr::Array) is untaggable by definition — the taggability
        // predicate rejects any body that allocates.  The third path must:
        //   (a) outline the chunk function (hylo_parallel_chunk_*)
        //   (b) NOT emit llvm.loop.parallel_accesses (no-tag property)
        //   (c) reference hylo_worker_arena_base (per-worker routing wired)
        //
        // 8 fields → element_size = 64 bytes (= CACHE_LINE_BYTES, no false-sharing).
        // Body: allocate an 8-element array literal, reduce it into cells[i].acc via
        // a per-element multiply-accumulate.  Same field/intensity shape as the
        // arena-parallel demonstrator workload.  n=2048 clears the 512-trip break-even.
        let fields = vec![
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "d".to_string(),
            "e".to_string(),
            "f".to_string(),
            "g".to_string(),
            "acc".to_string(),
        ];
        let read_field = |f: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("cells".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: f.to_string(),
            fields: fields.clone(),
        };
        // Array literal of 8 arithmetic expressions — this is the allocation that
        // makes the body untaggable, forcing the third path when frame_scoped=true.
        let array_literal = P2IrExpr::Array {
            elements: vec![
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("a")),
                        right: Box::new(read_field("b")),
                    }),
                    right: Box::new(read_field("c")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("b")),
                        right: Box::new(read_field("c")),
                    }),
                    right: Box::new(read_field("d")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("c")),
                        right: Box::new(read_field("d")),
                    }),
                    right: Box::new(read_field("e")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("d")),
                        right: Box::new(read_field("e")),
                    }),
                    right: Box::new(read_field("f")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("e")),
                        right: Box::new(read_field("f")),
                    }),
                    right: Box::new(read_field("g")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("f")),
                        right: Box::new(read_field("g")),
                    }),
                    right: Box::new(read_field("a")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("g")),
                        right: Box::new(read_field("a")),
                    }),
                    right: Box::new(read_field("b")),
                },
                P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("a")),
                        right: Box::new(read_field("c")),
                    }),
                    right: Box::new(read_field("e")),
                },
            ],
            capacity: Some(8),
            capacity_expr: None,
        };
        // Inner reduction: s = tmp[0] * tmp[0] + tmp[1] * tmp[1] + ... (compute-bound)
        let tmp_idx = |k: u64| P2IrExpr::Index {
            target: Box::new(P2IrExpr::Local("tmp".to_string())),
            index: Box::new(P2IrExpr::Const(k as f64)),
        };
        let s_value = (0u64..8).fold(P2IrExpr::Const(0.0), |acc, k| P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(acc),
            right: Box::new(P2IrExpr::Binary {
                op: P2IrBinaryOp::Mul,
                left: Box::new(tmp_idx(k)),
                right: Box::new(tmp_idx(k)),
            }),
        });
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "third_path_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "cells".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(2048),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "n".to_string(),
                        value: P2IrExpr::Const(2048.0),
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "cells".to_string(),
                        index: "i".to_string(),
                        read_fields: vec![
                            "a".to_string(),
                            "b".to_string(),
                            "c".to_string(),
                            "d".to_string(),
                            "e".to_string(),
                            "f".to_string(),
                            "g".to_string(),
                        ],
                        write_fields: vec!["acc".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Local("n".to_string())),
                        },
                        body: vec![
                            // The array literal: untaggable allocation, routes to per-worker
                            // arena when frame_scoped=true.
                            P2IrStmt::Let {
                                name: "tmp".to_string(),
                                value: array_literal,
                            },
                            // Compute-bound reduction into s.
                            P2IrStmt::Let {
                                name: "s".to_string(),
                                value: s_value,
                            },
                            // Write back to the struct array: same-index field write.
                            P2IrStmt::AssignStructField {
                                target: P2IrExpr::Local("cells".to_string()),
                                index: P2IrExpr::Local("i".to_string()),
                                field: "acc".to_string(),
                                fields: fields.clone(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(read_field("acc")),
                                    right: Box::new(P2IrExpr::Local("s".to_string())),
                                },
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
                        frame_scoped: true,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // (a) Chunk must be outlined — the third path forks just like the tagged path.
        assert!(
            llvm_ir.contains("@hylo_parallel_chunk_"),
            "expected outlined chunk function:\n{llvm_ir}"
        );
        // (b) No parallel_accesses tag — the whole point of the third path.
        assert!(
            !llvm_ir.contains("llvm.loop.parallel_accesses"),
            "untaggable frame_scoped loop must NOT carry llvm.loop.parallel_accesses:\n{llvm_ir}"
        );
        // (c) Per-worker arena routing wired into the chunk.
        assert!(
            llvm_ir.contains("hylo_worker_arena_base"),
            "chunk body must reference hylo_worker_arena_base for per-worker routing:\n{llvm_ir}"
        );
    }

    #[test]
    fn self_referential_loop_metadata_is_verifier_valid() {
        let context = Context::create();
        let module = context.create_module("loopmd");
        let builder = context.create_builder();
        let void = context.void_type();
        let f = module.add_function("f", void.fn_type(&[], false), None);
        let entry = context.append_basic_block(f, "entry");
        let header = context.append_basic_block(f, "header");
        let exit = context.append_basic_block(f, "exit");
        builder.position_at_end(entry);
        builder.build_unconditional_branch(header).unwrap();
        builder.position_at_end(header);
        let cond = context.bool_type().const_int(1, false);
        let latch = builder
            .build_conditional_branch(cond, header, exit)
            .unwrap();
        builder.position_at_end(exit);
        builder.build_return(None).unwrap();

        let group = context.metadata_node(&[context.metadata_string("hylo-ag-0").into()]);
        let parallel = context.metadata_node(&[
            context
                .metadata_string("llvm.loop.parallel_accesses")
                .into(),
            group.into(),
        ]);
        let temp = context.metadata_node(&[context.metadata_string("hylo-loop-temp-0").into()]);
        let loop_md = context.metadata_node(&[temp.into(), parallel.into()]);
        temp.replace_all_uses_with(&loop_md);
        let kind = context.get_kind_id("llvm.loop");
        latch.set_metadata(loop_md, kind).unwrap();

        let printed = module.print_to_string().to_string();
        assert!(module.verify().is_ok(), "{printed}");
        assert!(printed.contains("!llvm.loop"));
        assert!(printed.contains("llvm.loop.parallel_accesses"));
    }

    #[test]
    fn reports_host_native_codegen_by_default() {
        let summary =
            inkwell_codegen_summary(&NativeCodegenOptions::default()).expect("codegen reports");

        assert!(summary.contains("native-codegen target="));
        assert!(summary.contains("mode=host"));
        assert!(summary.contains("diagnostics=on"));
        assert!(summary.contains("opt=O3"));
        assert!(summary.contains("codegen=aggressive"));
        assert!(summary.contains("pipeline=default<O3>"));
    }

    #[test]
    fn reports_portable_codegen_when_cpu_is_generic() {
        let summary = inkwell_codegen_summary(&NativeCodegenOptions {
            target: None,
            cpu: Some("generic".to_string()),
            features: None,
            diagnostics: true,
        })
        .expect("codegen reports");

        assert!(summary.contains("cpu=generic"));
        assert!(summary.contains("mode=portable"));
    }

    #[test]
    fn reports_diagnostics_off_codegen_when_requested() {
        let summary = inkwell_codegen_summary(&NativeCodegenOptions {
            diagnostics: false,
            ..NativeCodegenOptions::default()
        })
        .expect("codegen reports");

        assert!(summary.contains("diagnostics=off"));
    }

    #[test]
    fn emits_llvm_ir_for_dense_array_element_write() {
        // arr = [10, 20]; arr[0] = arr[0] + arr[1]; return arr[0]  → expected 30
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "assign_index".to_string(),
            expected: 30,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![P2IrExpr::Const(10.0), P2IrExpr::Const(20.0)],
                            capacity: None,
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::AssignIndex {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(0.0),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Index {
                                target: Box::new(P2IrExpr::Local("arr".to_string())),
                                index: Box::new(P2IrExpr::Const(0.0)),
                            }),
                            right: Box::new(P2IrExpr::Index {
                                target: Box::new(P2IrExpr::Local("arr".to_string())),
                                index: Box::new(P2IrExpr::Const(1.0)),
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Index {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");

        assert!(llvm_ir.contains("@hylo_entry()"), "{llvm_ir}");
        assert!(llvm_ir.contains("ret double 3.000000e+01"), "{llvm_ir}");
    }

    #[test]
    fn static_array_push_has_no_generic_push_or_dynamic_path() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_array_push".to_string(),
            expected: 9,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(2),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::StaticArrayPush {
                        target: P2IrExpr::Local("arr".to_string()),
                        value: P2IrExpr::Const(7.0),
                    },
                    P2IrStmt::StaticArrayPush {
                        target: P2IrExpr::Local("arr".to_string()),
                        value: P2IrExpr::Const(9.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Index {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(1.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = emit_llvm_ir_text(&ir).expect("LLVM IR emits");
        assert!(llvm_ir.contains("static_array_push_slot"), "{llvm_ir}");
        for forbidden in [
            "array_has_capacity",
            "array_push_is_value_array",
            "array_push.overflow",
            "array_capacity_i",
            "array_element_width_i",
            "hylo_dyn_",
        ] {
            assert!(
                !llvm_ir.contains(forbidden),
                "static numeric push must omit {forbidden}:\n{llvm_ir}"
            );
        }
    }

    #[test]
    fn static_array_index_has_no_generic_width_or_dynamic_path() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_array_index".to_string(),
            expected: 13,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::StaticAssignIndex {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(2.0),
                        value: P2IrExpr::Const(13.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::StaticArrayIndex {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(2.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(llvm_ir.contains("static_store_element_slot"), "{llvm_ir}");
        assert!(llvm_ir.contains("static_array_element_slot"), "{llvm_ir}");
        for forbidden in [
            "store_element_is_value_array",
            "array_element_is_value_array",
            "array_has_capacity",
            "hylo_dyn_",
            "dyn_tag",
            "unbox",
        ] {
            assert!(
                !llvm_ir.contains(forbidden),
                "static indexed array op must omit {forbidden}:\n{llvm_ir}"
            );
        }
    }

    #[test]
    fn static_array_index_no_length_store_omits_header_update() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_array_index_no_length".to_string(),
            expected: 13,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(4),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::StaticAssignIndexNoLength {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(2.0),
                        value: P2IrExpr::Const(13.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::StaticArrayIndex {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(2.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("static_store_no_length_element_slot"),
            "{llvm_ir}"
        );
        for forbidden in [
            "static_store_len_i",
            "static_store_extends_length",
            "static_store_next_length",
            "store_element_is_value_array",
            "hylo_dyn_",
        ] {
            assert!(
                !llvm_ir.contains(forbidden),
                "no-length static indexed store must omit {forbidden}:\n{llvm_ir}"
            );
        }
    }

    #[test]
    fn static_array_affine_index_uses_carried_i64_without_fptoui() {
        let affine_index = || P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(P2IrExpr::Local("base".to_string())),
            right: Box::new(P2IrExpr::Local("offset".to_string())),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_array_affine_index".to_string(),
            expected: 21,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(8),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "base".to_string(),
                        value: P2IrExpr::Const(2.0),
                    },
                    P2IrStmt::Let {
                        name: "offset".to_string(),
                        value: P2IrExpr::Const(3.0),
                    },
                    P2IrStmt::StaticAssignIndexNoLength {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: affine_index(),
                        value: P2IrExpr::Const(21.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::StaticArrayIndex {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(affine_index()),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(llvm_ir.contains("static_index_add"), "{llvm_ir}");
        assert!(
            !llvm_ir.contains("static_array_index_i"),
            "affine static read should stay in i64 and omit fptoui:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_store_index_i"),
            "affine static write should stay in i64 and omit fptoui:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("array_element_is_value_array"),
            "static affine access must not fall back to generic array path:\n{llvm_ir}"
        );
    }

    #[test]
    fn constant_expr_loop_bound_carries_derived_static_index() {
        let const_bound = || P2IrExpr::Binary {
            op: P2IrBinaryOp::Sub,
            left: Box::new(P2IrExpr::Const(64.0)),
            right: Box::new(P2IrExpr::Const(2.0)),
        };
        let center_expr = || P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(P2IrExpr::Local("x".to_string())),
            right: Box::new(P2IrExpr::Const(1.0)),
        };
        let body = vec![
            P2IrStmt::Let {
                name: "center".to_string(),
                value: center_expr(),
            },
            P2IrStmt::StaticAssignIndexNoLength {
                target: P2IrExpr::Local("arr".to_string()),
                index: P2IrExpr::Local("center".to_string()),
                value: P2IrExpr::Const(11.0),
            },
            P2IrStmt::Assign {
                name: "acc".to_string(),
                value: P2IrExpr::StaticArrayIndex {
                    target: Box::new(P2IrExpr::Local("arr".to_string())),
                    index: Box::new(P2IrExpr::Local("center".to_string())),
                },
            },
            P2IrStmt::Assign {
                name: "x".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("x".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_index_constant_bound".to_string(),
            expected: 11,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(128),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "x".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "acc".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("x".to_string())),
                            right: Box::new(const_bound()),
                        },
                        body,
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("acc".to_string()),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("static_gather_iv"),
            "static read/write should use center's carried i64 shadow:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_array_index_i"),
            "static read should not convert derived index with fptoui:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_store_index_i"),
            "static write should not convert derived index with fptoui:\n{llvm_ir}"
        );
    }

    #[test]
    fn affine_static_index_requests_loop_iv_shadow() {
        let affine_index = || P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(P2IrExpr::Local("base".to_string())),
            right: Box::new(P2IrExpr::Local("x".to_string())),
        };
        let body = vec![
            P2IrStmt::StaticAssignIndexNoLength {
                target: P2IrExpr::Local("arr".to_string()),
                index: affine_index(),
                value: P2IrExpr::Const(17.0),
            },
            P2IrStmt::Assign {
                name: "acc".to_string(),
                value: P2IrExpr::StaticArrayIndex {
                    target: Box::new(P2IrExpr::Local("arr".to_string())),
                    index: Box::new(affine_index()),
                },
            },
            P2IrStmt::Assign {
                name: "x".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("x".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "affine_static_index_loop_iv".to_string(),
            expected: 17,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(128),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "base".to_string(),
                        value: P2IrExpr::Const(8.0),
                    },
                    P2IrStmt::Let {
                        name: "x".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "acc".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("x".to_string())),
                            right: Box::new(P2IrExpr::Const(8.0)),
                        },
                        body,
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("acc".to_string()),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("serial_iv"),
            "static affine index should request an i64 shadow for loop iv `x`:\n{llvm_ir}"
        );
        assert!(llvm_ir.contains("static_index_add"), "{llvm_ir}");
        assert!(
            !llvm_ir.contains("static_array_index_i"),
            "static affine read should not convert the loop iv path with fptoui:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_store_index_i"),
            "static affine write should not convert the loop iv path with fptoui:\n{llvm_ir}"
        );
    }

    #[test]
    fn scoped_static_index_local_shadow_survives_name_reuse() {
        let cell_index = || P2IrExpr::Local("i".to_string());
        let inner_body = vec![
            P2IrStmt::Let {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("base".to_string())),
                    right: Box::new(P2IrExpr::Local("x".to_string())),
                },
            },
            P2IrStmt::StaticAssignIndexNoLength {
                target: P2IrExpr::Local("arr".to_string()),
                index: cell_index(),
                value: P2IrExpr::Const(23.0),
            },
            P2IrStmt::Assign {
                name: "acc".to_string(),
                value: P2IrExpr::StaticArrayIndex {
                    target: Box::new(P2IrExpr::Local("arr".to_string())),
                    index: Box::new(cell_index()),
                },
            },
            P2IrStmt::Assign {
                name: "x".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("x".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "scoped_static_index_shadow".to_string(),
            expected: 23,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(128),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Block {
                        body: vec![
                            P2IrStmt::Let {
                                name: "i".to_string(),
                                value: P2IrExpr::Const(0.0),
                            },
                            P2IrStmt::While {
                                condition: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::LessThan,
                                    left: Box::new(P2IrExpr::Local("i".to_string())),
                                    right: Box::new(P2IrExpr::Const(4.0)),
                                },
                                body: vec![P2IrStmt::Assign {
                                    name: "i".to_string(),
                                    value: P2IrExpr::Binary {
                                        op: P2IrBinaryOp::Add,
                                        left: Box::new(P2IrExpr::Local("i".to_string())),
                                        right: Box::new(P2IrExpr::Const(1.0)),
                                    },
                                }],
                                frame_scoped: false,
                            },
                        ],
                    },
                    P2IrStmt::Let {
                        name: "base".to_string(),
                        value: P2IrExpr::Const(8.0),
                    },
                    P2IrStmt::Let {
                        name: "x".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "acc".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("x".to_string())),
                            right: Box::new(P2IrExpr::Const(8.0)),
                        },
                        body: inner_body,
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("acc".to_string()),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("static_index_add"),
            "scoped static-index local should materialize an affine i64 shadow:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_array_index_i"),
            "static read should reuse the scoped static-index shadow despite name reuse:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("static_store_index_i"),
            "static write should reuse the scoped static-index shadow despite name reuse:\n{llvm_ir}"
        );
    }

    #[test]
    fn plain_array_access_uses_static_width_not_header_load() {
        // arr[i] read and write must not load the element-width header slot (slot 2).
        // The IR already knows the width is 1 for P2IrExpr::Index / P2IrStmt::AssignIndex;
        // emitting a runtime load of slot 2 is a redundant hot-loop branch.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "static_width".to_string(),
            expected: 42,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![P2IrExpr::Const(42.0)],
                            capacity: None,
                            capacity_expr: None,
                        },
                    },
                    // write: arr[0] = 42
                    P2IrStmt::AssignIndex {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: P2IrExpr::Const(0.0),
                        value: P2IrExpr::Const(42.0),
                    },
                    // read: return arr[0]
                    P2IrStmt::Return {
                        value: P2IrExpr::Index {
                            target: Box::new(P2IrExpr::Local("arr".to_string())),
                            index: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // Correctness: the program must still work.
        assert!(llvm_ir.contains("@hylo_entry()"), "{llvm_ir}");

        // The runtime header load for element width must not appear for the
        // element-access helpers (load_array_element / store_array_element).
        // Before the fix both emitted a float_to_uint named "array_element_width_i"
        // and "store_element_width_i" respectively; after the fix the static
        // constant folds those away. (array_push still loads the header for its
        // own copy loop, but that is a separate, out-of-scope path.)
        assert!(
            !llvm_ir.contains("array_element_is_value_array"),
            "load_array_element still branches on runtime element width:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("store_element_is_value_array"),
            "store_array_element still branches on runtime element width:\n{llvm_ir}"
        );
    }

    #[test]
    fn soa_chunk_uses_i64_iv_for_field_geps() {
        // A SoA struct array with a memory-bound ParallelFor (outlined to chunk
        // but not parallel-dispatched).  With the integer IV fix the chunk body
        // should NOT contain any `soa_field_elem_i` (fptoui on the loop index)
        // for the SoA field GEPs; the i64 index is used directly.
        let fields = vec![
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "d".to_string(),
        ];
        let read_field = |f: &str| P2IrExpr::StructField {
            target: Box::new(P2IrExpr::Local("arr".to_string())),
            index: Box::new(P2IrExpr::Local("i".to_string())),
            field: f.to_string(),
            fields: fields.clone(),
        };
        // SAXPY-like: c = a * K + b   (memory-bound, 4 ops, 4 fields)
        let k = P2IrExpr::Const(1.0007);
        let body = vec![
            P2IrStmt::AssignStructField {
                target: P2IrExpr::Local("arr".to_string()),
                index: P2IrExpr::Local("i".to_string()),
                field: "c".to_string(),
                fields: fields.clone(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::Mul,
                        left: Box::new(read_field("a")),
                        right: Box::new(k),
                    }),
                    right: Box::new(read_field("b")),
                },
            },
            P2IrStmt::Assign {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "soa_iv_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(4096),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "n".to_string(),
                        value: P2IrExpr::Const(4096.0),
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::ParallelFor {
                        target: "arr".to_string(),
                        index: "i".to_string(),
                        read_fields: vec!["a".to_string(), "b".to_string()],
                        write_fields: vec!["c".to_string()],
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Local("n".to_string())),
                        },
                        body,
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // Chunk must be outlined.
        assert!(
            llvm_ir.contains("@hylo_parallel_chunk_"),
            "expected chunk definition:\n{llvm_ir}"
        );
        // The chunk body must NOT contain `soa_field_elem_i` (the fptoui on the
        // loop index that the integer IV fix eliminates for SoA field accesses).
        assert!(
            !llvm_ir.contains("soa_field_elem_i"),
            "SoA chunk still uses fptoui (soa_field_elem_i) on the loop index — integer IV fix did not apply:\n{llvm_ir}"
        );
    }

    #[test]
    fn gather_index_hoists_fptoui_and_reuses_i64() {
        // `const e = data[i]` followed by several `data[e]` reads: the f64->i64
        // index conversion for `e` is hoisted to the binding once (`gather_index_i`)
        // and reused at each indexing site (`gather_iv`), instead of an
        // `array_index_i` fptoui per access. Only the `data[i]` gather itself keeps
        // a single `array_index_i` (its index `i` carries no shadow here).
        let read_e = || P2IrExpr::Index {
            target: Box::new(P2IrExpr::Local("data".to_string())),
            index: Box::new(P2IrExpr::Local("e".to_string())),
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "gather_index_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "data".to_string(),
                        value: P2IrExpr::Array {
                            elements: vec![],
                            capacity: Some(256),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    P2IrStmt::Let {
                        name: "e".to_string(),
                        value: P2IrExpr::Index {
                            target: Box::new(P2IrExpr::Local("data".to_string())),
                            index: Box::new(P2IrExpr::Local("i".to_string())),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(read_e()),
                            right: Box::new(read_e()),
                        },
                    },
                ],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("gather_index_i"),
            "gather-index shadow was not materialized at the binding:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("gather_iv"),
            "gather-index shadow was not reused at the indexing sites:\n{llvm_ir}"
        );
        // Count per-access index-conversion DEFINITIONS (`%array_index_i = fptoui`).
        // `e` is hoisted to its `e.idx` shadow, and `i` (a `const 0`) is itself a
        // carried integer scalar, so even the `data[i]` gather reads i's i64 shadow.
        // No raw per-access index fptoui should remain.
        let per_access = llvm_ir.matches("array_index_i = fptoui").count();
        assert_eq!(
            per_access, 0,
            "all array indices should reuse an i64 shadow (i carried, e hoisted); found {per_access} raw index fptoui:\n{llvm_ir}"
        );
    }

    #[test]
    fn integer_pure_function_uses_i64_abi_and_carries_scalars() {
        // `step` is a pure-integer hash step; `main` loops `seed = step(seed)` and
        // returns `seed >>> 0`. step must lower with an i64 ABI and main must call
        // it with i64, carrying `seed` as an i64 scalar with no per-iteration f64
        // round trip.
        let step = P2IrFunction {
            span: None,
            name: "step".to_string(),
            params: vec!["seed".to_string()],
            body: vec![P2IrStmt::Return {
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::BitXor,
                    left: Box::new(P2IrExpr::Local("seed".to_string())),
                    right: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::LeftShift,
                        left: Box::new(P2IrExpr::Local("seed".to_string())),
                        right: Box::new(P2IrExpr::Const(13.0)),
                    }),
                },
            }],
        };
        let main_body = vec![
            P2IrStmt::Let {
                name: "seed".to_string(),
                value: P2IrExpr::Const(12345.0),
            },
            P2IrStmt::Let {
                name: "i".to_string(),
                value: P2IrExpr::Const(0.0),
            },
            P2IrStmt::While {
                condition: P2IrExpr::Binary {
                    op: P2IrBinaryOp::LessThan,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(1000.0)),
                },
                body: vec![
                    P2IrStmt::Assign {
                        name: "seed".to_string(),
                        value: P2IrExpr::Call {
                            callee: "step".to_string(),
                            args: vec![P2IrExpr::Local("seed".to_string())],
                        },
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
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::UnsignedRightShift,
                    left: Box::new(P2IrExpr::Local("seed".to_string())),
                    right: Box::new(P2IrExpr::Const(0.0)),
                },
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "integer_rep_test".to_string(),
            expected: 0,
            functions: vec![step],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: main_body,
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("define i64 @step(i64"),
            "integer-pure `step` should lower with an i64 ABI:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("call i64 @step(i64"),
            "main should call `step` with an i64 argument (carried seed):\n{llvm_ir}"
        );
    }

    #[test]
    fn non_integer_function_seeds_carried_parameter_shadow() {
        // Real hash helpers commonly reassign their parameter:
        //   x = Math.imul(x ^ (x >>> 16), C)
        // That body is not an integer-pure ABI function because it contains
        // Assign statements, but `x` is still a proven integer-carried scalar
        // inside the body. The non-integer ABI therefore has to keep the f64
        // parameter slot and seed the i64 shadow from it before lowering the
        // first assignment.
        let mix32 = P2IrFunction {
            span: None,
            name: "mix32".to_string(),
            params: vec!["x".to_string()],
            body: vec![
                P2IrStmt::Assign {
                    name: "x".to_string(),
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::MathImul,
                        args: vec![
                            P2IrExpr::Binary {
                                op: P2IrBinaryOp::BitXor,
                                left: Box::new(P2IrExpr::Local("x".to_string())),
                                right: Box::new(P2IrExpr::Binary {
                                    op: P2IrBinaryOp::UnsignedRightShift,
                                    left: Box::new(P2IrExpr::Local("x".to_string())),
                                    right: Box::new(P2IrExpr::Const(16.0)),
                                }),
                            },
                            P2IrExpr::Const(0x7feb352d_u32 as f64),
                        ],
                    },
                },
                P2IrStmt::Assign {
                    name: "x".to_string(),
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::MathImul,
                        args: vec![
                            P2IrExpr::Binary {
                                op: P2IrBinaryOp::BitXor,
                                left: Box::new(P2IrExpr::Local("x".to_string())),
                                right: Box::new(P2IrExpr::Binary {
                                    op: P2IrBinaryOp::UnsignedRightShift,
                                    left: Box::new(P2IrExpr::Local("x".to_string())),
                                    right: Box::new(P2IrExpr::Const(15.0)),
                                }),
                            },
                            P2IrExpr::Const(0x846ca68b_u32 as f64),
                        ],
                    },
                },
                P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::UnsignedRightShift,
                        left: Box::new(P2IrExpr::Binary {
                            op: P2IrBinaryOp::BitXor,
                            left: Box::new(P2IrExpr::Local("x".to_string())),
                            right: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::UnsignedRightShift,
                                left: Box::new(P2IrExpr::Local("x".to_string())),
                                right: Box::new(P2IrExpr::Const(16.0)),
                            }),
                        }),
                        right: Box::new(P2IrExpr::Const(0.0)),
                    },
                },
            ],
        };
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "reassigned_param_integer_shadow".to_string(),
            expected: 2_435_775_735,
            functions: vec![mix32],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "mix32".to_string(),
                        args: vec![P2IrExpr::Const(12345.0)],
                    },
                }],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("define double @mix32(double"),
            "reassigned-param helper should keep the ordinary f64 ABI:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("param_int_in"),
            "non-integer ABI carried parameter must seed an i64 shadow:\n{llvm_ir}"
        );
    }

    #[test]
    fn native_numeric_bitwise_helpers_use_integer_abi() {
        // Closed numeric workloads commonly factor bitwise RNG/hash kernels into
        // leaf helpers. The helper ABI proof must classify those as integer-pure
        // when every parameter occurrence is guarded by JS bitwise/Math.imul
        // truncation, even if the final signed int32 result can be negative.
        let seed = || P2IrExpr::Local("seed".to_string());
        let xorshift_step = || P2IrExpr::Binary {
            op: P2IrBinaryOp::BitXor,
            left: Box::new(seed()),
            right: Box::new(P2IrExpr::Binary {
                op: P2IrBinaryOp::LeftShift,
                left: Box::new(seed()),
                right: Box::new(P2IrExpr::Const(13.0)),
            }),
        };
        let xorshift = P2IrFunction {
            span: None,
            name: "xorshift".to_string(),
            params: vec!["seed".to_string()],
            body: vec![P2IrStmt::Return {
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::BitXor,
                    left: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::BitXor,
                        left: Box::new(xorshift_step()),
                        right: Box::new(P2IrExpr::Binary {
                            op: P2IrBinaryOp::UnsignedRightShift,
                            left: Box::new(xorshift_step()),
                            right: Box::new(P2IrExpr::Const(17.0)),
                        }),
                    }),
                    right: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::PositiveIntLeftShift,
                        left: Box::new(P2IrExpr::Binary {
                            op: P2IrBinaryOp::UnsignedRightShift,
                            left: Box::new(xorshift_step()),
                            right: Box::new(P2IrExpr::Const(17.0)),
                        }),
                        right: Box::new(P2IrExpr::Const(5.0)),
                    }),
                },
            }],
        };

        let mix = P2IrFunction {
            span: None,
            name: "mix".to_string(),
            params: vec!["value".to_string()],
            body: vec![
                P2IrStmt::Let {
                    name: "lo".to_string(),
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::BitAnd,
                        left: Box::new(P2IrExpr::Local("value".to_string())),
                        right: Box::new(P2IrExpr::Const(0xffff_ffff_u32 as f64)),
                    },
                },
                P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::BitXor,
                        left: Box::new(P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::MathImul,
                            args: vec![
                                P2IrExpr::Local("lo".to_string()),
                                P2IrExpr::Const(0x9e37_79b9_u32 as f64),
                            ],
                        }),
                        right: Box::new(P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::MathImul,
                            args: vec![
                                P2IrExpr::Binary {
                                    op: P2IrBinaryOp::UnsignedRightShift,
                                    left: Box::new(P2IrExpr::Local("lo".to_string())),
                                    right: Box::new(P2IrExpr::Const(3.0)),
                                },
                                P2IrExpr::Const(0x85eb_ca6b_u32 as f64),
                            ],
                        }),
                    },
                },
            ],
        };

        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "native_numeric_integer_helpers".to_string(),
            expected: 0,
            functions: vec![xorshift, mix],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "seed".to_string(),
                        value: P2IrExpr::Const(0x243f_6a88_u32 as f64),
                    },
                    P2IrStmt::Assign {
                        name: "seed".to_string(),
                        value: P2IrExpr::Call {
                            callee: "xorshift".to_string(),
                            args: vec![P2IrExpr::Local("seed".to_string())],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Call {
                            callee: "mix".to_string(),
                            args: vec![P2IrExpr::Local("seed".to_string())],
                        },
                    },
                ],
            },
        };

        let int_fns = collect_integer_functions(&ir);
        assert!(
            int_fns.contains("xorshift") && int_fns.contains("mix"),
            "bitwise leaf helpers should be integer-pure: {int_fns:?}"
        );

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("define i64 @xorshift(i64"),
            "xorshift should lower with the integer ABI:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("define i64 @mix(i64"),
            "mix should lower with the integer ABI:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("call i64 @xorshift(i64") && llvm_ir.contains("call i64 @mix(i64"),
            "entry should call both helpers through the integer ABI:\n{llvm_ir}"
        );
    }

    #[test]
    fn carried_integer_bitwise_expression_omits_touint32_fmod() {
        // A direct bitwise expression over a carried integer local should stay in
        // the i64 lowering lane even when the surrounding context wants an f64
        // result. This is the inlined LCG shape from the real ECS workload.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "integer_bitwise_expr".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "seed".to_string(),
                        value: P2IrExpr::Const(12345.0),
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::UnsignedRightShift,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::MathImul,
                                    args: vec![
                                        P2IrExpr::Local("seed".to_string()),
                                        P2IrExpr::Const(1_664_525.0),
                                    ],
                                }),
                                right: Box::new(P2IrExpr::Const(1_013_904_223.0)),
                            }),
                            right: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                ],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("ibit_lshr"),
            "carried integer bitwise expression should use the i64 bitwise lane:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("fmod"),
            "integer-safe carried bitwise expression should not emit ToUint32 fmod:\n{llvm_ir}"
        );
    }

    #[test]
    fn serial_loop_counter_carried_for_integer_scalar_use() {
        // `native-numeric` uses loop counters inside integer scalar expressions
        // without using them as array indices, e.g. `(i << 1)` feeding a carried
        // bitwise state value. The serial IV shadow must be requested for that S1
        // integer lane too, otherwise the integer lowerer has to fptosi the f64
        // counter at every use.
        let loop_body = vec![
            P2IrStmt::Assign {
                name: "seed".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::BitXor,
                    left: Box::new(P2IrExpr::Local("seed".to_string())),
                    right: Box::new(P2IrExpr::Binary {
                        op: P2IrBinaryOp::LeftShift,
                        left: Box::new(P2IrExpr::Local("i".to_string())),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    }),
                },
            },
            P2IrStmt::Assign {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let entry = P2IrFunction {
            span: None,
            name: "hylo_entry".to_string(),
            params: vec![],
            body: vec![
                P2IrStmt::Let {
                    name: "i".to_string(),
                    value: P2IrExpr::Const(0.0),
                },
                P2IrStmt::Let {
                    name: "seed".to_string(),
                    value: P2IrExpr::Const(12345.0),
                },
                P2IrStmt::While {
                    condition: P2IrExpr::Binary {
                        op: P2IrBinaryOp::LessThan,
                        left: Box::new(P2IrExpr::Local("i".to_string())),
                        right: Box::new(P2IrExpr::Const(16.0)),
                    },
                    body: loop_body,
                    frame_scoped: false,
                },
                P2IrStmt::Return {
                    value: P2IrExpr::Local("seed".to_string()),
                },
            ],
        };
        let int_fns = HashSet::new();
        let carried = carried_scalars_in_function(&entry, &int_fns);
        assert!(
            carried.contains("seed"),
            "test fixture must prove seed as an integer-carried scalar: {carried:?}"
        );
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "integer_scalar_loop_iv".to_string(),
            expected: 240,
            functions: vec![],
            entry,
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("i.serial_iv"),
            "integer-scalar loop use should request an i64 shadow for loop iv `i`:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("ibit_shl"),
            "integer scalar expression should stay in the i64 bitwise lane:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("int_in"),
            "loop iv should not be converted from f64 at each integer scalar use:\n{llvm_ir}"
        );
    }

    #[test]
    fn serial_loop_counter_carried_as_i64_for_array_index() {
        // `for (let i = 0; i < 100; i++) acc = acc + arr[i]`: the counter `i` is a
        // serial induction variable, carried as an i64 shadow so `arr[i]` indexes
        // via the integer directly with no per-access fptoui on the index.
        let body = vec![
            P2IrStmt::Assign {
                name: "acc".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("acc".to_string())),
                    right: Box::new(P2IrExpr::Index {
                        target: Box::new(P2IrExpr::Local("arr".to_string())),
                        index: Box::new(P2IrExpr::Local("i".to_string())),
                    }),
                },
            },
            P2IrStmt::Assign {
                name: "i".to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            },
        ];
        let main_body = vec![
            P2IrStmt::Let {
                name: "arr".to_string(),
                value: P2IrExpr::Array {
                    elements: vec![],
                    capacity: Some(128),
                    capacity_expr: None,
                },
            },
            P2IrStmt::Let {
                name: "acc".to_string(),
                value: P2IrExpr::Const(0.0),
            },
            P2IrStmt::Let {
                name: "i".to_string(),
                value: P2IrExpr::Const(0.0),
            },
            P2IrStmt::While {
                condition: P2IrExpr::Binary {
                    op: P2IrBinaryOp::LessThan,
                    left: Box::new(P2IrExpr::Local("i".to_string())),
                    right: Box::new(P2IrExpr::Const(100.0)),
                },
                body,
                frame_scoped: false,
            },
            P2IrStmt::Return {
                value: P2IrExpr::Local("acc".to_string()),
            },
        ];
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "serial_iv_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: main_body,
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        assert!(
            llvm_ir.contains("serial_iv"),
            "serial induction variable should be carried as an i64 shadow:\n{llvm_ir}"
        );
        let per_access = llvm_ir.matches("array_index_i = fptoui").count();
        assert_eq!(
            per_access, 0,
            "arr[i] should index via the i64 counter shadow, no per-access fptoui; found {per_access}:\n{llvm_ir}"
        );
    }

    /// Build a single-entry IR whose struct-array `arr` is accessed once with
    /// the supplied `index` expression. Used to probe the SoA profitability
    /// filter: unit-stride (`Local`) access keeps SoA, a computed index demotes
    /// the array to AoS.
    fn struct_array_access_ir(index: P2IrExpr) -> P2ExecutableIr {
        let fields = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "soa_profitability_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "arr".to_string(),
                        value: P2IrExpr::StructArray {
                            fields: fields.clone(),
                            capacity: Some(256),
                            capacity_expr: None,
                        },
                    },
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    // c[idx] = a[idx] + b[idx]
                    P2IrStmt::AssignStructField {
                        target: P2IrExpr::Local("arr".to_string()),
                        index: index.clone(),
                        field: "c".to_string(),
                        fields: fields.clone(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::StructField {
                                target: Box::new(P2IrExpr::Local("arr".to_string())),
                                index: Box::new(index.clone()),
                                field: "a".to_string(),
                                fields: fields.clone(),
                            }),
                            right: Box::new(P2IrExpr::StructField {
                                target: Box::new(P2IrExpr::Local("arr".to_string())),
                                index: Box::new(index),
                                field: "b".to_string(),
                                fields: fields.clone(),
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        }
    }

    #[test]
    fn soa_profitability_keeps_unit_stride_streaming() {
        // saxpy shape: every access is `arr[i]`, a bare induction-variable index.
        // The column-stride packed load exists, so SoA stays eligible.
        let ir = struct_array_access_ir(P2IrExpr::Local("i".to_string()));
        let tables = collect_value_tables(&ir);
        let soa = tables.soa_locals.get("hylo_entry");
        assert!(
            soa.map_or(false, |set| set.contains("arr")),
            "unit-stride struct-array should remain SoA-eligible, got {soa:?}"
        );
    }

    #[test]
    fn soa_profitability_demotes_computed_index_access() {
        // zoo `stepCombat` shape: `arr[(i + 17) % n]` — a computed, non-unit-stride
        // index. A column-stride packed load cannot be formed from a gather, so
        // SoA is not profitable and the array must fall back to AoS.
        let computed = P2IrExpr::Binary {
            op: P2IrBinaryOp::Add,
            left: Box::new(P2IrExpr::Local("i".to_string())),
            right: Box::new(P2IrExpr::Const(17.0)),
        };
        let ir = struct_array_access_ir(computed);
        let tables = collect_value_tables(&ir);
        let soa = tables.soa_locals.get("hylo_entry");
        assert!(
            soa.map_or(true, |set| !set.contains("arr")),
            "computed-index struct-array should be demoted to AoS, got {soa:?}"
        );
    }

    /// Build a single-entry IR whose record-bound local `s = {x, y}` is used only
    /// by the trailing statements supplied — lets each scalarization test vary
    /// how `s` is consumed (field read, returned, passed to a call).
    fn record_local_ir(tail: Vec<P2IrStmt>) -> P2ExecutableIr {
        let mut body = vec![P2IrStmt::Let {
            name: "s".to_string(),
            value: P2IrExpr::Record {
                fields: vec![
                    P2IrRecordField {
                        name: "x".to_string(),
                        value: P2IrExpr::Const(2.0),
                    },
                    P2IrRecordField {
                        name: "y".to_string(),
                        value: P2IrExpr::Const(3.0),
                    },
                ],
                simd: None,
            },
        }];
        body.extend(tail);
        P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "scalarization_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body,
            },
        }
    }

    fn field_of(local: &str, field: &str) -> P2IrExpr {
        P2IrExpr::Field {
            target: Box::new(P2IrExpr::Local(local.to_string())),
            field: field.to_string(),
        }
    }

    #[test]
    fn scalarization_keeps_field_only_record() {
        // `s` is only ever read field-wise (`s.x`, `s.y`); its identity never
        // leaves the frame, so it is scalarizable.
        let ir = record_local_ir(vec![P2IrStmt::Return {
            value: P2IrExpr::Binary {
                op: P2IrBinaryOp::Add,
                left: Box::new(field_of("s", "x")),
                right: Box::new(field_of("s", "y")),
            },
        }]);
        let records = collect_non_escaping_records(&ir);
        let set = records.get("hylo_entry");
        assert!(
            set.map_or(false, |s| s.contains("s")),
            "field-only record should be scalarizable, got {set:?}"
        );
    }

    #[test]
    fn scalarization_rejects_returned_record() {
        // Returning `s` itself lets the record outlive the frame — not scalarizable.
        let ir = record_local_ir(vec![P2IrStmt::Return {
            value: P2IrExpr::Local("s".to_string()),
        }]);
        let records = collect_non_escaping_records(&ir);
        let set = records.get("hylo_entry");
        assert!(
            set.map_or(true, |s| !s.contains("s")),
            "returned record must not be scalarized, got {set:?}"
        );
    }

    #[test]
    fn scalarization_rejects_record_passed_to_call() {
        // Passing `s` to a callee may let it be retained ("callee retains
        // receiver") — its identity escapes, so it must stay a heap allocation.
        let ir = record_local_ir(vec![
            P2IrStmt::Call {
                callee: "sink".to_string(),
                args: vec![P2IrExpr::Local("s".to_string())],
            },
            P2IrStmt::Return {
                value: field_of("s", "x"),
            },
        ]);
        let records = collect_non_escaping_records(&ir);
        let set = records.get("hylo_entry");
        assert!(
            set.map_or(true, |s| !s.contains("s")),
            "record passed to a call must not be scalarized, got {set:?}"
        );
    }

    #[test]
    fn scalarized_record_emits_no_heap_alloc() {
        // A field-only record is scalarized: its fields become stack allocas, so
        // the arena record allocation (`record_alloc`) must not appear.
        let ir = record_local_ir(vec![P2IrStmt::Return {
            value: P2IrExpr::Binary {
                op: P2IrBinaryOp::Add,
                left: Box::new(field_of("s", "x")),
                right: Box::new(field_of("s", "y")),
            },
        }]);
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("record_alloc"),
            "scalarized record must not heap-allocate:\n{llvm_ir}"
        );
    }

    #[test]
    fn escaping_record_still_heap_allocs() {
        // The same record, but returned (escaping), must keep its heap allocation.
        let ir = record_local_ir(vec![P2IrStmt::Return {
            value: P2IrExpr::Local("s".to_string()),
        }]);
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("record_alloc"),
            "escaping record must still heap-allocate:\n{llvm_ir}"
        );
    }

    #[test]
    fn tou_int32_emits_fmod_for_correctness() {
        // ECMAScript ToUint32 requires `fmod` for out-of-range floats (|x| >= 2^63)
        // and for NaN/±Inf. The lowering emits a fast path (fptosi → mask, used
        // for |x| < 2^63) selected against a slow path (fmod-based reduction)
        // so the fmod call must appear in the unoptimised IR — LLVM may then
        // constant-fold or dead-code-eliminate it for compile-time-constant inputs.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "tou32".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::UnsignedRightShift,
                        left: Box::new(P2IrExpr::Const(123456.0)),
                        right: Box::new(P2IrExpr::Const(0.0)),
                    },
                }],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        // The slow path (fmod) must be present in the unoptimised IR so that
        // out-of-range runtime values are handled correctly.
        assert!(
            llvm_ir.contains("fmod"),
            "ToUint32 must emit fmod for out-of-range slow path:\n{llvm_ir}"
        );
    }

    #[test]
    fn tou_int32_avoids_poison_for_nan_inf_and_large_unsigned_shift() {
        // LLVM float-to-int of NaN, ±Inf, or out-of-range values is poison. The
        // native ToUint32 path must branch around unsafe conversions instead of
        // relying on select to hide the unchosen arm.
        let cases = [
            (f64::NAN, 0.0, 0),
            (f64::INFINITY, 0.0, 0),
            (f64::NEG_INFINITY, 0.0, 0),
            (1.0, f64::NAN, 1),
            (4_294_967_295.0, -31.1, 2_147_483_647),
            (4_294_967_295.0, 33.1, 2_147_483_647),
        ];
        for (index, (left, right, expected)) in cases.into_iter().enumerate() {
            let ir = P2ExecutableIr {
                schema_version: crate::CODEGEN_IR_VERSION,
                name: format!("tou32_poison_guard_{index}"),
                expected,
                functions: vec![],
                entry: P2IrFunction {
            span: None,
                    name: "hylo_entry".to_string(),
                    params: vec![],
                    body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::UnsignedRightShift,
                            left: Box::new(P2IrExpr::Const(left)),
                            right: Box::new(P2IrExpr::Const(right)),
                        },
                    }],
                },
            };
            let out_dir = std::env::temp_dir().join(format!("hylo-tou32-poison-guard-{index}"));
            let result = compile_and_run_inkwell_ir(&ir, &out_dir)
                .expect("ToUint32 poison guard compiles and runs");
            assert_eq!(result.result, expected, "case {index}");
        }
    }

    #[test]
    fn simd_record_lowers_to_packed_vector() {
        // A SIMD-marked record is lowered to a packed `<N x double>` vector, not a
        // heap record; component reads become `extractelement`.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "simd_vec".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "v".to_string(),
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
                                P2IrRecordField {
                                    name: "z".to_string(),
                                    value: P2IrExpr::Const(3.0),
                                },
                            ],
                            simd: Some(SimdMarking::Vector {
                                lanes: 3,
                                precision: SimdPrecision::F64,
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("v".to_string())),
                                field: "x".to_string(),
                            }),
                            right: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("v".to_string())),
                                field: "y".to_string(),
                            }),
                        },
                    },
                ],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("record_alloc"),
            "SIMD record must not heap-allocate:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("x double>"),
            "SIMD record must lower to a vector type:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("extractelement"),
            "SIMD component read must use extractelement:\n{llvm_ir}"
        );
    }

    #[test]
    fn simd_f32_record_lowers_to_packed_float_vector() {
        // An f32-precision SIMD record packs to `<N x float>` (the .4s NEON lane,
        // C8), not `<N x double>`. Field values arrive as f64 in the native IR, so
        // construction `fptrunc`s each lane to float on insert and a component read
        // `fpext`s the extracted float back to double, keeping the surrounding f64
        // arithmetic well-typed. The single per-store rounding is what the
        // Math.fround golden mirrors.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "simd_vec_f32".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "v".to_string(),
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
                                P2IrRecordField {
                                    name: "z".to_string(),
                                    value: P2IrExpr::Const(3.0),
                                },
                                P2IrRecordField {
                                    name: "w".to_string(),
                                    value: P2IrExpr::Const(4.0),
                                },
                            ],
                            simd: Some(SimdMarking::Vector {
                                lanes: 4,
                                precision: SimdPrecision::F32,
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("v".to_string())),
                                field: "x".to_string(),
                            }),
                            right: Box::new(P2IrExpr::Field {
                                target: Box::new(P2IrExpr::Local("v".to_string())),
                                field: "w".to_string(),
                            }),
                        },
                    },
                ],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            !llvm_ir.contains("record_alloc"),
            "f32 SIMD record must not heap-allocate:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("x float>"),
            "f32 SIMD record must lower to a `<N x float>` vector:\n{llvm_ir}"
        );
        assert!(
            !llvm_ir.contains("x double>"),
            "f32 SIMD record must not use a double vector:\n{llvm_ir}"
        );
        // The lanes are truncated to float on construction: here the f64 constants
        // are constant-folded to `float` operands of the store (LLVM folds
        // `fptrunc` of a constant), which is the truncation made observable. The
        // runtime `fptrunc` instruction is exercised by the f32 workload parity.
        assert!(
            llvm_ir.contains("store <4 x float>") && llvm_ir.contains("float 1.000000e+00"),
            "f32 lane construction must truncate values to float:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("fpext float") && llvm_ir.contains("to double"),
            "f32 component read must fpext the float lane back to double:\n{llvm_ir}"
        );
    }

    #[test]
    fn simd_f32_component_add_lowers_to_packed_vector_op() {
        // A component-wise vec4f add — every lane c.f = fround(a.f + b.f) over the
        // same two f32 simd operands — lowers to ONE `fadd <4 x float>` on the
        // loaded vectors, not four scalar f64 adds. Operands a and b are built from
        // params so they stay runtime values (constant operands would fold the add
        // away). This is the .4s packing the f64->f64 conversion sandwich blocked.
        let lane = |v: &str, f: &str| P2IrExpr::Field {
            target: Box::new(P2IrExpr::Local(v.to_string())),
            field: f.to_string(),
        };
        let names = ["x", "y", "z", "w"];
        let build = |src: &str, params: [&str; 4]| P2IrStmt::Let {
            name: src.to_string(),
            value: P2IrExpr::Record {
                fields: names
                    .iter()
                    .zip(params)
                    .map(|(n, p)| P2IrRecordField {
                        name: n.to_string(),
                        value: P2IrExpr::Local(p.to_string()),
                    })
                    .collect(),
                simd: Some(SimdMarking::Vector {
                    lanes: 4,
                    precision: SimdPrecision::F32,
                }),
            },
        };
        let c_fields = names
            .iter()
            .map(|n| P2IrRecordField {
                name: n.to_string(),
                value: P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::MathFround,
                    args: vec![P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(lane("a", n)),
                        right: Box::new(lane("b", n)),
                    }],
                },
            })
            .collect();
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "simd_packed".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "add4".to_string(),
                params: vec![
                    "ax".to_string(),
                    "ay".to_string(),
                    "az".to_string(),
                    "aw".to_string(),
                    "bx".to_string(),
                    "by".to_string(),
                    "bz".to_string(),
                    "bw".to_string(),
                ],
                body: vec![
                    build("a", ["ax", "ay", "az", "aw"]),
                    build("b", ["bx", "by", "bz", "bw"]),
                    P2IrStmt::Let {
                        name: "c".to_string(),
                        value: P2IrExpr::Record {
                            fields: c_fields,
                            simd: Some(SimdMarking::Vector {
                                lanes: 4,
                                precision: SimdPrecision::F32,
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: lane("c", "x"),
                    },
                ],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "add4".to_string(),
                        args: (0..8).map(|i| P2IrExpr::Const(i as f64)).collect(),
                    },
                }],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("fadd <4 x float>"),
            "component-wise vec4f add must lower to one packed <4 x float> fadd:\n{llvm_ir}"
        );
    }

    #[test]
    fn simd_f64_component_add_lowers_to_packed_vector_op() {
        // A component-wise Vector3 add over f64 SIMD records should lower to one
        // `<3 x double>` fadd. This is the real simd-vec3 workload shape; unlike
        // vec4f it has no Math.fround wrapper and no f32 constant exactness
        // obligation.
        let lane = |v: &str, f: &str| P2IrExpr::Field {
            target: Box::new(P2IrExpr::Local(v.to_string())),
            field: f.to_string(),
        };
        let names = ["x", "y", "z"];
        let build = |src: &str, params: [&str; 3]| P2IrStmt::Let {
            name: src.to_string(),
            value: P2IrExpr::Record {
                fields: names
                    .iter()
                    .zip(params)
                    .map(|(n, p)| P2IrRecordField {
                        name: n.to_string(),
                        value: P2IrExpr::Local(p.to_string()),
                    })
                    .collect(),
                simd: Some(SimdMarking::Vector {
                    lanes: 3,
                    precision: SimdPrecision::F64,
                }),
            },
        };
        let c_fields = names
            .iter()
            .map(|n| P2IrRecordField {
                name: n.to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(lane("a", n)),
                    right: Box::new(lane("b", n)),
                },
            })
            .collect();
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "simd_packed_f64".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "add3".to_string(),
                params: vec![
                    "ax".to_string(),
                    "ay".to_string(),
                    "az".to_string(),
                    "bx".to_string(),
                    "by".to_string(),
                    "bz".to_string(),
                ],
                body: vec![
                    build("a", ["ax", "ay", "az"]),
                    build("b", ["bx", "by", "bz"]),
                    P2IrStmt::Let {
                        name: "c".to_string(),
                        value: P2IrExpr::Record {
                            fields: c_fields,
                            simd: Some(SimdMarking::Vector {
                                lanes: 3,
                                precision: SimdPrecision::F64,
                            }),
                        },
                    },
                    P2IrStmt::Return {
                        value: lane("c", "x"),
                    },
                ],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "add3".to_string(),
                        args: (0..6).map(|i| P2IrExpr::Const(i as f64)).collect(),
                    },
                }],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("fadd <3 x double>"),
            "component-wise Vector3 add must lower to one packed <3 x double> fadd:\n{llvm_ir}"
        );
    }

    #[test]
    fn simd_vector_locals_in_loop_allocate_in_entry_block() {
        // The real simd-vec3 workload builds SIMD records inside nested loops.
        // Keep their packed vector slots as entry-block allocas so LLVM can
        // promote/reuse them instead of emitting a stack allocation in the hot
        // loop body.
        let lane = |v: &str, f: &str| P2IrExpr::Field {
            target: Box::new(P2IrExpr::Local(v.to_string())),
            field: f.to_string(),
        };
        let names = ["x", "y", "z"];
        let build = |src: &str, base: f64| P2IrStmt::Let {
            name: src.to_string(),
            value: P2IrExpr::Record {
                fields: names
                    .iter()
                    .enumerate()
                    .map(|(i, n)| P2IrRecordField {
                        name: n.to_string(),
                        value: P2IrExpr::Const(base + i as f64),
                    })
                    .collect(),
                simd: Some(SimdMarking::Vector {
                    lanes: 3,
                    precision: SimdPrecision::F64,
                }),
            },
        };
        let c_fields = names
            .iter()
            .map(|n| P2IrRecordField {
                name: n.to_string(),
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(lane("a", n)),
                    right: Box::new(lane("b", n)),
                },
            })
            .collect();
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "simd_loop_alloca".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "loop3".to_string(),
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
                            right: Box::new(P2IrExpr::Const(2.0)),
                        },
                        body: vec![
                            build("a", 1.0),
                            build("b", 10.0),
                            P2IrStmt::Let {
                                name: "c".to_string(),
                                value: P2IrExpr::Record {
                                    fields: c_fields,
                                    simd: Some(SimdMarking::Vector {
                                        lanes: 3,
                                        precision: SimdPrecision::F64,
                                    }),
                                },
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
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "loop3".to_string(),
                        args: vec![],
                    },
                }],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        let function_start = llvm_ir
            .find("define double @loop3(")
            .expect("loop3 function should be present");
        let function_text = &llvm_ir[function_start..];
        let entry_slice = function_text
            .split("while.condition")
            .next()
            .expect("entry slice should exist");
        assert!(
            entry_slice.matches("alloca <3 x double>").count() >= 3,
            "SIMD vector slots should be entry-block allocas:\n{llvm_ir}"
        );
    }

    #[test]
    fn math_fround_lowers_to_f32_round_trip() {
        // Math.fround rounds to nearest f32 with a single rounding: fptrunc the f64
        // to float, then fpext back to double. This is the precision primitive the
        // f32 SIMD golden uses. A non-constant argument (a param read) keeps LLVM
        // from constant-folding the round trip away.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "fround".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "round_one".to_string(),
                params: vec!["a".to_string()],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::MathFround,
                        args: vec![P2IrExpr::Local("a".to_string())],
                    },
                }],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "round_one".to_string(),
                        args: vec![P2IrExpr::Const(0.30000001192092896)],
                    },
                }],
            },
        };
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");
        assert!(
            llvm_ir.contains("fptrunc double") && llvm_ir.contains("to float"),
            "Math.fround must fptrunc the f64 to float:\n{llvm_ir}"
        );
        assert!(
            llvm_ir.contains("fpext float") && llvm_ir.contains("to double"),
            "Math.fround must fpext the float back to double:\n{llvm_ir}"
        );
    }

    #[test]
    fn frame_scoped_while_resets_arena_offset() {
        // Build a tiny IR: let i = 0; while i < 2 { let scratch = []; i = i + 1 }
        // The while is frame_scoped:true, so the backend must emit a store to
        // @hylo_native_arena_offset at the top of the while.condition block.
        // An otherwise identical ir with frame_scoped:false must NOT emit that restore.

        let make_ir = |frame_scoped: bool| P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "frame_scoped_test".to_string(),
            expected: 0,
            functions: vec![],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    // let i = 0
                    P2IrStmt::Let {
                        name: "i".to_string(),
                        value: P2IrExpr::Const(0.0),
                    },
                    // while i < 2 { let scratch = [capacity:16]; i = i + 1 }
                    P2IrStmt::While {
                        condition: P2IrExpr::Binary {
                            op: P2IrBinaryOp::LessThan,
                            left: Box::new(P2IrExpr::Local("i".to_string())),
                            right: Box::new(P2IrExpr::Const(2.0)),
                        },
                        body: vec![
                            P2IrStmt::Let {
                                name: "scratch".to_string(),
                                value: P2IrExpr::Array {
                                    elements: vec![],
                                    capacity: Some(16),
                                    capacity_expr: None,
                                },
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
                        frame_scoped,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("i".to_string()),
                    },
                ],
            },
        };

        let ir_scoped = make_ir(true);
        let ir_plain = make_ir(false);

        let llvm_scoped =
            lower_ir_to_module_text(&ir_scoped, &NativeCodegenOptions::default(), false)
                .expect("frame_scoped IR lowers");
        let llvm_plain =
            lower_ir_to_module_text(&ir_plain, &NativeCodegenOptions::default(), false)
                .expect("plain IR lowers");

        // frame_scoped must reference the arena offset global (for both the save load
        // and the restore store) and must contain "frame_arena_save".
        assert!(
            llvm_scoped.contains("@hylo_native_arena_offset"),
            "frame_scoped IR must reference @hylo_native_arena_offset:\n{llvm_scoped}"
        );
        assert!(
            llvm_scoped.contains("frame_arena_save"),
            "frame_scoped IR must contain the 'frame_arena_save' load:\n{llvm_scoped}"
        );

        // Count store i64 ... @hylo_native_arena_offset occurrences in each.
        // The frame_scoped version must have strictly more: the restore store in the
        // while.condition block is present only there.
        let count_offset_stores = |ir: &str| -> usize {
            // A store to a global in LLVM IR looks like: store i64 %x, ptr @hylo_native_arena_offset
            // or store i64 %x, i64* @hylo_native_arena_offset  (older LLVM text).
            // We look for the sequence "store i64" near "@hylo_native_arena_offset" on the same line.
            ir.lines()
                .filter(|line| {
                    line.contains("store i64") && line.contains("@hylo_native_arena_offset")
                })
                .count()
        };

        let scoped_stores = count_offset_stores(&llvm_scoped);
        let plain_stores = count_offset_stores(&llvm_plain);

        assert!(
            scoped_stores > plain_stores,
            "frame_scoped must have more stores to @hylo_native_arena_offset than plain \
             (scoped={scoped_stores}, plain={plain_stores}):\n\
             --- frame_scoped ---\n{llvm_scoped}\n--- plain ---\n{llvm_plain}"
        );
    }

    /// Regression test for the `(float_expr)|0` integer-scalar miscompile.
    ///
    /// Before the fix, `expr_int_width` returned `Some(32)` for any bitwise op
    /// without checking operands.  A variable bound to `(a + b)|0` where `a` and
    /// `b` are float-typed locals therefore entered `integer_scalars`, and the
    /// backend emitted integer addition on their `fptosi` values instead of
    /// `fptosi(float_a + float_b)`.  The two are NOT equivalent:
    ///   fptosi(3.5) + fptosi(2.5) = 3 + 2 = 5
    ///   fptosi(3.5 + 2.5) = fptosi(6.0) = 6
    ///
    /// The fix: require both operands to be integer-width-safe before a bitwise
    /// op can be treated as integer-carry.  This test asserts that the variable
    /// `add` — bound to `(a + b)|0` over float locals — does NOT get an i64
    /// shadow alloca, and instead the result is computed via `fptosi` of the
    /// float sum (the correct path).
    #[test]
    fn float_bitor_zero_is_not_integer_scalar() {
        // Reproduces the float-arithmetic probe pattern:
        //   let a = 1.5 * i   (float)
        //   let b = 0.5 * i   (float)
        //   let add = (a + b) | 0   <-- this must NOT be carried as i64
        //   return add
        //
        // The IR uses a non-constant `scale` param so LLVM cannot fold the floats
        // away at compile time.  `a` and `b` are float-typed: their `Mul` with a
        // fractional constant yields None from expr_int_width, so `a` and `b` are
        // excluded from integer_scalars.  `add = BitOr(Add(a,b), 0)` must also
        // be excluded because its left operand (Add(a,b)) returns None.
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "float_bitor_test".to_string(),
            expected: 0,
            functions: vec![P2IrFunction {
            span: None,
                name: "compute".to_string(),
                params: vec!["scale".to_string()],
                body: vec![
                    P2IrStmt::Let {
                        name: "a".to_string(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Mul,
                            left: Box::new(P2IrExpr::Local("scale".to_string())),
                            right: Box::new(P2IrExpr::Const(1.5)),
                        },
                    },
                    P2IrStmt::Let {
                        name: "b".to_string(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Mul,
                            left: Box::new(P2IrExpr::Local("scale".to_string())),
                            right: Box::new(P2IrExpr::Const(0.5)),
                        },
                    },
                    // add = (a + b) | 0  — must NOT be integer-scalar
                    P2IrStmt::Let {
                        name: "add".to_string(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::BitOr,
                            left: Box::new(P2IrExpr::Binary {
                                op: P2IrBinaryOp::Add,
                                left: Box::new(P2IrExpr::Local("a".to_string())),
                                right: Box::new(P2IrExpr::Local("b".to_string())),
                            }),
                            right: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("add".to_string()),
                    },
                ],
            }],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![P2IrStmt::Return {
                    value: P2IrExpr::Call {
                        callee: "compute".to_string(),
                        args: vec![P2IrExpr::Const(3.0)],
                    },
                }],
            },
        };

        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("LLVM IR emits");

        // `add` must NOT have an i64 shadow alloca.  If it did, we would see
        // `%add = alloca i64` in the IR for the `compute` function.  The correct
        // path keeps `add` as a float local (or elides the alloca entirely), and
        // the result crosses the bitwise-op boundary via `fptosi`.
        assert!(
            !llvm_ir.contains("%add = alloca i64"),
            "float `(a+b)|0` must not get an i64 shadow alloca (float-bitor miscompile regression):\n{llvm_ir}"
        );

        // The sum `a + b` must be computed as a float `fadd`, NOT as integer
        // `add` on fptosi'd operands.  With the bug present, the backend would
        // emit an integer add here; with the fix it emits fadd.
        assert!(
            llvm_ir.contains("fadd"),
            "float `a + b` inside `(a+b)|0` must be a float fadd, not integer add:\n{llvm_ir}"
        );
    }

    #[test]
    fn zig_missing_cache_object_retry_predicate_is_exact() {
        let missing_cache_object = "error: failed to open /tmp/hylo-out/.zig-cache/local/tmp/abc/fixture_zcu.o: FileNotFound";

        assert!(zig_link_failed_missing_cache_object(missing_cache_object));
        assert!(!zig_link_failed_missing_cache_object(
            "error: undefined symbol: _hylo_missing_runtime_symbol"
        ));
        assert!(!zig_link_failed_missing_cache_object(
            "error: failed to open /tmp/hylo-out/fixture_zcu.o: FileNotFound"
        ));
    }

    #[test]
    fn emits_shared_mutable_capture_cell_abi() {
        let ir = P2ExecutableIr {
            schema_version: crate::CODEGEN_IR_VERSION,
            name: "mutable_capture_abi".to_string(),
            expected: 0,
            functions: vec![
                P2IrFunction {
            span: None,
                    name: "inner".to_string(),
                    params: vec!["__hylo_environment".to_string(), "__this".to_string()],
                    body: vec![P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynEnvGet,
                            args: vec![
                                P2IrExpr::Local("__hylo_environment".to_string()),
                                P2IrExpr::Const(0.0),
                            ],
                        },
                    }],
                },
                P2IrFunction {
            span: None,
                    name: "outer".to_string(),
                    params: vec!["__hylo_environment".to_string(), "__this".to_string()],
                    body: vec![
                        P2IrStmt::Let {
                            name: "shared".to_string(),
                            value: P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynEnvCell,
                                args: vec![
                                    P2IrExpr::Local("__hylo_environment".to_string()),
                                    P2IrExpr::Const(0.0),
                                ],
                            },
                        },
                        P2IrStmt::Return {
                            value: P2IrExpr::ClosureVal {
                                name: "inner".to_string(),
                                arity: 0,
                                hylo_abi: true,
                                receiver: true,
                                captures: vec![P2IrClosureCapture::Cell(P2IrExpr::Local(
                                    "shared".to_string(),
                                ))],
                            },
                        },
                    ],
                },
            ],
            entry: P2IrFunction {
            span: None,
                name: "hylo_entry".to_string(),
                params: vec![],
                body: vec![
                    P2IrStmt::Let {
                        name: "initial".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynBoxNumber,
                            args: vec![P2IrExpr::Const(1.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "cell".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynCellCreate,
                            args: vec![P2IrExpr::Local("initial".to_string())],
                        },
                    },
                    P2IrStmt::Let {
                        name: "updated".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynCellSet,
                            args: vec![
                                P2IrExpr::Local("cell".to_string()),
                                P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynBoxNumber,
                                    args: vec![P2IrExpr::Const(2.0)],
                                },
                            ],
                        },
                    },
                    P2IrStmt::Let {
                        name: "read".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynCellGet,
                            args: vec![P2IrExpr::Local("cell".to_string())],
                        },
                    },
                    P2IrStmt::Let {
                        name: "closure".to_string(),
                        value: P2IrExpr::ClosureVal {
                            name: "outer".to_string(),
                            arity: 0,
                            hylo_abi: true,
                            receiver: true,
                            captures: vec![P2IrClosureCapture::Cell(P2IrExpr::Local(
                                "cell".to_string(),
                            ))],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            },
        };

        assert!(crate::value_lane::verify_value_lanes(&ir).is_empty());
        let llvm_ir = lower_ir_to_module_text(&ir, &NativeCodegenOptions::default(), false)
            .expect("mutable capture ABI lowers");
        assert!(llvm_ir.contains("@hylo_dyn_cell_create"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_cell_get"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_cell_set"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_env_cell"), "{llvm_ir}");
        assert!(llvm_ir.contains("@hylo_dyn_env_bind_cell"), "{llvm_ir}");
        assert!(
            llvm_ir.contains("call void @hylo_dyn_env_bind_cell"),
            "{llvm_ir}"
        );
    }
}
