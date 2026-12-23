import * as ts from "typescript";
import { relative } from "node:path";

export interface ModuleGraphEdge {
  readonly from: string;
  readonly specifier: string;
  readonly to?: string;
}

export interface ModuleGraph {
  readonly root: string;
  readonly modules: readonly string[];
  readonly edges: readonly ModuleGraphEdge[];
}

function moduleId(fileName: string): string {
  const rel = relative(process.cwd(), fileName).replace(/\\/g, "/");
  return rel.startsWith("..") ? fileName.replace(/\\/g, "/") : rel;
}

function isProjectSource(sf: ts.SourceFile): boolean {
  return !sf.isDeclarationFile && !sf.fileName.includes("/node_modules/typescript/");
}

function moduleSpecifiers(sf: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      specifiers.push(stmt.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      specifiers.push(stmt.moduleSpecifier.text);
    }
  }
  return specifiers;
}

function resolveImport(
  specifier: string,
  from: ts.SourceFile,
  program: ts.Program,
): string | undefined {
  const resolved = ts.resolveModuleName(
    specifier,
    from.fileName,
    program.getCompilerOptions(),
    ts.sys,
  ).resolvedModule;
  return resolved?.resolvedFileName;
}

export function buildModuleGraph(program: ts.Program, root: ts.SourceFile): ModuleGraph {
  const sourceFiles = program.getSourceFiles().filter(isProjectSource);
  const sourceIds = new Map(sourceFiles.map((sf) => [sf.fileName, moduleId(sf.fileName)]));
  const edges: ModuleGraphEdge[] = [];

  for (const sf of sourceFiles) {
    const from = sourceIds.get(sf.fileName)!;
    for (const specifier of moduleSpecifiers(sf)) {
      const resolved = resolveImport(specifier, sf, program);
      const to = resolved ? sourceIds.get(resolved) : undefined;
      edges.push({
        from,
        specifier,
        ...(to ? { to } : {}),
      });
    }
  }

  return {
    root: moduleId(root.fileName),
    modules: [...sourceIds.values()].sort(),
    edges: edges.sort((a, b) =>
      a.from === b.from ? a.specifier.localeCompare(b.specifier) : a.from.localeCompare(b.from),
    ),
  };
}
