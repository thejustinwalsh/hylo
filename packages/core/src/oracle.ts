import type * as ts from "typescript";

/**
 * The type questions the analyses need, behind one interface. v1 ships a Strada
 * adapter (the classic `typescript` package); a tsgo adapter lands at TS 7.1+
 * without anything above this interface changing.
 *
 * Unit 1 needs only enough to ingest, type-check, and re-emit a single file.
 * Provenance classification and declared-shape resolution are added in the unit
 * that first needs them (analysis-core foundations), against this same interface.
 */
export interface TypeOracle {
  /** The compilation the source file belongs to. Owned by the adapter. */
  readonly program: ts.Program;
  /** The checker for `program`. */
  readonly checker: ts.TypeChecker;
  /** The parsed source file this oracle was built for. */
  getSourceFile(): ts.SourceFile;
  /** The resolved type at a node. */
  getTypeAtNode(node: ts.Node): ts.Type;
  /** Release any held resources. Safe to call once. */
  dispose(): void;
}

/** What a host adapter injects so the core never depends on a concrete checker. */
export interface OracleFactory {
  (input: { code: string; fileName: string }): TypeOracle;
}
