pub mod angle_surface;
pub mod codegen_ir;
pub mod facts;
pub mod graph;
pub mod host_abi;
pub mod host_call_trace;
pub mod inkwell_backend;
pub mod ir;
pub mod native_exec;
pub mod frontend_program;
pub mod preset;
pub mod runtime_requirements;
pub mod value_lane;

pub use angle_surface::{
    ANGLE_WEBGL2_SURFACE_SCHEMA_VERSION, AngleMethod, AngleSurfaceSnapshot,
    AngleSurfaceValidationError, parse_angle_surface_json, validate_angle_surface,
};
pub use codegen_ir::{
    CODEGEN_IR_MAX_LOOP_STEPS, CODEGEN_IR_VERSION, P2ExecutableIr, P2IrBinaryOp,
    P2IrExpr, P2IrFunction, P2IrMetrics, P2IrStmt, P2IrValidationError, eval_executable_ir,
    validate_executable_ir,
};
pub use facts::{
    CandidateStatus, FactJsonError, ModuleGraph, ModuleGraphEdge, P2_FACTS_SCHEMA_VERSION,
    P2CandidateFact, P2FactExport, P2FactKind, P2RoundFact, ProofStage, ProofStageResult,
    SourceSite, TransformRoundTiming, TransformTiming, parse_p2_facts_json,
};
pub use graph::{
    CLOSED_GRAPH_SCHEMA_VERSION, ClosedGraph, ClosedGraphJsonError, GraphClassification,
    GraphValidationError, parse_closed_graph_json, validate_closed_graph,
};
pub use host_abi::{
    HOST_ABI_SCHEMA_VERSION, HostAbiJsonError, HostAbiManifest, HostAbiValidationError,
    parse_host_abi_json, validate_host_abi,
};
pub use host_call_trace::{
    HOST_CALL_TRACE_SCHEMA_VERSION, HostCallTraceSnapshot, HostCallTraceValidationError,
    parse_host_call_trace_json, validate_host_call_trace,
};
pub use inkwell_backend::{
    InkwellBackendError, InkwellBuildResult, InkwellRunResult, NativeCodegenConfig, NativeCodegenMode,
    NativeCodegenOptions, compile_and_run_inkwell_ir, compile_and_run_inkwell_ir_with_options,
    compile_inkwell_ir_with_options, emit_llvm_ir_text, emit_llvm_ir_text_with_options, emit_object_file,
    emit_object_file_with_options, inkwell_backend_summary, inkwell_codegen_summary,
    inkwell_layout_summary,
};
pub use ir::{
    FactLoweringError, NativeCandidate, NativeCandidateStatus, NativeFactKind, NativeModule,
    NativePlan, SiteSpan, lower_p2_facts,
};
pub use native_exec::{
    NATIVE_EXEC_SCHEMA_VERSION, NativeExecFixture, NativeExecJsonError, NativeExecResult,
    NativeExecRunError, NativeExecValidationError, compile_and_run_native_exec,
    emit_c_scaffold_from_ir, lower_native_exec_to_ir, parse_native_exec_json, validate_native_exec,
};
pub use frontend_program::{
    FRONTEND_PROGRAM_SCHEMA_VERSION, P1ExecutableExport, P1ExecutableJsonError,
    P1ExecutableValidationError, lower_p1_executable_to_ir, parse_p1_executable_json,
    validate_p1_executable,
};
pub use preset::{
    RUNTIME_PRESET_SCHEMA_VERSION, RuntimePresetJsonError, RuntimePresetReport,
    RuntimePresetStatus, RuntimePresetValidationError, parse_runtime_preset_json,
    validate_runtime_preset,
};
pub use runtime_requirements::{
    REQUIRED_RUNTIME_REQUIREMENTS, RUNTIME_SUBSET_REQUIREMENTS_SCHEMA_VERSION, RuntimeRequirement,
    RuntimeRequirementStatus, RuntimeSubsetRequirements, RuntimeSubsetRequirementsValidationError,
    parse_runtime_subset_requirements_json, validate_runtime_subset_requirements,
};
pub use value_lane::{ValueLane, ValueLaneError, verify_value_lanes};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompilerLanguage {
    Rust,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HostShimLanguage {
    Zig,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct P2Architecture {
    pub compiler: CompilerLanguage,
    pub host_shim: HostShimLanguage,
    pub targets_browser_wintercg_surface: bool,
}

pub const ARCHITECTURE: P2Architecture = P2Architecture {
    compiler: CompilerLanguage::Rust,
    host_shim: HostShimLanguage::Zig,
    targets_browser_wintercg_surface: true,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HostFeature {
    WinterTcMinimumCommonApi,
    BunInterop,
    UBrowserInterop,
    Sdl,
    SdlImage,
    Windowing,
    Fullscreen,
    VSync,
    Canvas,
    Image,
    Angle,
    WebGl,
    Audio,
    Gamepad,
    Input,
    LocalUrlStorage,
    AssetLoading,
    Worker,
    Wasm,
    Fetch,
    Xhr,
    WebSocket,
    HttpClient,
}

pub const REQUIRED_HOST_FEATURES: &[HostFeature] = &[
    HostFeature::WinterTcMinimumCommonApi,
    HostFeature::BunInterop,
    HostFeature::UBrowserInterop,
    HostFeature::Sdl,
    HostFeature::SdlImage,
    HostFeature::Windowing,
    HostFeature::Fullscreen,
    HostFeature::VSync,
    HostFeature::Canvas,
    HostFeature::Image,
    HostFeature::Angle,
    HostFeature::WebGl,
    HostFeature::Audio,
    HostFeature::Gamepad,
    HostFeature::Input,
    HostFeature::LocalUrlStorage,
    HostFeature::AssetLoading,
    HostFeature::Worker,
    HostFeature::Wasm,
    HostFeature::Fetch,
    HostFeature::Xhr,
    HostFeature::WebSocket,
    HostFeature::HttpClient,
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EcmaScriptColumn {
    TypeScriptTargetAndLib,
    HermesJs,
    HermesTypedStatic,
    BunAndUBrowser,
    ZigHostAbi,
}

pub const ECMASCRIPT_SUPPORT_MATRIX_COLUMNS: &[EcmaScriptColumn] = &[
    EcmaScriptColumn::TypeScriptTargetAndLib,
    EcmaScriptColumn::HermesJs,
    EcmaScriptColumn::HermesTypedStatic,
    EcmaScriptColumn::BunAndUBrowser,
    EcmaScriptColumn::ZigHostAbi,
];

pub fn spike_contract_summary() -> String {
    format!(
        "P2 spike: compiler={:?}; host_shim={:?}; browser_wintercg_surface={}; required_host_features={}; es_matrix_columns={}",
        ARCHITECTURE.compiler,
        ARCHITECTURE.host_shim,
        ARCHITECTURE.targets_browser_wintercg_surface,
        REQUIRED_HOST_FEATURES.len(),
        ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.len(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn architecture_is_rust_compiler_plus_zig_host_shim() {
        assert_eq!(ARCHITECTURE.compiler, CompilerLanguage::Rust);
        assert_eq!(ARCHITECTURE.host_shim, HostShimLanguage::Zig);
        assert!(ARCHITECTURE.targets_browser_wintercg_surface);
    }

    #[test]
    fn v0_host_surface_includes_required_networking() {
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Fetch));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::WebSocket));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::HttpClient));
    }

    #[test]
    fn v0_host_surface_includes_app_shell_features() {
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Windowing));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Fullscreen));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::VSync));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Audio));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Gamepad));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::Input));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::LocalUrlStorage));
        assert!(REQUIRED_HOST_FEATURES.contains(&HostFeature::AssetLoading));
    }

    #[test]
    fn support_matrix_tracks_typescript_hermes_and_host_abi() {
        assert!(
            ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.contains(&EcmaScriptColumn::TypeScriptTargetAndLib)
        );
        assert!(ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.contains(&EcmaScriptColumn::HermesJs));
        assert!(ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.contains(&EcmaScriptColumn::HermesTypedStatic));
        assert!(ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.contains(&EcmaScriptColumn::BunAndUBrowser));
        assert!(ECMASCRIPT_SUPPORT_MATRIX_COLUMNS.contains(&EcmaScriptColumn::ZigHostAbi));
    }
}
