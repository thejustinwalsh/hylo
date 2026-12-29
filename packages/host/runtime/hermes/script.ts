// Hermes needs a function for top-level await. Bun can print a multiline
// string with "export" at the start of a line. Parse suspicious bundles in
// the actual wrapper so strings and comments cannot impersonate syntax.
export function hermesScript(code: string): string {
  const script = `(async function () {\n${code}\n})();\n`;
  if (/^\s*(import|export)\b/m.test(code)) {
    new Bun.Transpiler({ loader: "js" }).scan(script);
  }
  return script;
}
