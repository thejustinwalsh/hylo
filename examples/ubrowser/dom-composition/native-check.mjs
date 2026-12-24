import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "parse5";
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

// The current experimental profile checks the vocabulary of the GPU fixture.
// A successful check is admission to the native tests, never a compatibility score.
const tags = new Set([
  "html",
  "head",
  "meta",
  "title",
  "style",
  "link",
  "body",
  "main",
  "section",
  "div",
  "header",
  "footer",
  "aside",
  "p",
  "span",
  "button",
  "canvas",
  "script",
]);
const length = String.raw`(?:0|[+-]?(?:\d+\.?\d*|\.\d+)(?:px|%))`;
const size = new RegExp(`^${length}$`);
const spacing = new RegExp(`^${length}(?:\\s+${length}){0,3}$`);
const color = /^(?:#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|black|white|blue|lime|transparent)$/i;
const properties = new Map([
  ["display", /^(block|flex|none)$/],
  ["position", /^(static|relative|absolute)$/],
  ["width", size],
  ["height", size],
  ["min-width", size],
  ["gap", size],
  ["top", size],
  ["left", size],
  ["bottom", size],
  ["right", size],
  ["margin", spacing],
  ["padding", spacing],
  ["box-sizing", /^(border-box|content-box)$/],
  ["flex", /^(?:1|1\s+1\s+0(?:px|%)?|none)$/],
  ["flex-direction", /^(row|column)$/],
  ["flex-wrap", /^(nowrap|wrap)$/],
  ["align-items", /^(stretch|center|flex-start|flex-end)$/],
  ["justify-content", /^(center|flex-start|flex-end|space-between)$/],
  ["z-index", /^-?\d+$/],
  ["color", color],
  ["background-color", color],
  ["background", color],
  ["border", /^0(?:px)?$/],
  ["border-radius", spacing],
  ["font-size", size],
  ["overflow", /^(visible|hidden)$/],
  ["pointer-events", /^(auto|none)$/],
]);

function checkSelector(selector) {
  try {
    let valid = true;
    selectorParser()
      .astSync(selector)
      .walk((node) => {
        const basic = ["selector", "tag", "class", "id", "comment", "universal"].includes(
          node.type,
        );
        const combinator = node.type === "combinator" && ["", ">"].includes(node.value.trim());
        if (!basic && !combinator) valid = false;
      });
    return valid;
  } catch {
    return false;
  }
}

export function lintNativeCss(css, file, origin = { line: 1, column: 1 }) {
  const diagnostics = [];
  const report = (code, message, { line = 1, column = 1 } = {}) => {
    diagnostics.push({
      code,
      message,
      file,
      line: origin.line + line - 1,
      column: column + (line === 1 ? origin.column - 1 : 0),
    });
  };
  let sheet;
  try {
    sheet = postcss.parse(css, { from: file });
  } catch (error) {
    report("CSS_PARSE", error.reason ?? error.message, error);
    return diagnostics;
  }
  sheet.walkAtRules((rule) => {
    report("CSS_AT_RULE", `@${rule.name} is outside the checked native profile`, rule.source.start);
  });
  sheet.walkRules((rule) => {
    if (!checkSelector(rule.selector))
      report(
        "CSS_SELECTOR",
        `Selector ${rule.selector} is outside the checked native profile`,
        rule.source.start,
      );
  });
  sheet.walkDecls((declaration) => {
    const property = declaration.prop.toLowerCase();
    const accepted = properties.get(property);
    if (!accepted?.test(declaration.value.trim())) {
      report(
        "CSS_DECLARATION",
        `${property}: ${declaration.value} is outside the checked native profile`,
        declaration.source.start,
      );
    }
  });
  return diagnostics;
}

export function inspectNativeHtml(html, file) {
  const diagnostics = [];
  const stylesheets = [];
  const canvases = [];
  const report = (code, message, location) => {
    diagnostics.push({
      code,
      message,
      file,
      line: location?.startLine ?? 1,
      column: location?.startCol ?? 1,
    });
  };
  const doc = parse(html, {
    sourceCodeLocationInfo: true,
    onParseError(error) {
      report("HTML_PARSE", error.code, error);
    },
  });
  function visit(node) {
    const location = node.sourceCodeLocation;
    if (node.tagName && location) {
      if (!tags.has(node.tagName))
        report("HTML_ELEMENT", `<${node.tagName}> is outside the checked native profile`, location);
      if (node.tagName === "canvas") canvases.push(location);
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      for (const [name, value] of attrs) {
        const attributeLocation = location.attrs?.[name] ?? location;
        if (name.startsWith("on"))
          report(
            "HTML_HANDLER",
            `${name} inline handlers are outside the checked native profile`,
            attributeLocation,
          );
        if (name === "style") {
          const inline = lintNativeCss(value, file);
          for (const diagnostic of inline)
            report(diagnostic.code, diagnostic.message, attributeLocation);
        }
      }
      if (node.tagName === "style") {
        const content = node.childNodes.map((child) => child.value ?? "").join("");
        diagnostics.push(
          ...lintNativeCss(content, file, {
            line: location.startTag.endLine,
            column: location.startTag.endCol,
          }),
        );
      }
      if (
        node.tagName === "link" &&
        attrs.get("rel")?.toLowerCase().split(/\s+/).includes("stylesheet")
      ) {
        stylesheets.push({ href: attrs.get("href"), location });
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
  }
  visit(doc);
  if (canvases.length !== 1) {
    report(
      "HTML_CANVAS_COUNT",
      canvases.length === 0
        ? "No static canvas found. Runtime-created canvases are outside the checked native profile"
        : `Expected one canvas in the HTML document, found ${canvases.length}`,
      canvases[1],
    );
  }
  return { diagnostics, stylesheets };
}

export function checkNativeDocument(file, { root = dirname(resolve(file)), base = "/" } = {}) {
  const { diagnostics, stylesheets } = inspectNativeHtml(readFileSync(file, "utf8"), file);
  const documentPath = relative(root, resolve(file)).replaceAll("\\", "/");
  const origin = "https://hylo-game.invalid";
  const appBase = new URL(base === "./" || base === "" ? "/" : base, origin);
  const documentUrl = new URL(documentPath, appBase);
  for (const { href, location } of stylesheets) {
    try {
      if (!href) throw new Error("missing href");
      const link = new URL(href, documentUrl);
      if (link.origin !== appBase.origin || !link.pathname.startsWith(appBase.pathname))
        throw new Error("stylesheet is outside the bundled app");
      const cssFile = realpathSync(
        resolve(root, decodeURIComponent(link.pathname.slice(appBase.pathname.length))),
      );
      const fromRoot = relative(realpathSync(root), cssFile);
      if (isAbsolute(fromRoot) || fromRoot.split(sep)[0] === "..")
        throw new Error("stylesheet is outside the bundled app");
      diagnostics.push(...lintNativeCss(readFileSync(cssFile, "utf8"), cssFile));
    } catch (error) {
      diagnostics.push({
        code: "CSS_STYLESHEET",
        message: `Cannot verify stylesheet ${href ?? ""}: ${error.code ?? error.message}`,
        file,
        line: location.startLine,
        column: location.startCol,
      });
    }
  }
  return diagnostics;
}

export function formatNativeDiagnostics(diagnostics) {
  return diagnostics
    .map(({ file, line, column, code, message }) => `${file}:${line}:${column} ${code} ${message}`)
    .join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const warningsOnly = args[0] === "--warn";
  const files = warningsOnly ? args.slice(1) : args;
  if (!files.length) {
    console.error("Usage: node native-check.mjs [--warn] index.html [style.css ...]");
    process.exitCode = 2;
  } else {
    const diagnostics = files.flatMap((file) =>
      file.endsWith(".css")
        ? lintNativeCss(readFileSync(file, "utf8"), file)
        : checkNativeDocument(file),
    );
    if (diagnostics.length) {
      console.error(formatNativeDiagnostics(diagnostics));
      if (!warningsOnly) process.exitCode = 1;
    } else {
      console.log(`${files.join(", ")} passes the experimental native document profile`);
    }
  }
}
