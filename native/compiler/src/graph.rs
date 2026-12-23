use std::fmt;

use serde::Deserialize;

pub const CLOSED_GRAPH_SCHEMA_VERSION: &str = "hylo.closed-graph.v0";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClosedGraph {
    pub schema_version: String,
    pub root: String,
    pub modules: Vec<GraphModule>,
    #[serde(default)]
    pub edges: Vec<GraphEdge>,
}

impl ClosedGraph {
    pub fn summary(&self) -> String {
        let unsupported = self
            .modules
            .iter()
            .filter(|module| module.classification == GraphClassification::Unsupported)
            .count();
        let fallback = self
            .modules
            .iter()
            .filter(|module| module.classification == GraphClassification::FallbackEngine)
            .count();
        format!(
            "closed-graph schema={} root={} modules={} unsupported={} fallback={}",
            self.schema_version,
            self.root,
            self.modules.len(),
            unsupported,
            fallback,
        )
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum GraphClassification {
    #[serde(rename = "source")]
    Source,
    #[serde(rename = "package-js")]
    PackageJs,
    #[serde(rename = "host-runtime")]
    HostRuntime,
    #[serde(rename = "dsl-island")]
    DslIsland,
    #[serde(rename = "dynamic-js")]
    DynamicJs,
    #[serde(rename = "fallback-engine")]
    FallbackEngine,
    #[serde(rename = "unsupported")]
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphModule {
    pub id: String,
    pub path: String,
    pub classification: GraphClassification,
    #[serde(default)]
    pub reasons: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub from: String,
    pub specifier: String,
    pub to: Option<String>,
}

#[derive(Debug)]
pub struct ClosedGraphJsonError {
    source: serde_json::Error,
}

impl fmt::Display for ClosedGraphJsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "failed to parse closed graph JSON: {}", self.source)
    }
}

impl std::error::Error for ClosedGraphJsonError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GraphValidationError {
    UnsupportedSchema {
        found: String,
        expected: &'static str,
    },
    RootMissing {
        root: String,
    },
    ClassifiedModuleMissingReason {
        module_id: String,
        classification: GraphClassification,
    },
    EdgeTargetMissing {
        from: String,
        specifier: String,
        to: String,
    },
}

impl fmt::Display for GraphValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchema { found, expected } => {
                write!(
                    f,
                    "unsupported closed graph schema `{found}`, expected `{expected}`"
                )
            }
            Self::RootMissing { root } => write!(f, "closed graph root `{root}` is not a module"),
            Self::ClassifiedModuleMissingReason {
                module_id,
                classification,
            } => write!(
                f,
                "module `{module_id}` classified as {classification:?} has no exact reason",
            ),
            Self::EdgeTargetMissing {
                from,
                specifier,
                to,
            } => write!(
                f,
                "edge `{from}` -> `{specifier}` points at missing module `{to}`",
            ),
        }
    }
}

pub fn parse_closed_graph_json(input: &str) -> Result<ClosedGraph, ClosedGraphJsonError> {
    serde_json::from_str(input).map_err(|source| ClosedGraphJsonError { source })
}

