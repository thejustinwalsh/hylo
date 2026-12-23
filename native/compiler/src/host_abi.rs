use std::{collections::HashSet, fmt};

use serde::Deserialize;

pub const HOST_ABI_SCHEMA_VERSION: &str = "hylo.host-abi.v0";

const REQUIRED_FEATURE_IDS: &[&str] = &[
    "wintercg.minimum",
    "bun.interop",
    "ubrowser.interop",
    "sdl",
    "sdl.image",
    "windowing",
    "fullscreen",
    "vsync",
    "canvas",
    "image",
    "angle",
    "webgl",
    "audio",
    "gamepad",
    "input",
    "local-url-storage",
    "asset-loading",
    "worker",
    "wasm",
    "fetch",
    "xhr",
    "websocket",
    "http-client",
];

const REQUIRED_HOST_CALL_IDS: &[&str] = &[
    "window.create",
    "window.destroy",
    "window.setTitle",
    "window.getBounds",
    "window.setBounds",
    "window.setMinSize",
    "window.setMaxSize",
    "window.setFullscreen",
    "window.setBorderless",
    "window.setResizable",
    "window.requestUserMove",
    "window.requestUserResize",
];

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostAbiManifest {
    pub schema_version: String,
    pub target: String,
    pub source_reference: String,
    pub features: Vec<HostFeatureEntry>,
    pub host_calls: Vec<HostCallEntry>,
}

impl HostAbiManifest {
    pub fn summary(&self) -> String {
        format!(
            "host-abi schema={} target={} features={} calls={}",
            self.schema_version,
            self.target,
            self.features.len(),
            self.host_calls.len(),
        )
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostFeatureEntry {
    pub id: String,
    pub group: String,
    pub evidence: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostCallEntry {
    pub id: String,
    pub namespace: String,
    pub effect_class: String,
    pub thread_affinity: String,
    pub failure_mode: String,
    pub may_reenter_js: bool,
    pub may_trigger_gc: bool,
}

#[derive(Debug)]
pub struct HostAbiJsonError {
    source: serde_json::Error,
}

impl fmt::Display for HostAbiJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse host ABI JSON: {}", self.source)
    }
}

impl std::error::Error for HostAbiJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HostAbiValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    MissingFeature {
        id: &'static str,
    },
    DuplicateFeature {
        id: String,
    },
    BlankHostCallField {
        id: String,
        field: &'static str,
    },
    HostCallWithoutFailureMode {
        id: String,
    },
    MissingHostCall {
        id: &'static str,
    },
    DuplicateHostCall {
        id: String,
    },
}

impl fmt::Display for HostAbiValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported host ABI schema `{found}`, expected `{expected}`"
                )
            }
            Self::MissingFeature { id } => write!(f, "host ABI is missing required feature `{id}`"),
            Self::DuplicateFeature { id } => write!(f, "host ABI has duplicate feature `{id}`"),
            Self::BlankHostCallField { id, field } => {
                write!(f, "host call `{id}` has a blank `{field}`")
            }
            Self::HostCallWithoutFailureMode { id } => {
                write!(f, "host call `{id}` has no failure mode")
            }
            Self::MissingHostCall { id } => write!(f, "host ABI is missing required call `{id}`"),
            Self::DuplicateHostCall { id } => write!(f, "host ABI has duplicate call `{id}`"),
        }
    }
}

pub fn parse_host_abi_json(input: &str) -> Result<HostAbiManifest, HostAbiJsonError> {
    serde_json::from_str(input).map_err(|source| HostAbiJsonError { source })
}

