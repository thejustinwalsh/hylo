#!/usr/bin/env node
// An installed package runs the bundle that native/stage.mjs made. A checkout
// has none and runs the TypeScript source.
import { existsSync } from "node:fs";

const built = new URL("../dist/packages/bundler/src/cli.js", import.meta.url);
await import(existsSync(built) ? built.href : new URL("../src/cli.ts", import.meta.url).href);
