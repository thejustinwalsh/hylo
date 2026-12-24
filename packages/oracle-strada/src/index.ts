// TypeOracle adapter for the TypeScript language service. The program and
// library snapshot caches stay behind this boundary.
import { dirname } from "node:path";
import * as ts from "typescript";
import type { OracleFactory, TypeOracle } from "@hylo/core";

const COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  allowJs: true,
  checkJs: false,
  declaration: false,
  sourceMap: true,
  // Embed the original source in the map so the project-3 linter can resolve a
  // decision-record site to its source text without a second file read.
  inlineSources: true,
  strict: true,
  // A file is a module when it imports or exports, whatever its extension.
  // The default also takes every `.cjs` and `.mjs` file for one, and then
  // writes an `__esModule` marker or an `export {}` the source never had.
  moduleDetection: ts.ModuleDetectionKind.Legacy,
  skipLibCheck: true,
  noEmitOnError: false,
  // A virtual outDir so the emitted path never collides with the input path.
  // Without it, `program.emit` SKIPS a `.js` input (it refuses to overwrite the
  // source), and the transform would return empty for JavaScript. We capture the
  // output through writeFile, so the directory is never actually written.
  outDir: "__hylo_emit__",
};

// The TypeScript bundled-lib directory. Files requested under it (lib.*.d.ts) are
// immutable for a given TypeScript version, so we snapshot each once per process
// and reuse it across oracle instances. This is the safe subset of TSTL's libCache:
// lib files are cached, project files (which a dev server may edit) are not.
const LIB_DIR = dirname(ts.getDefaultLibFilePath(COMPILER_OPTIONS));
const libSnapshotCache = new Map<string, ts.IScriptSnapshot | undefined>();

interface ServiceEntry {
  code: string;
  version: number;
  readonly fileName: string;
  service: ts.LanguageService | undefined;
}

const documentRegistry = ts.createDocumentRegistry(
  ts.sys.useCaseSensitiveFileNames,
  ts.sys.getCurrentDirectory(),
);
const serviceCache = new Map<string, ServiceEntry>();

function scriptKind(fileName: string): ts.ScriptKind {
  return fileName.endsWith(".js") || fileName.endsWith(".mjs") || fileName.endsWith(".cjs")
    ? ts.ScriptKind.JS
    : ts.ScriptKind.TS;
}

function scriptSnapshot(fileName: string, entry: ServiceEntry): ts.IScriptSnapshot | undefined {
  if (fileName === entry.fileName) return ts.ScriptSnapshot.fromString(entry.code);
  if (fileName.startsWith(LIB_DIR)) {
    if (libSnapshotCache.has(fileName)) return libSnapshotCache.get(fileName);
    const text = ts.sys.readFile(fileName);
    const snapshot = text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    libSnapshotCache.set(fileName, snapshot);
    return snapshot;
  }
  const text = ts.sys.readFile(fileName);
  return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
}

function fileVersion(fileName: string, entry: ServiceEntry): string {
  if (fileName === entry.fileName) return String(entry.version);
  const modified = ts.sys.getModifiedTime?.(fileName);
  return modified ? String(modified.getTime()) : "0";
}

function serviceEntryFor(input: { code: string; fileName: string }): ServiceEntry {
  const cached = serviceCache.get(input.fileName);
  if (cached) {
    if (cached.code !== input.code) {
      cached.code = input.code;
      cached.version++;
    }
    return cached;
  }

  const entry: ServiceEntry = {
    code: input.code,
    version: 0,
    fileName: input.fileName,
    service: undefined,
  };
  // JavaScript must come out meaning what it meant going in.
  // `strict` makes the compiler write "use strict" at the top of every script.
  // That is right for TypeScript and wrong for JavaScript: a sloppy file would
  // start to run as strict code, where `this` in a plain call is undefined and
  // an assignment to an undeclared name throws. JavaScript keeps its own mode.
  const settings: ts.CompilerOptions =
    scriptKind(input.fileName) === ts.ScriptKind.JS
      ? {
          ...COMPILER_OPTIONS,
          alwaysStrict: false,
          // JavaScript is emitted with the syntax it came with. Lowering a
          // newer form, such as `using`, swaps it for helper code that calls
          // `Array.prototype.push` and `pop`, which a program can replace.
          target: ts.ScriptTarget.ESNext,
          lib: ["lib.es2022.full.d.ts"],
        }
      : COMPILER_OPTIONS;
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => settings,
    getCurrentDirectory: () => ts.sys.getCurrentDirectory(),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    getScriptFileNames: () => [entry.fileName],
    getScriptKind: (name) => scriptKind(name),
    getScriptSnapshot: (name) => scriptSnapshot(name, entry),
    getScriptVersion: (name) => fileVersion(name, entry),
    fileExists: (name) => name === entry.fileName || ts.sys.fileExists(name),
    readDirectory: ts.sys.readDirectory,
    readFile: (name) => (name === entry.fileName ? entry.code : ts.sys.readFile(name)),
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };
  entry.service = ts.createLanguageService(host, documentRegistry);
  serviceCache.set(input.fileName, entry);
  return entry;
}

/**
 * Build a one-file in-memory compilation. The input file is served from memory
 * through a warm LanguageService entry keyed by file name; code changes bump that
 * script version. The default lib is snapshotted once and cached; every other file
 * (local imports, .d.ts) is read fresh from disk through `ts.sys` and versioned by
 * mtime when TypeScript asks for it.
 */
export const createStradaOracle: OracleFactory = (input): TypeOracle => {
  const entry = serviceEntryFor(input);
  const program = entry.service?.getProgram();
  if (!program) throw new Error("hylo oracle: language service did not produce a program");
  const checker = program.getTypeChecker();

  return {
    program,
    checker,
    getSourceFile: () => {
      const sf = program.getSourceFile(input.fileName);
      if (sf === undefined) {
        throw new Error(`hylo oracle: source file '${input.fileName}' not in program`);
      }
      return sf;
    },
    getTypeAtNode: (node) => checker.getTypeAtLocation(node),
    dispose: () => {},
  };
};
