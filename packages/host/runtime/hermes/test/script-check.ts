import assert from "node:assert/strict";
import { hermesScript } from "../script.ts";

const code = "const text = `example\nexport default 1\nimport x from 'test'`;\nawait f(text);";
assert.equal(hermesScript(code), "(async function () {\n" + code + "\n})();\n");
assert.doesNotThrow(() => hermesScript("/*\nexport {}\n*/\nimport('lazy');"));
for (const source of ["import 'external';", "export default 1;", "  export {}"]) {
  assert.throws(() => hermesScript(source));
}
