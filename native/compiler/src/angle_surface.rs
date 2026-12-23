use std::{collections::HashSet, fmt};

use serde::Deserialize;

pub const ANGLE_WEBGL2_SURFACE_SCHEMA_VERSION: &str = "hylo.angle-webgl2-surface.v0";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AngleMethod {
    pub id: String,
    pub namespace: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub covered: bool,
    #[serde(default)]
    pub host_call_relevant: bool,
    #[serde(default)]
    pub c_abi_symbol: Option<String>,
    #[serde(default)]
    pub feature_category: Option<String>,
    #[serde(default)]
    pub coverage_count: Option<usize>,
    #[serde(default)]
    pub covered_by_examples: Vec<String>,
    #[serde(default)]
    pub affects_control_flow: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AngleSurfaceSnapshot {
    pub schema_version: String,
    pub source_reference: String,
    pub generated_method_count: usize,
    pub covered_method_count: usize,
    pub methods: Vec<AngleMethod>,
}

impl AngleSurfaceSnapshot {
    pub fn summary(&self) -> String {
        let host_calls = self.host_call_methods().len();
        format!(
            "angle-webgl2-surface schema={} generated={} covered={} methods={} host_calls={}",
            self.schema_version,
            self.generated_method_count,
            self.covered_method_count,
            self.methods.len(),
            host_calls,
        )
    }

    pub fn host_call_methods(&self) -> Vec<&AngleMethod> {
        self.methods
            .iter()
            .filter(|method| method.host_call_relevant)
            .collect()
    }
}

#[derive(Debug)]
pub struct AngleSurfaceJsonError {
    source: serde_json::Error,
}

impl fmt::Display for AngleSurfaceJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "failed to parse angle-webgl2 surface JSON: {}",
            self.source
        )
    }
}

impl std::error::Error for AngleSurfaceJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AngleSurfaceValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    DuplicateMethod {
        id: String,
    },
    InvalidCounts {
        generated_method_count: usize,
        covered_method_count: usize,
        method_rows: usize,
        covered_rows: usize,
    },
    MissingSourceReference,
}

impl fmt::Display for AngleSurfaceValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported angle-webgl2 surface schema `{found}`, expected `{expected}`"
                )
            }
            Self::DuplicateMethod { id } => {
                write!(f, "angle-webgl2 surface has duplicate method `{id}`")
            }
            Self::InvalidCounts {
                generated_method_count,
                covered_method_count,
                method_rows,
                covered_rows,
            } => write!(
                f,
                "invalid angle-webgl2 counts: reported generated={generated_method_count} covered={covered_method_count}, observed generated={method_rows} covered={covered_rows}"
            ),
            Self::MissingSourceReference => {
                write!(f, "angle-webgl2 surface requires a source reference")
            }
        }
    }
}

pub fn parse_angle_surface_json(
    input: &str,
) -> Result<AngleSurfaceSnapshot, AngleSurfaceJsonError> {
    serde_json::from_str(input).map_err(|source| AngleSurfaceJsonError { source })
}

