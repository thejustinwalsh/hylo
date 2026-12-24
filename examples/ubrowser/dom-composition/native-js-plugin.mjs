const documentCalls = new Set([
  "document.getElementById",
  "document.querySelector",
  "document.querySelectorAll",
  "document.createElement",
  "document.createElementNS",
  "document.createTextNode",
]);
const browserCalls = new Set(["matchMedia", "getComputedStyle", "document.exitFullscreen"]);
const browserProperties = new Set([
  "navigator.maxTouchPoints",
  "navigator.clipboard",
  "navigator.serviceWorker",
  "document.fullscreenElement",
  "localStorage",
  "sessionStorage",
]);
const browserConstructors = new Set([
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "OffscreenCanvas",
  "Image",
  "XMLHttpRequest",
  "DOMParser",
]);
const domProperties = new Set(["document.head", "document.documentElement"]);
const domMutations = new Set([
  "innerHTML",
  "outerHTML",
  "textContent",
  "style",
  "dataset",
  "classList",
]);

function binding(source, identifier) {
  for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
}

function memberName(node) {
  if (!node.computed) return node.property.name;
  if (typeof node.property.value === "string") return node.property.value;
}

function globalPath(source, node) {
  if (node?.type === "Identifier" && !binding(source, node)?.defs.length) return node.name;
  if (node?.type !== "MemberExpression") return undefined;
  const object = globalPath(source, node.object);
  const property = memberName(node);
  if (!object || !property) return undefined;
  return object === "globalThis" || object === "window" ? property : `${object}.${property}`;
}

function directDomCall(source, node) {
  // Handle only a direct call or a single, statically initialized const alias.
  if (node.type === "Identifier") {
    const [def] = binding(source, node)?.defs ?? [];
    node = def?.type === "Variable" && def.parent.kind === "const" ? def.node.init : undefined;
  }
  if (node?.type !== "CallExpression") return undefined;
  const path = globalPath(source, node.callee);
  if (documentCalls.has(path)) return { path, argument: node.arguments[0]?.value };
}

function usesThreeWebGLRenderer(source, callee) {
  const receiver = callee.type === "MemberExpression" ? callee.object : callee;
  if (receiver.type !== "Identifier") return false;
  const [def] = binding(source, receiver)?.defs ?? [];
  if (def?.type !== "ImportBinding" || def.parent.source.value !== "three") return false;
  if (callee.type === "MemberExpression") {
    return def.node.type === "ImportNamespaceSpecifier" && memberName(callee) === "WebGLRenderer";
  }
  return def.node.type === "ImportSpecifier" && def.node.imported.name === "WebGLRenderer";
}

export const nativeRuntime = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      renderer:
        "graphics: Three.js WebGLRenderer requires a WebGL backend. The checked native target supplies WebGPU.",
      canvasContext:
        "graphics: Canvas context '{{feature}}' requires a separate provider on the checked native target.",
      document:
        "document: {{feature}} needs the JavaScript-to-Blitz document bridge on the native target.",
      service:
        "browser-service: {{feature}} is outside the checked native host. Verify an explicit fallback or provider.",
      framework:
        "document: {{feature}} expects a DOM renderer. Test this UI in a webview or against a compatible native DOM bridge.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const report = (node, messageId, feature) =>
      context.report({ node, messageId, data: { feature } });
    return {
      ImportDeclaration(node) {
        if (/^react-dom(?:\/|$)/.test(node.source.value))
          report(node.source, "framework", node.source.value);
      },
      NewExpression(node) {
        if (usesThreeWebGLRenderer(source, node.callee)) {
          report(node.callee, "renderer");
          return;
        }
        const path = globalPath(source, node.callee);
        if (browserConstructors.has(path)) report(node.callee, "service", path);
      },
      CallExpression(node) {
        const path = globalPath(source, node.callee);
        if (documentCalls.has(path)) report(node.callee, "document", path);
        if (browserCalls.has(path)) report(node.callee, "service", path);
        if (node.callee.type !== "MemberExpression" || memberName(node.callee) !== "getContext")
          return;
        const contextType = node.arguments[0]?.value;
        if (
          !["2d", "webgl", "webgl2", "experimental-webgl", "bitmaprenderer"].includes(contextType)
        )
          return;
        const dom = directDomCall(source, node.callee.object);
        if (dom?.path === "document.createElement" && dom.argument === "canvas") {
          report(node.callee, "canvasContext", contextType);
        }
      },
      MemberExpression(node) {
        const path = globalPath(source, node);
        if (domProperties.has(path)) report(node, "document", path);
        if (browserProperties.has(path)) report(node, "service", path);
        if (
          node.object.type === "Identifier" &&
          browserProperties.has(globalPath(source, node.object))
        ) {
          report(node, "service", node.object.name);
        }
        const name = memberName(node);
        if (domMutations.has(name) && directDomCall(source, node.object)) {
          report(node, "document", name);
        }
      },
    };
  },
};

export default {
  meta: { name: "hylo-native-compat" },
  rules: { "native-runtime": nativeRuntime },
};
