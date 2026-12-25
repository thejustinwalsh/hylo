/** Changes what a browser's script expects of its scope and an app cannot give it. */
export function webScript(code: string): string {
  // A browser has no `process`. Libraries that Emscripten made ask for one, and then
  // load their files as on Node. Bun's compiler does not let a program remove it.
  const web = code.replace(/\btypeof process\b/g, "typeof undefined");
  // See embind.ts.
  return web.includes("readValueFromPointer") || web.includes("toWireType")
    ? web.replace(/\b([\w$]+)\(Function,/g, "$1(globalThis.hyloEmbind,")
    : web;
}
