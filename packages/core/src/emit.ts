import * as ts from "typescript";
import { type Artifact, recordDecision, siteOf } from "./artifact.ts";
import { hasDynamicScope } from "./analysis/evidence.ts";
import { identityPass, type Pass } from "./pass.ts";
import type { DecisionRecord } from "./decision.ts";

export type EmitOutput = "javascript" | "typescript";

export interface EmitResult {
  readonly code: string;
  readonly map: string | undefined;
  readonly decisions: readonly DecisionRecord[];
}

const SOURCE_MAP_URL = /\n?\/\/# sourceMappingURL=.*\s*$/;

function stripTypeScriptSourceMap(code: string, fileName: string): string {
  const match = SOURCE_MAP_URL.exec(code);
  if (!match) return code;
  const start = match.index + match[0].indexOf("//#");
  const endOfCode = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest).endOfFileToken.pos;
  const comments = [
    ...(ts.getLeadingCommentRanges(code, endOfCode) ?? []),
    ...(ts.getTrailingCommentRanges(code, endOfCode) ?? []),
  ];
  return comments.some(
    ({ kind, pos }) => kind === ts.SyntaxKind.SingleLineCommentTrivia && pos === start,
  )
    ? code.slice(0, match.index) + "\n"
    : code;
}

/**
 * Run the passes before emission. JavaScript uses `program.emit` for type
 * erasure and source maps. TypeScript prints the transformed source tree.
 */
export function emit(
  artifact: Artifact,
  passes: readonly Pass[],
  output: EmitOutput = "javascript",
): EmitResult {
  // The one rule no pass may skip. Direct `eval` and `with` read and write
  // variables by names that no analysis can see, so a file that has either is
  // emitted as written.
  const optimizing = passes.some((pass) => pass !== identityPass);
  const opaque = optimizing && hasDynamicScope(artifact.sourceFile, artifact.oracle.checker);
  if (opaque) {
    recordDecision(artifact, {
      site: siteOf(artifact.sourceFile),
      optimization: "safety-gate",
      status: "skipped",
      reason: "the file uses direct eval or with, which can reach any variable by name",
    });
  }
  const before = opaque ? [] : passes.map((pass) => pass.transformer(artifact));

  if (output === "typescript") {
    let code = artifact.sourceFile.text;
    if (optimizing && !opaque) {
      const result = ts.transform(
        artifact.sourceFile,
        before,
        artifact.program.getCompilerOptions(),
      );
      try {
        const printer = ts.createPrinter(
          { newLine: ts.NewLineKind.LineFeed },
          {
            onEmitNode: result.emitNodeWithNotification,
            ...(result.isEmitNotificationEnabled && {
              isEmitNotificationEnabled: result.isEmitNotificationEnabled,
            }),
            substituteNode: result.substituteNode,
          },
        );
        code = stripTypeScriptSourceMap(
          printer.printFile(result.transformed[0]!),
          artifact.sourceFile.fileName,
        );
      } finally {
        result.dispose();
      }
    }
    // The public printer does not generate maps. A JavaScript map would describe
    // different output positions.
    return { code, map: undefined, decisions: artifact.decisions };
  }

  let code = "";
  let map: string | undefined;
  const writeFile: ts.WriteFileCallback = (fileName, text) => {
    if (fileName.endsWith(".map")) {
      map = text;
    } else {
      code = text;
    }
  };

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