pub fn validate_closed_graph(graph: &ClosedGraph) -> Result<(), Vec<GraphValidationError>> {
    let mut errors = Vec::new();
    if graph.schema_version != CLOSED_GRAPH_SCHEMA_VERSION {
        errors.push(GraphValidationError::UnsupportedSchema {
            found: graph.schema_version.clone(),
            expected: CLOSED_GRAPH_SCHEMA_VERSION,
        });
    }

    if !graph.modules.iter().any(|module| module.id == graph.root) {
        errors.push(GraphValidationError::RootMissing {
            root: graph.root.clone(),
        });
    }

    for module in &graph.modules {
        if matches!(
            module.classification,
            GraphClassification::DynamicJs
                | GraphClassification::FallbackEngine
                | GraphClassification::Unsupported
                | GraphClassification::DslIsland
        ) && module.reasons.is_empty()
        {
            errors.push(GraphValidationError::ClassifiedModuleMissingReason {
                module_id: module.id.clone(),
                classification: module.classification,
            });
        }
    }

    for edge in &graph.edges {
        if let Some(to) = &edge.to {
            if !graph.modules.iter().any(|module| module.id == *to) {
                errors.push(GraphValidationError::EdgeTargetMissing {
                    from: edge.from.clone(),
                    specifier: edge.specifier.clone(),
                    to: to.clone(),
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
    fn validates_three_app_graph_fixture() {
        let graph = parse_closed_graph_json(include_str!(
            "../testdata/three-example.closed-graph.v0.json"
        ))
        .expect("graph fixture parses");

        validate_closed_graph(&graph).expect("graph fixture validates");

        assert_eq!(
            graph.summary(),
            "closed-graph schema=hylo.closed-graph.v0 root=app modules=8 unsupported=0 fallback=1",
        );
    }

    #[test]
    fn validates_r3f_graph_fixture() {
        let graph = parse_closed_graph_json(include_str!("../testdata/r3f.closed-graph.v0.json"))
            .expect("R3F graph fixture parses");

        validate_closed_graph(&graph).expect("R3F graph fixture validates");

        assert_eq!(graph.modules.len(), 13);
        assert!(graph.modules.iter().any(|module| {
            module.id == "@react-three/fiber"
                && module.path.contains("10.0.0-alpha.2")
                && module.classification == GraphClassification::PackageJs
        }));
        assert!(graph.modules.iter().any(|module| module.id == "scheduler"
            && module.classification == GraphClassification::PackageJs));
        assert!(graph.modules.iter().any(|module| module.id == "dequal"
            && module.classification == GraphClassification::PackageJs));
    }

    #[test]
    fn validates_three_probe_graph_fixture() {
        let graph =
            parse_closed_graph_json(include_str!("../testdata/three-probe.closed-graph.v0.json"))
                .expect("three-probe graph fixture parses");

        validate_closed_graph(&graph).expect("three-probe graph fixture validates");

        assert_eq!(
            graph.summary(),
            "closed-graph schema=hylo.closed-graph.v0 root=examples/three-probe/src/main.ts modules=3 unsupported=0 fallback=0",
        );
        assert!(graph.modules.iter().any(|module| {
            module.id == "examples/three-probe/src/main.ts"
                && module.classification == GraphClassification::Source
        }));
        assert!(graph.modules.iter().any(|module| {
            module.id == "examples/three-probe/src/sim.ts"
                && module.classification == GraphClassification::Source
        }));
        assert!(graph.modules.iter().any(|module| {
            module.id == "three" && module.classification == GraphClassification::PackageJs
        }));
    }

    #[test]
    fn validates_r3f_seed_graph_fixture() {
        let graph =
            parse_closed_graph_json(include_str!("../testdata/r3f-seed.closed-graph.v0.json"))
                .expect("R3F seed graph fixture parses");

        validate_closed_graph(&graph).expect("R3F seed graph fixture validates");

        assert_eq!(
            graph.summary(),
            "closed-graph schema=hylo.closed-graph.v0 root=examples/r3f-seed/src/main.ts modules=5 unsupported=0 fallback=0",
        );
        assert!(graph.modules.iter().any(|module| {
            module.id == "examples/r3f-seed/src/main.ts"
                && module.classification == GraphClassification::Source
        }));
        assert!(graph.modules.iter().any(|module| {
            module.id == "@react-three/fiber"
                && module.classification == GraphClassification::PackageJs
        }));
        assert!(graph.modules.iter().any(|module| {
            module.id == "react" && module.classification == GraphClassification::PackageJs
        }));
    }

    #[test]
    fn validates_package_game_graph_fixture() {
        let graph = parse_closed_graph_json(include_str!(
            "../testdata/package-game.closed-graph.v0.json"
        ))
        .expect("package graph fixture parses");

        validate_closed_graph(&graph).expect("package graph fixture validates");

        assert!(graph.modules.iter().any(|module| module.classification
            == GraphClassification::Unsupported
            && module.reasons.iter().any(|reason| reason == "eval")));
    }
}