pub fn validate_angle_surface(
    snapshot: &AngleSurfaceSnapshot,
) -> Result<(), Vec<AngleSurfaceValidationError>> {
    let mut errors = Vec::new();

    if snapshot.schema_version != ANGLE_WEBGL2_SURFACE_SCHEMA_VERSION {
        errors.push(AngleSurfaceValidationError::UnsupportedSchema {
            found: snapshot.schema_version.clone(),
            expected: ANGLE_WEBGL2_SURFACE_SCHEMA_VERSION,
        });
    }

    let method_rows = snapshot.methods.len();
    let covered_rows = snapshot
        .methods
        .iter()
        .filter(|method| method.covered)
        .count();
    if snapshot.generated_method_count != method_rows
        || snapshot.covered_method_count != covered_rows
    {
        errors.push(AngleSurfaceValidationError::InvalidCounts {
            generated_method_count: snapshot.generated_method_count,
            covered_method_count: snapshot.covered_method_count,
            method_rows,
            covered_rows,
        });
    }

    if snapshot.source_reference.trim().is_empty() {
        errors.push(AngleSurfaceValidationError::MissingSourceReference);
    }

    let mut seen = HashSet::new();
    for method in &snapshot.methods {
        if !seen.insert(method.id.as_str()) {
            errors.push(AngleSurfaceValidationError::DuplicateMethod {
                id: method.id.clone(),
            });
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
    fn validates_angle_surface_fixture() {
        let snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .expect("angle-webgl2-surface fixture parses");

        validate_angle_surface(&snapshot).expect("angle-webgl2-surface fixture validates");

        assert_eq!(
            snapshot.summary(),
            "angle-webgl2-surface schema=hylo.angle-webgl2-surface.v0 generated=3 covered=2 methods=3 host_calls=1",
        );
    }

    #[test]
    fn rejects_stale_totals_even_when_coverage_is_below_the_method_count() {
        let mut snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .expect("angle-webgl2-surface fixture parses");
        snapshot.generated_method_count += 1;
        assert_eq!(
            validate_angle_surface(&snapshot),
            Err(vec![AngleSurfaceValidationError::InvalidCounts {
                generated_method_count: 4,
                covered_method_count: 2,
                method_rows: 3,
                covered_rows: 2,
            }])
        );
        snapshot.generated_method_count -= 1;
        snapshot
            .methods
            .iter_mut()
            .find(|method| method.covered)
            .unwrap()
            .covered = false;
        assert_eq!(
            validate_angle_surface(&snapshot),
            Err(vec![AngleSurfaceValidationError::InvalidCounts {
                generated_method_count: 3,
                covered_method_count: 2,
                method_rows: 3,
                covered_rows: 1,
            }])
        );
        snapshot.covered_method_count -= 1;
        validate_angle_surface(&snapshot).expect("corrected totals match the method flags");
    }

    #[test]
    fn counts_track_coverage_across_surface_sizes_and_orderings() {
        let mut snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .unwrap();
        let template = snapshot.methods[0].clone();
        for size in [0, 1, 3, 223] {
            snapshot.generated_method_count = size;
            snapshot.methods = (0..size)
                .map(|i| AngleMethod {
                    id: format!("webgl.test{i}"),
                    covered: false,
                    ..template.clone()
                })
                .collect();
            for covered in 0..=size {
                snapshot.covered_method_count = covered;
                if covered > 0 {
                    snapshot
                        .methods
                        .iter_mut()
                        .find(|m| !m.covered)
                        .unwrap()
                        .covered = true;
                }
                validate_angle_surface(&snapshot).unwrap();
                snapshot.covered_method_count += 1;
                assert!(matches!(
                    validate_angle_surface(&snapshot).unwrap_err().as_slice(),
                    [AngleSurfaceValidationError::InvalidCounts { covered_rows, .. }]
                        if *covered_rows == covered
                ));
                snapshot.methods.reverse();
            }
        }
    }

    #[test]
    fn rejects_duplicate_methods_with_valid_counts() {
        let mut snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .expect("angle-webgl2-surface fixture parses");
        let id = snapshot.methods[0].id.clone();
        snapshot.methods[1].id = id.clone();
        assert_eq!(
            validate_angle_surface(&snapshot),
            Err(vec![AngleSurfaceValidationError::DuplicateMethod { id }])
        );
    }

    #[test]
    fn rejects_angle_surface_schema_and_counts() {
        let mut snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .expect("angle-webgl2-surface fixture parses");
        snapshot.schema_version = "hylo.angle-webgl2-surface.v1".to_string();
        snapshot.generated_method_count = 2;
        snapshot.covered_method_count = 10;

        let errors =
            validate_angle_surface(&snapshot).expect_err("invalid angle surface is rejected");

        assert!(errors.iter().any(|error| matches!(
            error,
            AngleSurfaceValidationError::UnsupportedSchema { found, expected: ANGLE_WEBGL2_SURFACE_SCHEMA_VERSION } if found == "hylo.angle-webgl2-surface.v1"
        )));
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, AngleSurfaceValidationError::InvalidCounts { .. }))
        );
    }
}
