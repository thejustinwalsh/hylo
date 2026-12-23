use std::{collections::HashSet, fmt};

use serde::Deserialize;

pub const HOST_CALL_TRACE_SCHEMA_VERSION: &str = "hylo.host-call-trace.v0";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraceHostCall {
    pub id: String,
    #[serde(default)]
    pub examples: Vec<String>,
    #[serde(default)]
    pub trace_count: usize,
    #[serde(default)]
    pub control_flow_relevant: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostCallTraceSnapshot {
    pub schema_version: String,
    pub source_reference: String,
    #[serde(default)]
    pub observed_calls: Vec<TraceHostCall>,
    #[serde(default)]
    pub trace_only_calls: Vec<String>,
    #[serde(default)]
    pub coverage_gaps: Vec<String>,
}

impl HostCallTraceSnapshot {
    pub fn summary(&self) -> String {
        let control_flow_calls = self
            .observed_calls
            .iter()
            .filter(|call| call.control_flow_relevant)
            .count();
        format!(
            "host-call-trace schema={} observed={} trace_only={} control_flow={}",
            self.schema_version,
            self.observed_calls.len(),
            self.trace_only_calls.len(),
            control_flow_calls,
        )
    }
}

#[derive(Debug)]
pub struct HostCallTraceJsonError {
    source: serde_json::Error,
}

impl fmt::Display for HostCallTraceJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse host-call trace JSON: {}", self.source)
    }
}

impl std::error::Error for HostCallTraceJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HostCallTraceValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    DuplicateObservedCall {
        id: String,
    },
    DuplicateTraceOnlyCall {
        id: String,
    },
    MissingSourceReference,
}

impl fmt::Display for HostCallTraceValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported host-call trace schema `{found}`, expected `{expected}`"
                )
            }
            Self::DuplicateObservedCall { id } => {
                write!(f, "host-call trace has duplicate observed call `{id}`")
            }
            Self::DuplicateTraceOnlyCall { id } => {
                write!(f, "host-call trace has duplicate trace-only call `{id}`")
            }
            Self::MissingSourceReference => {
                write!(f, "host-call trace requires a source reference")
            }
        }
    }
}

pub fn parse_host_call_trace_json(
    input: &str,
) -> Result<HostCallTraceSnapshot, HostCallTraceJsonError> {
    serde_json::from_str(input).map_err(|source| HostCallTraceJsonError { source })
}

pub fn validate_host_call_trace(
    trace: &HostCallTraceSnapshot,
) -> Result<(), Vec<HostCallTraceValidationError>> {
    let mut errors = Vec::new();
    if trace.schema_version != HOST_CALL_TRACE_SCHEMA_VERSION {
        errors.push(HostCallTraceValidationError::UnsupportedSchema {
            found: trace.schema_version.clone(),
            expected: HOST_CALL_TRACE_SCHEMA_VERSION,
        });
    }

    if trace.source_reference.trim().is_empty() {
        errors.push(HostCallTraceValidationError::MissingSourceReference);
    }

    let mut seen_observed = HashSet::new();
    for call in &trace.observed_calls {
        if !seen_observed.insert(call.id.as_str()) {
            errors.push(HostCallTraceValidationError::DuplicateObservedCall {
                id: call.id.clone(),
            });
        }
    }

    let mut seen_trace_only = HashSet::new();
    for id in &trace.trace_only_calls {
        if !seen_trace_only.insert(id.as_str()) {
            errors.push(HostCallTraceValidationError::DuplicateTraceOnlyCall { id: id.clone() });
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
    fn validates_host_call_trace_fixture() {
        let trace = parse_host_call_trace_json(include_str!("../testdata/host-call-trace.v0.json"))
            .expect("host-call trace fixture parses");

        validate_host_call_trace(&trace).expect("host-call trace fixture validates");

        assert_eq!(
            trace.summary(),
            "host-call-trace schema=hylo.host-call-trace.v0 observed=2 trace_only=1 control_flow=1",
        );
    }

    #[test]
    fn rejects_schema_drift() {
        let mut trace =
            parse_host_call_trace_json(include_str!("../testdata/host-call-trace.v0.json"))
                .expect("host-call trace fixture parses");
        trace.schema_version = "hylo.host-call-trace.v1".to_string();
        trace.observed_calls.push(trace.observed_calls[0].clone());

        let errors =
            validate_host_call_trace(&trace).expect_err("invalid host-call trace is rejected");

        assert!(errors
            .iter()
            .any(|error| matches!(
                error,
                HostCallTraceValidationError::UnsupportedSchema { found, .. } if found == "hylo.host-call-trace.v1"
            )));
        assert!(errors
            .iter()
            .any(|error| matches!(error, HostCallTraceValidationError::DuplicateObservedCall { id } if id == "webgl.createForWindow")));
    }
}
