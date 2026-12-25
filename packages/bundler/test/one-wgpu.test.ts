import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

/** The dependency lines of a Cargo.toml. */
function dependencies(crate: string): string[] {
  const text = readFileSync(new URL(`../../host/${crate}/Cargo.toml`, import.meta.url), "utf8");
  return text
    .split("[dependencies]\n")[1]!
    .split("\n\n")[0]!
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
}

test("one-wgpu has every dependency of blitz-dom, because it compiles the same sources", () => {
  expect(dependencies("one-wgpu")).toEqual(expect.arrayContaining(dependencies("blitz-dom")));
});
