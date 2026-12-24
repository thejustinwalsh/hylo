// The first mention of a name in a page's text links to our page about it, or
// to the project's own site. Add a name here and every page links it.
const names = [
  // Our own pages. A page does not link to itself.
  ["μBrowser", "ubrowser.html"],
  ["Hylo bundler", "bundler.html"],
  ["shader compiler", "shaders.html"],
  ["native compiler", "native.html"],
  ["TypeScript optimizer", "optimizer.html"],
  ["Hylo optimizer", "optimizer.html"],
  ["Test262", "test262.html", "https://github.com/tc39/test262"],
  // Other projects and standards.
  ["Blitz", "https://github.com/DioxusLabs/blitz"],
  ["Bun", "https://bun.com"],
  ["Cargo", "https://doc.rust-lang.org/cargo/"],
  ["Chrome", "https://www.google.com/chrome/"],
  ["DXC", "https://github.com/microsoft/DirectXShaderCompiler"],
  ["DXIL", "https://github.com/microsoft/DirectXShaderCompiler/blob/main/docs/DXIL.rst"],
  ["GLSL", "https://github.com/KhronosGroup/GLSL"],
  ["Google Fonts", "https://fonts.google.com"],
  ["Hermes", "https://github.com/facebook/hermes"],
  ["HLSL", "https://learn.microsoft.com/en-us/windows/win32/direct3dhlsl/dx-graphics-hlsl"],
  ["Homebrew", "https://brew.sh"],
  ["JSX", "https://react.dev/learn/writing-markup-with-jsx"],
  ["LLVM", "https://llvm.org"],
  ["Match-3D", "https://github.com/thejustinwalsh/hylo/tree/HEAD/examples/match-3d"],
  ["Metal", "https://developer.apple.com/metal/"],
  ["MLIR", "https://mlir.llvm.org"],
  ["MSL", "https://developer.apple.com/metal/Metal-Shading-Language-Specification.pdf"],
  ["Node", "https://nodejs.org"],
  ["npm", "https://www.npmjs.com"],
  ["OrbitControls", "https://threejs.org/docs/pages/OrbitControls.html"],
  ["Perry", "https://github.com/PerryTS/perry"],
  ["Rollup", "https://rollupjs.org"],
  ["Rust", "https://www.rust-lang.org"],
  ["SPIR-V", "https://www.khronos.org/spirv/"],
  ["SPIRV-Cross", "https://github.com/KhronosGroup/SPIRV-Cross"],
  ["three.js", "https://threejs.org"],
  ["TSL", "https://threejs.org/docs/pages/TSL.html"],
  ["TypeScript", "https://www.typescriptlang.org"],
  ["Vite", "https://vite.dev"],
  ["Vulkan", "https://www.vulkan.org"],
  ["WebGL", "https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API"],
  ["WebGPU", "https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API"],
  ["wgpu", "https://github.com/gfx-rs/wgpu"],
  ["Xcode", "https://developer.apple.com/xcode/"],
  ["Zig", "https://ziglang.org"],
];

const targets = new Map(names.map(([name, ...links]) => [name, links]));
const pattern = new RegExp(
  "(?<![\\w-])(?:" +
    [...targets.keys()]
      .sort((a, b) => b.length - a.length)
      .map((name) => name.replaceAll(".", "\\."))
      .join("|") +
    ")(?![\\w-])",
  "g",
);
const text = new Set(["p", "li", "td", "dd"]);
const skip = new Set(["a", "code", "pre", "button", "summary", "nav", "footer", "script", "style"]);

/** Link the names in the text of a page. `file` is the page's own name, as in "bundler.html". */
export function linkNames(html, file) {
  const linked = new Set();
  // A name that the text already links by hand needs no second link. The menu does not count.
  const body = html.replace(/<(nav|footer)\b[\s\S]*?<\/\1>/g, "");
  for (const [, label] of body.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g))
    if (targets.has(label)) linked.add(label);
  const open = [];
  return html
    .split(/(<!--[\s\S]*?-->|<(?:script|style)\b[\s\S]*?<\/(?:script|style)>|<[^>]+>)/)
    .map((part, i) => {
      if (i % 2) {
        const [, close, tag] = /^<(\/?)([a-z][\w-]*)/i.exec(part) ?? [];
        if (!text.has(tag) && !skip.has(tag)) return part;
        if (close) open.splice(open.lastIndexOf(tag), 1);
        else if (!/<\/(script|style)>$/.test(part)) open.push(tag);
        return part;
      }
      if (!open.some((tag) => text.has(tag)) || open.some((tag) => skip.has(tag))) return part;
      return part.replace(pattern, (name) => {
        const link = targets.get(name).find((target) => target !== file);
        if (linked.has(name) || !link) return name;
        linked.add(name);
        return `<a href="${link}">${name}</a>`;
      });
    })
    .join("");
}
