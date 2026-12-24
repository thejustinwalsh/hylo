#!/usr/bin/env node
// In this repository, run the TypeScript source. An installed package has no
// source folder and runs the bundle that native/stage.mjs made.
import { existsSync } from "node:fs";

const source = new URL("../src/cli.ts", import.meta.url);
const built = new URL("../dist/packages/bundler/src/cli.js", import.meta.url);
await import(existsSync(source) ? source.href : built.href);
