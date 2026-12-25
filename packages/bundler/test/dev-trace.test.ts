import { transformWithEsbuild } from "vite";
import { expect, it } from "vitest";
import { readableTrace, takeMap } from "../src/dev-trace.ts";

it("names the lines of the source, and leaves out the app's own", async () => {
  const source =
    "interface A {\n  b: number;\n}\nexport const run = (a: A) => {\n  throw a.b;\n};\n";
  const { code, map } = await transformWithEsbuild(source, "main.ts", { sourcemap: true });
  const served =
    code +
    "\n//# sourceMappingURL=data:application/json;base64," +
    Buffer.from(JSON.stringify(map)).toString("base64") +
    "\n";
  const taken = takeMap(served);
  expect(taken.code).toBe(code);
  const row = code.split("\n").findIndex((line) => line.includes("throw")) + 1;
  const text = `TypeError: no
    at ?anon_0_run (http://localhost:5173/src/main.ts?t=1:${row}:3)
    at anonymous (http://localhost:5173/@fs/game/lib.js:7:8)
    at apply (native)
    at next (http://localhost:5173/@vite/client:4:1)
    at resume (address at InternalBytecode.js:1:27960)
    at anonymous (address at /a/hot.app/app.hbc:1:5)`;
  const maps = new Map([["/src/main.ts?t=1", taken.map!]]);
  expect(readableTrace(text, "http://localhost:5173", maps)).toBe(`TypeError: no
    at run (src/main.ts:5:3)
    at /game/lib.js:7:8`);
  expect(readableTrace("plain\n text", "http://localhost:5173", maps)).toBe("plain\n text");
});
