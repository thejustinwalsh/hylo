import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// Golden output from running the fixed inputs on Node. Preserve all printed digits.
const expected = {
  accumulate: "sum:49950000000",
  array_read: "sum:49999995000000",
  array_write: "checksum:9999999",
  fibonacci: "fib(40):102334155",
  json_roundtrip: "checksum:53735550",
  loop_data_dependent: "sum:2.5507960482823666",
  loop_overhead: "sum:100000000",
  math_intensive: "result:19.30474921829397",
  nested_loops: "sum:26991000000",
  object_create: "sum:1000000000000",
};

type Kernel = keyof typeof expected;

export function checkOutput(name: Kernel, output: string): string {
  const lines = output.replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
  assert.equal(lines.length, 2, name + " must print its label and one result");
  const fields = lines[0]!.split(":");
  assert.equal(fields.length, 2);
  const [label, elapsed] = fields;
  assert.equal(label, name);
  assert.match(elapsed ?? "", /^-?\d+$/);
  assert.equal(lines[1], expected[name], name + " checksum mismatch");
  return name + " " + lines[1];
}

export function checkSynthetic(): string[] {
  if ("bun" in process.versions) throw new Error("Run this check with Node.");
  const root = join(import.meta.dirname, "synthetic");
  const names = Object.keys(expected) as Kernel[];
  const inputs = readdirSync(root).filter((file) => file.endsWith(".ts"));
  assert.deepEqual(new Set(inputs), new Set(names.map((name) => name + ".ts")));
  // Release each input's arrays before starting the next one.
  return names.map((name) => {
    const stdout = execFileSync(process.execPath, [join(root, name + ".ts")], {
      encoding: "utf8",
      timeout: 30_000,
    });
    return checkOutput(name, stdout);
  });
}

if (import.meta.main) {
  for (const result of checkSynthetic()) console.log(result);
}
