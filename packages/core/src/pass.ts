import type * as ts from "typescript";
import type { Artifact } from "./artifact.ts";

/**
 * A pass contributes a TypeScript transformer factory that runs inside
 * `program.emit`. Type erasure and source maps come from the compiler around it.
 * Later units also read and write `artifact` facts and `artifact.decisions`.
 */
export interface Pass {
  readonly name: string;
  /** A false result proves the original module cannot use this pass. */
  mayApply?(source: string, fileName: string): boolean;
  transformer(artifact: Artifact): ts.TransformerFactory<ts.SourceFile>;
}

/** Changes nothing. The control every later pass is measured against. */
export const identityPass: Pass = {
  name: "identity",
  transformer: () => () => (sourceFile) => sourceFile,
};
