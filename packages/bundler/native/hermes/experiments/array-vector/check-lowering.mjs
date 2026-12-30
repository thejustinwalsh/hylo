import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync("input.js.txt", "utf8");
const negative = [
  source.replace("i++", "i += 2"),
  source.replace("let i = 0", "let i = 1"),
  source.replace("out[i] = input[i]", "out[i + 1] = input[i]"),
  source.replace("input[i] * scale", "input[i + 1] * scale"),
  source.replace("> cutoff", ">= cutoff"),
  source.replace("low;", "choose(low);"),
  source.replace(" [i]", "[i]") + "\nmetadata();",
  source.replace("function maskJS", "function* maskJS"),
  source.replace("out, input, count", "out, out, count"),
  source.replace("cutoff, high, low)", "cutoff, high = 1, low)"),
];
for (const [test, changed] of negative.entries()) {
  assert.notEqual(changed, source);
  writeFileSync("tmp/rejected.js", changed);
  const result = spawnSync(process.execPath, ["lower.mjs", "tmp/rejected.js", "check.js"]);
  assert.notEqual(result.status, 0, "accepted unsupported source " + test);
  assert.equal(result.stdout.length, 0, "emitted partial lowering " + test);
}
const renamed = source
  .replaceAll("cutoff", "boundary")
  .replaceAll("let i", "let index")
  .replaceAll("i <", "index <")
  .replaceAll("i++", "index++")
  .replaceAll("[i]", "[index]");
writeFileSync("tmp/renamed.js", renamed);
const positive = spawnSync(process.execPath, ["lower.mjs", "tmp/renamed.js", "check.js"]);
assert.equal(positive.status, 0, positive.stderr.toString());
console.log("AST lowering accepts alpha-renaming and rejects 10 out-of-contract sources");
