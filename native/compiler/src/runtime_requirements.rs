use std::{collections::HashSet, fmt};

use serde::Deserialize;

pub const RUNTIME_SUBSET_REQUIREMENTS_SCHEMA_VERSION: &str = "hylo.runtime-subset-requirements.v0";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRequirement {
    pub id: String,
    pub status: RuntimeRequirementStatus,
    #[serde(default)]
    pub evidence: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum RuntimeRequirementStatus {
    #[serde(rename = "runtime-subset")]
    RuntimeSubset,
    #[serde(rename = "fallback-policy")]
    FallbackPolicy,
    #[serde(rename = "unsupported")]
    Unsupported,
}

impl RuntimeRequirementStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RuntimeSubset => "runtime-subset",
            Self::FallbackPolicy => "fallback-policy",
            Self::Unsupported => "unsupported",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSubsetRequirements {
    pub schema_version: String,
    pub source_reference: String,
    pub requirements: Vec<RuntimeRequirement>,
}

impl RuntimeSubsetRequirements {
    pub fn summary(&self) -> String {
        let runtime_subset = self
            .requirements
            .iter()
            .filter(|entry| entry.status == RuntimeRequirementStatus::RuntimeSubset)
            .count();
        format!(
            "runtime-subset-requirements schema={} groups={} runtime_subset={}",
            self.schema_version,
            self.requirements.len(),
            runtime_subset,
        )
    }
}

#[derive(Debug)]
pub struct RuntimeSubsetRequirementsJsonError {
    source: serde_json::Error,
}

impl fmt::Display for RuntimeSubsetRequirementsJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "failed to parse runtime-subset requirements JSON: {}",
            self.source
        )
    }
}

impl std::error::Error for RuntimeSubsetRequirementsJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RuntimeSubsetRequirementsValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    DuplicateRequirement {
        id: String,
    },
    MissingRequirement {
        id: &'static str,
    },
    RequirementWithoutEvidence {
        id: String,
    },
    MissingSourceReference,
}

impl fmt::Display for RuntimeSubsetRequirementsValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported runtime-subset requirements schema `{found}`, expected `{expected}`"
                )
            }
            Self::DuplicateRequirement { id } => {
                write!(f, "runtime-subset requirements has duplicate group `{id}`")
            }
            Self::MissingRequirement { id } => {
                write!(
                    f,
                    "runtime-subset requirements missing required group `{id}`"
                )
            }
            Self::RequirementWithoutEvidence { id } => {
                write!(
                    f,
                    "runtime-subset requirement `{id}` is missing its required evidence"
                )
            }
            Self::MissingSourceReference => {
                write!(f, "runtime-subset requirements require a source reference")
            }
        }
    }
}

pub fn parse_runtime_subset_requirements_json(
    input: &str,
) -> Result<RuntimeSubsetRequirements, RuntimeSubsetRequirementsJsonError> {
    serde_json::from_str(input).map_err(|source| RuntimeSubsetRequirementsJsonError { source })
}

pub const REQUIRED_RUNTIME_REQUIREMENTS: &[&str] = &[
    "js-value-residue",
    "react-r3f-scheduler",
    "promises-microtasks-timers",
    "typed-arrays-buffers",
    "workers-wasm",
    "host-calls",
    "dynamic-fallback-policy",
];

pub fn validate_runtime_subset_requirements(
    requirements: &RuntimeSubsetRequirements,
) -> Result<(), Vec<RuntimeSubsetRequirementsValidationError>> {
    let mut errors = Vec::new();
    if requirements.schema_version != RUNTIME_SUBSET_REQUIREMENTS_SCHEMA_VERSION {
        errors.push(
            RuntimeSubsetRequirementsValidationError::UnsupportedSchema {
                found: requirements.schema_version.clone(),
                expected: RUNTIME_SUBSET_REQUIREMENTS_SCHEMA_VERSION,
            },
        );
    }

    if requirements.source_reference.trim().is_empty() {
        errors.push(RuntimeSubsetRequirementsValidationError::MissingSourceReference);
    }

    let mut seen_ids = HashSet::new();
    for requirement in &requirements.requirements {
        if !seen_ids.insert(requirement.id.as_str()) {
            errors.push(
                RuntimeSubsetRequirementsValidationError::DuplicateRequirement {
                    id: requirement.id.clone(),
                },
            );
        }
        if requirement.evidence.trim().is_empty() {
            errors.push(
                RuntimeSubsetRequirementsValidationError::RequirementWithoutEvidence {
                    id: requirement.id.clone(),
                },
            );
        }
    }

    for required_id in REQUIRED_RUNTIME_REQUIREMENTS {
        if !requirements
            .requirements
            .iter()
            .any(|requirement| requirement.id == *required_id)
        {
            errors.push(
                RuntimeSubsetRequirementsValidationError::MissingRequirement { id: required_id },
            );
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_runtime_subset_requirements_fixture() {
        let report = parse_runtime_subset_requirements_json(include_str!(
            "../testdata/runtime-subset-requirements.v0.json"
        ))
        .expect("runtime-subset requirements fixture parses");

        validate_runtime_subset_requirements(&report)
            .expect("runtime-subset requirements fixture validates");

        assert_eq!(
            report.summary(),
            "runtime-subset-requirements schema=hylo.runtime-subset-requirements.v0 groups=7 runtime_subset=6",
        );
    }

    #[test]
    fn rejects_duplicate_requirement_id() {
        let mut report = parse_runtime_subset_requirements_json(include_str!(
            "../testdata/runtime-subset-requirements.v0.json"
        ))
        .expect("runtime-subset requirements fixture parses");
        report.requirements.push(report.requirements[0].clone());

        let errors = validate_runtime_subset_requirements(&report)
            .expect_err("invalid runtime-subset report is rejected");

        assert!(errors.iter().any(|error| matches!(
            error,
            RuntimeSubsetRequirementsValidationError::DuplicateRequirement { .. }
        )));
    }
}
