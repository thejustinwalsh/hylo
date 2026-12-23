# External inputs

The root Bun lockfile records development dependencies. The TypeScript adapter uses TypeScript 5.9.3 and follows the TypeScriptToLua convention of isolating compiler internals. Tests use Vitest, fast-check and Node. Stryker mutates selected source regions during a separate test run.

Fallow and Bombadil use their own lockfile under `tools/quality`. The repository contains source and lockfiles. Local installs may download platform-specific executables. Dependencies retain their own licenses.
