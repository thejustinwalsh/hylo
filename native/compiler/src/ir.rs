use std::collections::HashSet;
use std::fmt;

use crate::facts::{
    CandidateStatus, P2_FACTS_SCHEMA_VERSION, P2CandidateFact, P2FactExport, P2FactKind,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeFactKind {
    AggregateScalarization,
    CallInline,
    Cleanup,
    Loop,
    ObjectShape,
    Reuse,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NativeCandidateStatus {
    Applied,
    Skipped,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SiteSpan {
    pub file_name: String,
    pub start: u32,
    pub end: u32,
    pub line: u32,
    pub column: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeCandidate {
    pub id: String,
    pub kind: NativeFactKind,
    pub optimization: String,
    pub status: NativeCandidateStatus,
    pub round: u32,
    pub module_id: Option<String>,
    pub origin_chain: Vec<String>,
    pub site: SiteSpan,
    pub proof_stage_count: usize,
    pub failed_stage: Option<String>,
    pub blocking_predicate: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeModule {
    pub id: String,
    pub rounds: Vec<u32>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativePlan {
    pub schema_version: String,
    pub modules: Vec<NativeModule>,
    pub candidates: Vec<NativeCandidate>,
    pub applied: u32,
    pub skipped: u32,
}

impl NativePlan {
    pub fn summary(&self) -> String {
        format!(
            "native-plan schema={} modules={} candidates={} applied={} skipped={}",
            self.schema_version,
            self.modules.len(),
            self.candidates.len(),
            self.applied,
            self.skipped,
        )
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FactLoweringError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    TotalsMismatch {
        declared_candidates: u32,
        actual_candidates: u32,
        declared_applied: u32,
        actual_applied: u32,
        declared_skipped: u32,
        actual_skipped: u32,
    },
    CandidateRoundMissing {
        candidate_id: String,
        round: u32,
    },
    CandidateModuleMissing {
        candidate_id: String,
        module_id: String,
    },
    CandidateProofMissing {
        candidate_id: String,
    },
    SkippedCandidateBlockerMissing {
        candidate_id: String,
    },
}

impl fmt::Display for FactLoweringError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported P2 fact schema `{found}`, expected `{expected}`"
                )
            }
            Self::TotalsMismatch {
                declared_candidates,
                actual_candidates,
                declared_applied,
                actual_applied,
                declared_skipped,
                actual_skipped,
            } => write!(
                f,
                "P2 fact totals mismatch: candidates {declared_candidates}/{actual_candidates}, applied {declared_applied}/{actual_applied}, skipped {declared_skipped}/{actual_skipped}",
            ),
            Self::CandidateRoundMissing {
                candidate_id,
                round,
            } => write!(
                f,
                "candidate `{candidate_id}` references missing round {round}"
            ),
            Self::CandidateModuleMissing {
                candidate_id,
                module_id,
            } => write!(
                f,
                "candidate `{candidate_id}` references missing module `{module_id}`",
            ),
            Self::CandidateProofMissing { candidate_id } => {
                write!(f, "candidate `{candidate_id}` has no proof stages")
            }
            Self::SkippedCandidateBlockerMissing { candidate_id } => write!(
                f,
                "skipped candidate `{candidate_id}` has no blocking predicate",
            ),
        }
    }
}

pub fn lower_p2_facts(facts: &P2FactExport) -> Result<NativePlan, Vec<FactLoweringError>> {
    let errors = validate_facts(facts);
    if !errors.is_empty() {
        return Err(errors);
    }

    let modules = collect_modules(facts);
    let candidates = facts.candidates.iter().map(lower_candidate).collect();

    Ok(NativePlan {
        schema_version: facts.schema_version.clone(),
        modules,
        candidates,
        applied: facts.totals.applied,
        skipped: facts.totals.skipped,
    })
}

fn validate_facts(facts: &P2FactExport) -> Vec<FactLoweringError> {
    let mut errors = Vec::new();
    if facts.schema_version != P2_FACTS_SCHEMA_VERSION {
        errors.push(FactLoweringError::UnsupportedSchema {
            found: facts.schema_version.clone(),
            expected: P2_FACTS_SCHEMA_VERSION,
        });
    }

    let actual_candidates = facts.candidates.len() as u32;
    let actual_applied = facts
        .candidates
        .iter()
        .filter(|candidate| candidate.status == CandidateStatus::Applied)
        .count() as u32;
    let actual_skipped = facts
        .candidates
        .iter()
        .filter(|candidate| candidate.status == CandidateStatus::Skipped)
        .count() as u32;
    if facts.totals.candidates != actual_candidates
        || facts.totals.applied != actual_applied
        || facts.totals.skipped != actual_skipped
    {
        errors.push(FactLoweringError::TotalsMismatch {
            declared_candidates: facts.totals.candidates,
            actual_candidates,
            declared_applied: facts.totals.applied,
            actual_applied,
            declared_skipped: facts.totals.skipped,
            actual_skipped,
        });
    }

    let rounds: HashSet<u32> = facts.rounds.iter().map(|round| round.round).collect();
    let modules: HashSet<&str> = facts
        .rounds
        .iter()
        .flat_map(|round| round.module_graph.modules.iter().map(String::as_str))
        .collect();

    for candidate in &facts.candidates {
        if !rounds.contains(&candidate.round) {
            errors.push(FactLoweringError::CandidateRoundMissing {
                candidate_id: candidate.candidate_id.clone(),
                round: candidate.round,
            });
        }
        if let Some(module_id) = &candidate.module_id {
            if !modules.contains(module_id.as_str()) {
                errors.push(FactLoweringError::CandidateModuleMissing {
                    candidate_id: candidate.candidate_id.clone(),
                    module_id: module_id.clone(),
                });
            }
        }
        if candidate.proof_stages.is_empty() {
            errors.push(FactLoweringError::CandidateProofMissing {
                candidate_id: candidate.candidate_id.clone(),
            });
        }
        if candidate.status == CandidateStatus::Skipped && candidate.blocking_predicate.is_none() {
            errors.push(FactLoweringError::SkippedCandidateBlockerMissing {
                candidate_id: candidate.candidate_id.clone(),
            });
        }
    }

    errors
}

fn collect_modules(facts: &P2FactExport) -> Vec<NativeModule> {
    let mut modules: Vec<NativeModule> = Vec::new();
    for round in &facts.rounds {
        for module_id in &round.module_graph.modules {
            match modules.iter_mut().find(|module| module.id == *module_id) {
                Some(module) => module.rounds.push(round.round),
                None => modules.push(NativeModule {
                    id: module_id.clone(),
                    rounds: vec![round.round],
                }),
            }
        }
    }
    modules.sort_by(|a, b| a.id.cmp(&b.id));
    for module in &mut modules {
        module.rounds.sort_unstable();
        module.rounds.dedup();
    }
    modules
}

fn lower_candidate(candidate: &P2CandidateFact) -> NativeCandidate {
    NativeCandidate {
        id: candidate.candidate_id.clone(),
        kind: lower_kind(candidate.kind),
        optimization: candidate.optimization.clone(),
        status: lower_status(candidate.status),
        round: candidate.round,
        module_id: candidate.module_id.clone(),
        origin_chain: candidate.origin_chain.clone(),
        site: SiteSpan {
            file_name: candidate.site.file_name.clone(),
            start: candidate.site.pos,
            end: candidate.site.end,
            line: candidate.site.line,
            column: candidate.site.column,
        },
        proof_stage_count: candidate.proof_stages.len(),
        failed_stage: candidate
            .proof_stages
            .iter()
            .find(|stage| stage.result == crate::facts::ProofStageResult::Fail)
            .map(|stage| stage.stage.clone()),
        blocking_predicate: candidate.blocking_predicate.clone(),
    }
}

fn lower_kind(kind: P2FactKind) -> NativeFactKind {
    match kind {
        P2FactKind::AggregateScalarization => NativeFactKind::AggregateScalarization,
        P2FactKind::CallInline => NativeFactKind::CallInline,
        P2FactKind::Cleanup => NativeFactKind::Cleanup,
        P2FactKind::Loop => NativeFactKind::Loop,
        P2FactKind::ObjectShape => NativeFactKind::ObjectShape,
        P2FactKind::Reuse => NativeFactKind::Reuse,
        P2FactKind::Unknown => NativeFactKind::Unknown,
    }
}

fn lower_status(status: CandidateStatus) -> NativeCandidateStatus {
    match status {
        CandidateStatus::Applied => NativeCandidateStatus::Applied,
        CandidateStatus::Skipped => NativeCandidateStatus::Skipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facts::{
        CandidateStatus, ModuleGraph, ModuleGraphEdge, P2CandidateFact, P2FactExport, P2FactKind,
        P2FactTotals, P2RoundFact, ProofStage, ProofStageResult, SourceSite, TransformRoundTiming,
        TransformTiming, parse_p2_facts_json,
    };

    #[test]
    fn lowers_valid_p2_facts_to_native_plan() {
        let facts = fixture();

        let plan = lower_p2_facts(&facts).expect("valid fact packet lowers");

        assert_eq!(plan.schema_version, P2_FACTS_SCHEMA_VERSION);
        assert_eq!(
            plan.modules,
            vec![NativeModule {
                id: "src/app.ts".to_string(),
                rounds: vec![1],
            }],
        );
        assert_eq!(plan.applied, 1);
        assert_eq!(plan.skipped, 1);
        assert_eq!(plan.candidates.len(), 2);
        assert_eq!(plan.candidates[0].kind, NativeFactKind::CallInline);
        assert_eq!(plan.candidates[0].status, NativeCandidateStatus::Applied);
        assert_eq!(plan.candidates[0].proof_stage_count, 1);
        assert_eq!(
            plan.candidates[1].kind,
            NativeFactKind::AggregateScalarization
        );
        assert_eq!(
            plan.candidates[1].failed_stage.as_deref(),
            Some("escape-summary"),
        );
        assert_eq!(
            plan.candidates[1].blocking_predicate.as_deref(),
            Some("callee retains receiver"),
        );
    }

    #[test]
    fn native_plan_summary_is_stable() {
        let plan = lower_p2_facts(&fixture()).expect("valid fact packet lowers");

        assert_eq!(
            plan.summary(),
            "native-plan schema=hylo.p2-facts.v1 modules=1 candidates=2 applied=1 skipped=1",
        );
    }

    #[test]
    fn rejects_schema_drift_and_missing_proof_contract() {
        let mut facts = fixture();
        facts.schema_version = "hylo.p2-facts.v2".to_string();
        facts.totals.candidates = 3;
        facts.candidates[0].round = 99;
        facts.candidates[0].module_id = Some("missing.ts".to_string());
        facts.candidates[0].proof_stages.clear();
        facts.candidates[1].blocking_predicate = None;

        let errors = lower_p2_facts(&facts).expect_err("invalid fact packet is rejected");

        assert!(
            errors
                .iter()
                .any(|error| matches!(error, FactLoweringError::UnsupportedSchema { .. },))
        );
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, FactLoweringError::TotalsMismatch { .. },))
        );
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, FactLoweringError::CandidateRoundMissing { .. },))
        );
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, FactLoweringError::CandidateModuleMissing { .. },))
        );
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, FactLoweringError::CandidateProofMissing { .. },))
        );
        assert!(errors.iter().any(|error| matches!(
            error,
            FactLoweringError::SkippedCandidateBlockerMissing { .. },
        )));
    }

    #[test]
    fn parses_serialized_p1_fact_export_and_lowers_it() {
        let facts = parse_p2_facts_json(
            r#"{
              "schemaVersion": "hylo.p2-facts.v1",
              "rounds": [{
                "round": 1,
                "moduleGraph": {
                  "root": "src/app.ts",
                  "modules": ["src/app.ts"],
                  "edges": []
                },
                "timing": {
                  "round": 1,
                  "oracleMs": 1,
                  "lowerMs": 2,
                  "emitMs": 3,
                  "totalMs": 6,
                  "decisions": 1,
                  "applied": 1,
                  "skipped": 0
                }
              }],
              "totals": { "candidates": 1, "applied": 1, "skipped": 0 },
              "timings": {
                "totalMs": 6,
                "rounds": [{
                  "round": 1,
                  "oracleMs": 1,
                  "lowerMs": 2,
                  "emitMs": 3,
                  "totalMs": 6,
                  "decisions": 1,
                  "applied": 1,
                  "skipped": 0
                }]
              },
              "candidates": [{
                "candidateId": "shape-stabilization:src/app.ts:8",
                "kind": "object-shape",
                "optimization": "shape-stabilization",
                "status": "applied",
                "site": {
                  "fileName": "src/app.ts",
                  "pos": 8,
                  "end": 12,
                  "line": 1,
                  "column": 8,
                  "scopePath": ["make"]
                },
                "reason": "static fields assigned before escape",
                "round": 1,
                "moduleId": "src/app.ts",
                "originChain": ["src/app.ts"],
                "proofStages": [{
                  "stage": "field-state",
                  "result": "pass",
                  "detail": "all static fields known"
                }]
              }]
            }"#,
        )
        .expect("JSON fact packet parses");

        let plan = lower_p2_facts(&facts).expect("parsed fact packet lowers");

        assert_eq!(plan.candidates.len(), 1);
        assert_eq!(plan.candidates[0].kind, NativeFactKind::ObjectShape);
        assert_eq!(plan.candidates[0].site.start, 8);
    }

    fn fixture() -> P2FactExport {
        let timing = TransformRoundTiming {
            round: 1,
            oracle_ms: 1.0,
            lower_ms: 2.0,
            emit_ms: 3.0,
            total_ms: 6.0,
            decisions: 2,
            applied: 1,
            skipped: 1,
        };
        P2FactExport {
            schema_version: P2_FACTS_SCHEMA_VERSION.to_string(),
            rounds: vec![P2RoundFact {
                round: 1,
                module_graph: ModuleGraph {
                    root: "src/app.ts".to_string(),
                    modules: vec!["src/app.ts".to_string()],
                    edges: vec![ModuleGraphEdge {
                        from: "src/app.ts".to_string(),
                        specifier: "./math".to_string(),
                        to: None,
                    }],
                },
                timing,
            }],
            totals: P2FactTotals {
                candidates: 2,
                applied: 1,
                skipped: 1,
            },
            timings: TransformTiming {
                total_ms: 6.0,
                rounds: vec![timing],
            },
            candidates: vec![
                P2CandidateFact {
                    candidate_id: "inline:src/app.ts:12".to_string(),
                    kind: P2FactKind::CallInline,
                    optimization: "inline".to_string(),
                    status: CandidateStatus::Applied,
                    site: site(),
                    reason: "pure single-return helper".to_string(),
                    round: 1,
                    module_id: Some("src/app.ts".to_string()),
                    origin_chain: vec!["src/app.ts".to_string()],
                    proof_stages: vec![ProofStage {
                        stage: "local-purity".to_string(),
                        result: ProofStageResult::Pass,
                        detail: "callee is pure".to_string(),
                    }],
                    blocking_predicate: None,
                },
                P2CandidateFact {
                    candidate_id: "scratch-elision:src/app.ts:40".to_string(),
                    kind: P2FactKind::AggregateScalarization,
                    optimization: "scratch-elision".to_string(),
                    status: CandidateStatus::Skipped,
                    site: site(),
                    reason: "callee retains receiver".to_string(),
                    round: 1,
                    module_id: Some("src/app.ts".to_string()),
                    origin_chain: vec!["src/app.ts".to_string()],
                    proof_stages: vec![ProofStage {
                        stage: "escape-summary".to_string(),
                        result: ProofStageResult::Fail,
                        detail: "callee retains receiver".to_string(),
                    }],
                    blocking_predicate: Some("callee retains receiver".to_string()),
                },
            ],
        }
    }

    fn site() -> SourceSite {
        SourceSite {
            file_name: "src/app.ts".to_string(),
            pos: 12,
            end: 18,
            line: 2,
            column: 4,
            scope_path: vec!["tick".to_string()],
        }
    }
}
