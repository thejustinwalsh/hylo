import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { summarizeTest262Inventory } from "../../../packages/test262/src/index.ts";

const checkout = process.argv[2];
if (!checkout)
  throw new Error("Usage: node examples/test262/research/inventory.mjs /path/to/test262");
const git = (...args) =>
  execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const test262Revision = git("rev-parse", "HEAD").trim();
const rawPaths = git("ls-tree", "-r", "--name-only", test262Revision, "--", "test")
  .trim()
  .split("\n")
  .filter((path) => path.endsWith(".js"));
const inventory = summarizeTest262Inventory(rawPaths);
const candidatePaths = inventory.reduce((total, group) => total + group.rowCount, 0);
const fixturePaths = rawPaths.filter((path) => path.endsWith("_FIXTURE.js")).length;
assert.equal(candidatePaths, rawPaths.length - fixturePaths);
console.log(
  JSON.stringify(
    {
      test262Revision,
      trackedJavaScriptPaths: rawPaths.length,
      candidatePaths,
      fixturePaths,
      familyCount: inventory.length,
      families: inventory.map(({ id, label, rowCount }) => ({ id, label, rowCount })),
    },
    null,
    2,
  ),
);
