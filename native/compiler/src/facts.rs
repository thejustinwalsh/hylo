use std::fmt;

use serde::Deserialize;

pub const P2_FACTS_SCHEMA_VERSION: &str = "hylo.p2-facts.v1";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum P2FactKind {
    #[serde(rename = "aggregate-scalarization")]
    AggregateScalarization,
    #[serde(rename = "call-inline")]
    CallInline,
    #[serde(rename = "cleanup")]
    Cleanup,
    #[serde(rename = "loop")]
    Loop,
    #[serde(rename = "object-shape")]
    ObjectShape,
    #[serde(rename = "reuse")]
    Reuse,
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CandidateStatus {
    Applied,
    Skipped,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum ProofStageResult {
    #[serde(rename = "pass")]
    Pass,
    #[serde(rename = "fail")]
    Fail,
    #[serde(rename = "n/a")]
    NotApplicable,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProofStage {
    pub stage: String,
    pub result: ProofStageResult,
    pub detail: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceSite {
    #[serde(rename = "fileName")]
    pub file_name: String,
    pub pos: u32,
    pub end: u32,
    pub line: u32,
    pub column: u32,
    pub scope_path: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleGraphEdge {
    pub from: String,
    pub specifier: String,
    pub to: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModuleGraph {
    pub root: String,
    pub modules: Vec<String>,
    pub edges: Vec<ModuleGraphEdge>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransformRoundTiming {
    pub round: u32,
    pub oracle_ms: f64,
    pub lower_ms: f64,
    pub emit_ms: f64,
    pub total_ms: f64,
    pub decisions: u32,
    pub applied: u32,
    pub skipped: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransformTiming {
    pub total_ms: f64,
    pub rounds: Vec<TransformRoundTiming>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P2RoundFact {
    pub round: u32,
    pub module_graph: ModuleGraph,
    pub timing: TransformRoundTiming,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P2CandidateFact {
    pub candidate_id: String,
    pub kind: P2FactKind,
    pub optimization: String,
    pub status: CandidateStatus,
    pub site: SourceSite,
    pub reason: String,
    pub round: u32,
    pub module_id: Option<String>,
    pub origin_chain: Vec<String>,
    pub proof_stages: Vec<ProofStage>,
    pub blocking_predicate: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P2FactTotals {
    pub candidates: u32,
    pub applied: u32,
    pub skipped: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct P2FactExport {
    pub schema_version: String,
    pub rounds: Vec<P2RoundFact>,
    pub totals: P2FactTotals,
    pub timings: TransformTiming,
    pub candidates: Vec<P2CandidateFact>,
}

#[derive(Debug)]
pub struct FactJsonError {
    source: serde_json::Error,
}

impl FactJsonError {
    pub fn source(&self) -> &serde_json::Error {
        &self.source
    }
}

impl fmt::Display for FactJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse P2 fact JSON: {}", self.source)
    }
}

impl std::error::Error for FactJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

pub fn parse_p2_facts_json(input: &str) -> Result<P2FactExport, FactJsonError> {
    serde_json::from_str(input).map_err(|source| FactJsonError { source })
}
