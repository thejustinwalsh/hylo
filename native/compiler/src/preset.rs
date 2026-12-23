use std::fmt;

use serde::Deserialize;

pub const RUNTIME_PRESET_SCHEMA_VERSION: &str = "hylo.runtime-preset.v0";

const REQUIRED_PRESETS: &[&str] = &["web-optimizer", "bun-ubrowser", "hylo-native"];

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePresetReport {
    pub schema_version: String,
    pub source_reference: String,
    pub presets: Vec<RuntimePreset>,
}

impl RuntimePresetReport {
    pub fn summary(&self) -> String {
        let unsupported = self
            .presets
            .iter()
            .flat_map(|preset| preset.surfaces.iter())
            .filter(|surface| surface.status == RuntimePresetStatus::Unsupported)
            .count();
        format!(
            "runtime-preset schema={} presets={} unsupported={}",
            self.schema_version,
            self.presets.len(),
            unsupported,
        )
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePreset {
    pub id: String,
    pub surfaces: Vec<RuntimeSurface>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSurface {
    pub id: String,
    pub status: RuntimePresetStatus,
    pub evidence: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum RuntimePresetStatus {
    #[serde(rename = "optimized-js-ready")]
    OptimizedJsReady,
    #[serde(rename = "host-backed")]
    HostBacked,
    #[serde(rename = "runtime-subset")]
    RuntimeSubset,
    #[serde(rename = "fallback-policy")]
    FallbackPolicy,
    #[serde(rename = "unsupported")]
    Unsupported,
}

#[derive(Debug)]
pub struct RuntimePresetJsonError {
    source: serde_json::Error,
}

impl fmt::Display for RuntimePresetJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse runtime preset JSON: {}", self.source)
    }
}

impl std::error::Error for RuntimePresetJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RuntimePresetValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    MissingPreset {
        id: &'static str,
    },
    SurfaceWithoutEvidence {
        preset_id: String,
        surface_id: String,
    },
}

impl fmt::Display for RuntimePresetValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported runtime preset schema `{found}`, expected `{expected}`"
                )
            }
            Self::MissingPreset { id } => write!(f, "runtime preset report is missing `{id}`"),
            Self::SurfaceWithoutEvidence {
                preset_id,
                surface_id,
            } => write!(
                f,
                "runtime preset `{preset_id}` surface `{surface_id}` has no evidence",
            ),
        }
    }
}

pub fn parse_runtime_preset_json(
    input: &str,
) -> Result<RuntimePresetReport, RuntimePresetJsonError> {
    serde_json::from_str(input).map_err(|source| RuntimePresetJsonError { source })
}

pub fn validate_runtime_preset(
    report: &RuntimePresetReport,
) -> Result<(), Vec<RuntimePresetValidationError>> {
    let mut errors = Vec::new();
    if report.schema_version != RUNTIME_PRESET_SCHEMA_VERSION {
        errors.push(RuntimePresetValidationError::UnsupportedSchema {
            found: report.schema_version.clone(),
            expected: RUNTIME_PRESET_SCHEMA_VERSION,
        });
    }

    for id in REQUIRED_PRESETS {
        if !report.presets.iter().any(|preset| preset.id == *id) {
            errors.push(RuntimePresetValidationError::MissingPreset { id });
        }
    }

    for preset in &report.presets {
        for surface in &preset.surfaces {
            if surface.evidence.trim().is_empty() {
                errors.push(RuntimePresetValidationError::SurfaceWithoutEvidence {
                    preset_id: preset.id.clone(),
                    surface_id: surface.id.clone(),
                });
            }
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
    fn validates_runtime_preset_fixture() {
        let report = parse_runtime_preset_json(include_str!("../testdata/runtime-preset.v0.json"))
            .expect("runtime preset fixture parses");

        validate_runtime_preset(&report).expect("runtime preset fixture validates");

        assert_eq!(
            report.summary(),
            "runtime-preset schema=hylo.runtime-preset.v0 presets=3 unsupported=0",
        );
        assert!(report.presets.iter().any(|preset| {
            preset.id == "web-optimizer"
                && preset
                    .surfaces
                    .iter()
                    .any(|surface| surface.status == RuntimePresetStatus::OptimizedJsReady)
        }));
    }
}
