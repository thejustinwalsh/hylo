import { describe, expect, it } from "vitest";
import { resolveWindowAccess } from "../src/window-access.ts";

const code = (source: string) => resolveWindowAccess(source).code;

describe("window access", () => {
  it.each([
    ["window.innerWidth;", "globalThis.innerWidth;"],
    ["self.fetch(url);", "fetch(url);"],
    ["window.addEventListener('resize', f);", "addEventListener('resize', f);"],
    ["window.matchMedia && window.matchMedia(q);", "globalThis.matchMedia && matchMedia(q);"],
    ["(fetch) => window.fetch(fetch);", "(fetch) => globalThis.fetch(fetch);"],
    ["window.fetch = f;", "globalThis.fetch = f;"],
    [
      "window.a = 1; window.a(); window.fetch = f; window.fetch(u);",
      "globalThis.a = 1; globalThis.a(); globalThis.fetch = f; fetch(u);",
    ],
    ["window.startGame();", "globalThis.startGame();"],
    ["window['fetch'](url);", "globalThis['fetch'](url);"],
    ["window?.fetch;", "globalThis?.fetch;"],
    ["(window).name = 1;", "(globalThis).name = 1;"],
    ["if ('GPUDevice' in window) go();", "if ('GPUDevice' in globalThis) go();"],
    ["const { fetch, name: n = 1 } = window;", "const { fetch, name: n = 1 } = globalThis;"],
    ["f(`${window.name}`);", "f(`${globalThis.name}`);"],
    ["const o = { w: window.name };", "const o = { w: globalThis.name };"],
    [
      "this.context = typeof self < 'u' ? self : null;",
      "this.context = typeof (globalThis.window ?? globalThis.hyloSelf) < 'u' ? (globalThis.window ?? globalThis.hyloSelf) : null;",
    ],
    ["f({ self });", "f({ self: (globalThis.window ?? globalThis.hyloSelf) });"],
    ["self.window.x;", "(globalThis.window ?? globalThis.hyloSelf).window.x;"],
  ])("resolves %s", (input, output) => expect(code(input)).toBe(output));

  it.each([
    "function f(window) { return window.x; }",
    "const self = this; self.x = 1;",
    "import { window } from 'jsdom'; window.x;",
    "{ let window = {}; window.x; }",
    "try {} catch (self) { self.x; }",
    "a.window.x;",
    "window = {}; var window; window.x;",
    "function f(self) { return { self }; }",
    "const { self } = a; f(self);",
    "export { a as self };",
    "const o = { window: 1 }; o.window;",
    "class A { self() {} window = 1; }",
    "'window.x'; /* window.x */ `window.x`; /window.x/;",
  ])("leaves a name that is not the global: %s", (input) => expect(code(input)).toBe(input));

  it.each([
    "listen(window);",
    "const w = window; w.x;",
    "window.self.x;",
    "typeof window !== 'undefined';",
    "const { fetch, ...rest } = window;",
    "event.target === window;",
  ])("keeps the window object when it is a value: %s", (input) => expect(code(input)).toBe(input));

  it("reports a name that is only known at run time", () => {
    const result = resolveWindowAccess("let a;\nwindow[name + 1]();\nwindow.x;");
    expect(result.dynamic).toEqual([{ line: 2, text: "window[name + 1]" }]);
    expect(result.code).toContain("window[name + 1]");
    expect(result.names).toEqual(["x"]);
  });

  it("reads the same values as the original", () => {
    const source =
      "window.a = 1; self.a++; const { a } = window; const has = 'a' in self;" +
      "{ const window = { a: 9 }; out.push(window.a); } out.push(a, has, delete window.a, window.a);";
    const run = (body: string) => {
      const scope = globalThis as Record<string, unknown>;
      const [window, self] = [scope.window, scope.self];
      const out: unknown[] = [];
      Object.assign(scope, { window: globalThis, self: globalThis, out });
      try {
        new Function(body)();
      } finally {
        Object.assign(scope, { window, self });
        delete scope.out;
      }
      return out;
    };
    expect(run(code(source))).toEqual(run(source));
    expect(run(source)).toEqual([9, 2, true, true, undefined]);
  });
});
