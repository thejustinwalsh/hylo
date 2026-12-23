// TypeScript internals containment, the discipline lifted from TypeScriptToLua
// (see docs/architecture.md).
//
// Every internal, unstable member of the TypeScript compiler API that hylo relies
// on is re-declared here, in one place, as a module augmentation. Two payoffs:
//   1. A single, auditable list of every internal we depend on.
//   2. When a TypeScript upgrade changes or removes an internal, the build fails
//      HERE at compile time, not silently at runtime. That compile error is the
//      early-warning system; there is no runtime feature detection.
//
// Unit 1 uses no internals: the TypeOracle interface deliberately exposes only the
// stable surface (Program, TypeChecker, SourceFile, getTypeAtLocation). This file
// is the seam, ready for the first internal we need (likely provenance and shape
// queries in the analysis-core unit). Add declarations as they are needed, never
// more than are used, following the commented example:
//
//   import "typescript"
//   declare module "typescript" {
//     interface TypeChecker {
//       isArrayType(type: Type): boolean
//     }
//   }
export {};
