import type * as ts from "typescript";
import { type Artifact, recordDecision, siteOf } from "./artifact.ts";
import { hasDynamicScope } from "./analysis/evidence.ts";
import { identityPass, type Pass } from "./pass.ts";
import type { DecisionRecord } from "./decision.ts";

export interface EmitResult {
  readonly code: string;
  readonly map: string | undefined;
  readonly decisions: readonly DecisionRecord[];
}

const SOURCE_MAP_URL = /\n?\/\/# sourceMappingURL=.*\s*$/;

/**
 * Run the passes as `before` transformers inside `program.emit`. The compiler
 * erases types and writes the JS and the `.js.map` for us; a `writeFile`
 * callback captures both in memory. The trailing sourceMappingURL comment is
 * stripped so the map can travel out of band, the form host bundlers expect.
 */
export function emit(artifact: Artifact, passes: readonly Pass[]): EmitResult {
  let code = "";
  let map: string | undefined;

  const writeFile: ts.WriteFileCallback = (fileName, text) => {
    if (fileName.endsWith(".map")) {
      map = text;
    } else {
      code = text;
    }
  };

  // The one rule no pass may skip. Direct `eval` and `with` read and write
  // variables by names that no analysis can see, so a file that has either is
  // emitted as written.
  const opaque =
    passes.some((pass) => pass !== identityPass) &&
    hasDynamicScope(artifact.sourceFile, artifact.oracle.checker);
  if (opaque) {
    recordDecision(artifact, {
      site: siteOf(artifact.sourceFile),
      optimization: "safety-gate",
      status: "skipped",
      reason: "the file uses direct eval or with, which can reach any variable by name",
    });
  }
  const before = opaque ? [] : passes.map((pass) => pass.transformer(artifact));

  artifact.program.emit(
    artifact.sourceFile,
    writeFile,
    /* cancellationToken */ undefined,
    /* emitOnlyDtsFiles */ false,
    { before },
  );

  return {
    code: code.replace(SOURCE_MAP_URL, "\n"),
    map,
    decisions: artifact.decisions,
  };
}
