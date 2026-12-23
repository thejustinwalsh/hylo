import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import { identityPass } from "../src/pass.ts";

describe("identityPass", () => {
  it("is named 'identity' and returns the source file unchanged", () => {
    expect(identityPass.name).toBe("identity");

    const sf = ts.createSourceFile("x.ts", "const a = 1;", ts.ScriptTarget.ES2022, true);

    // The pass needs an Artifact to build its transformer; for this contract
    // test only `sourceFile` is read, so a minimal cast-free stub is enough.
    const result = ts.transform(sf, [
      identityPass.transformer({
        program: undefined as unknown as ts.Program,
        sourceFile: sf,
        oracle: undefined as unknown as never,
        decisions: [],
      }),
    ]);

    expect(result.transformed[0]).toBe(sf);
    result.dispose();
  });
});
