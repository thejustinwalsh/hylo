import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FRONTEND_PROGRAM_SCHEMA_VERSION } from "@hylo/core";
import { integer, lowerEntry, nodeReference, parseOptions } from "../src/native.ts";

test("rejects malformed checksums without truncation", () => {
  for (const value of ["", "3.5", "5ms", "1e3", "-0", "9007199254740992", "1\n2"]) {
    expect(() => integer(value)).toThrow(/integer/);
  }
  expect(integer("-3")).toBe(-3);
  expect(integer("0")).toBe(0);
});

test("requires a source and rejects misspelled options", () => {
  expect(() => parseOptions([])).toThrow(/--entry/);
  expect(() => parseOptions(["--entry", "input.ts", "--nativ-run"])).toThrow();
  expect(parseOptions(["--entry", "input.ts", "--native-expected=-8"]).expected).toBe(-8);
});

test("named entry is lowered and evaluated by Node", () => {
  const dir = mkdtempSync(join(tmpdir(), "hylo-entry-"));
  try {
    const file = join(dir, "user input.ts");
    writeFileSync(file, "export function compute(): number { return 3 - 10; }");
    const options = parseOptions(["--entry", file, "--entry-name", "compute"]);
    const expected = nodeReference(options);
    expect(expected).toBe(-7);
    expect(lowerEntry({ ...options, expected })).toMatchObject({
      name: "native-user-input-compute",
      schemaVersion: FRONTEND_PROGRAM_SCHEMA_VERSION,
      expected,
    });
    expect(() => lowerEntry({ ...options, name: "absent" })).toThrow(/absent/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