pub fn validate_host_abi(manifest: &HostAbiManifest) -> Result<(), Vec<HostAbiValidationError>> {
    let mut errors = Vec::new();
    if manifest.schema_version != HOST_ABI_SCHEMA_VERSION {
        errors.push(HostAbiValidationError::UnsupportedSchema {
            found: manifest.schema_version.clone(),
            expected: HOST_ABI_SCHEMA_VERSION,
        });
    }

    let mut seen = HashSet::new();
    for feature in &manifest.features {
        if !seen.insert(feature.id.as_str()) {
            errors.push(HostAbiValidationError::DuplicateFeature {
                id: feature.id.clone(),
            });
        }
    }

    for id in REQUIRED_FEATURE_IDS {
        if !seen.contains(id) {
            errors.push(HostAbiValidationError::MissingFeature { id });
        }
    }

    let mut seen_calls = HashSet::new();
    for call in &manifest.host_calls {
        if !seen_calls.insert(call.id.as_str()) {
            errors.push(HostAbiValidationError::DuplicateHostCall {
                id: call.id.clone(),
            });
        }
        for (field, value) in [
            ("id", &call.id),
            ("namespace", &call.namespace),
            ("effectClass", &call.effect_class),
            ("threadAffinity", &call.thread_affinity),
        ] {
            if value.trim().is_empty() {
                errors.push(HostAbiValidationError::BlankHostCallField {
                    id: call.id.clone(),
                    field,
                });
            }
        }
        if call.failure_mode.trim().is_empty() {
            errors.push(HostAbiValidationError::HostCallWithoutFailureMode {
                id: call.id.clone(),
            });
        }
    }

    for id in REQUIRED_HOST_CALL_IDS {
        if !seen_calls.contains(id) {
            errors.push(HostAbiValidationError::MissingHostCall { id });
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
    use crate::angle_surface::parse_angle_surface_json;
    use crate::host_call_trace::parse_host_call_trace_json;

    #[test]
    fn validates_committed_manifest_fixture() {
        let manifest = parse_host_abi_json(include_str!("../testdata/host-abi.v0.json"))
            .expect("host ABI fixture parses");

        validate_host_abi(&manifest).expect("host ABI fixture validates");

        assert_eq!(
            manifest.summary(),
            "host-abi schema=hylo.host-abi.v0 target=three-js-game-app features=23 calls=30",
        );
    }

    #[test]
    fn rejects_schema_drift_and_missing_features() {
        let mut manifest = parse_host_abi_json(include_str!("../testdata/host-abi.v0.json"))
            .expect("host ABI fixture parses");
        manifest.schema_version = "hylo.host-abi.v1".to_string();
        manifest.features.retain(|feature| feature.id != "webgl");
        manifest.features.push(manifest.features[0].clone());
        manifest
            .host_calls
            .retain(|call| call.id != "window.create");
        manifest.host_calls.push(manifest.host_calls[0].clone());
        manifest.host_calls[0].failure_mode.clear();

        let errors = validate_host_abi(&manifest).expect_err("invalid manifest is rejected");

        assert!(errors.iter().any(|error| {
            matches!(
                error,
                HostAbiValidationError::UnsupportedSchema {
                    found,
                    expected: HOST_ABI_SCHEMA_VERSION,
                } if found == "hylo.host-abi.v1"
            )
        }));
        assert!(errors.iter().any(
            |error| matches!(error, HostAbiValidationError::MissingFeature { id } if *id == "webgl")
        ));
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, HostAbiValidationError::DuplicateFeature { .. }))
        );
        assert!(errors.iter().any(|error| matches!(
            error,
            HostAbiValidationError::HostCallWithoutFailureMode { .. }
        )));
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, HostAbiValidationError::MissingHostCall { id } if *id == "window.create"))
        );
        assert!(
            errors
                .iter()
                .any(|error| matches!(error, HostAbiValidationError::DuplicateHostCall { .. }))
        );
    }

    #[test]
    fn aligns_angle_webgl_surface_to_host_calls() {
        let snapshot =
            parse_angle_surface_json(include_str!("../testdata/angle-webgl2-surface.v0.json"))
                .expect("angle-webgl2-surface fixture parses");
        let manifest = parse_host_abi_json(include_str!("../testdata/host-abi.v0.json"))
            .expect("host ABI fixture parses");
        let trace = parse_host_call_trace_json(include_str!("../testdata/host-call-trace.v0.json"))
            .expect("host-call trace fixture parses");

        let expected_webgl_calls: HashSet<&str> = snapshot
            .host_call_methods()
            .iter()
            .map(|method| method.id.as_str())
            .chain(
                trace
                    .observed_calls
                    .iter()
                    .filter(|method| method.id.starts_with("webgl."))
                    .map(|method| method.id.as_str()),
            )
            .collect();

        let manifest_webgl_calls: HashSet<&str> = manifest
            .host_calls
            .iter()
            .filter(|call| call.namespace == "angle")
            .map(|call| call.id.as_str())
            .collect();

        assert_eq!(expected_webgl_calls, manifest_webgl_calls);
        assert_eq!(
            expected_webgl_calls.len(),
            2,
            "expected two angle-derived webgl host calls"
        );
    }

    #[test]
    fn rejects_blank_host_call_metadata() {
        let mut manifest =
            parse_host_abi_json(include_str!("../testdata/host-abi.v0.json")).unwrap();
        let call = &mut manifest.host_calls[0];
        call.id.clear();
        call.namespace = " ".into();
        call.effect_class.clear();
        call.thread_affinity = "\t".into();
        let id = call.id.clone();
        let errors = validate_host_abi(&manifest).unwrap_err();
        for field in ["id", "namespace", "effectClass", "threadAffinity"] {
            assert!(
                errors.contains(&HostAbiValidationError::BlankHostCallField {
                    id: id.clone(),
                    field,
                })
            );
        }
    }

    #[test]
    fn drift_lock_manifest_and_zig_host_calls() {
        // Compare the compiled table, including all effect and failure metadata.
        // The generated manifest and the Zig table use different row orders.
        let output = std::process::Command::new("zig")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .args([
                "run",
                "--dep",
                "host",
                "-Mroot=testdata/host-calls.zig",
                "-Mhost=../runtime/src/hylo_host.zig",
            ])
            .output()
            .expect("run cargo through scripts/native-toolchain.sh");
        assert!(
            output.status.success(),
            "Zig host table probe failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let mut runtime: Vec<HostCallEntry> = std::str::from_utf8(&output.stdout)
            .unwrap()
            .lines()
            .map(|row| serde_json::from_str(row).expect("invalid Zig host call"))
            .collect();
        let mut manifest =
            parse_host_abi_json(include_str!("../testdata/host-abi.v0.json")).unwrap();
        manifest.host_calls.sort_by(|a, b| a.id.cmp(&b.id));
        runtime.sort_by(|a, b| a.id.cmp(&b.id));
        assert_eq!(manifest.host_calls.len(), runtime.len());
        for (expected, actual) in manifest.host_calls.iter().zip(runtime) {
            assert_eq!(*expected, actual, "host call drift for {}", expected.id);
        }
    }
}
