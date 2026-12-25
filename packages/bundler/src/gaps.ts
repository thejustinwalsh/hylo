// Finds what a native app cannot do like a browser, so that a build can say
// where the game uses it and what to change. CSS that the build rewrites
// (dom-composition/native-css.mjs) is not reported. `css-cases.mjs` compares each
// CSS feature here with Chrome.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import postcss from "postcss";
import ts from "typescript";
import { soundGaps } from "./sounds.ts";
import { missingApis, missingMethods } from "./missing-apis.ts";

export interface Gap {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** What the game uses, such as `border-image`. */
  readonly feature: string;
  /** What happens in the app, and what to use instead. */
  readonly advice: string;
}

/** Where a piece of code starts in its file. */
interface Place {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

type Report = (line: number, column: number, feature: string, advice: string) => void;

/** Collects gaps of a piece of code, whose lines and columns start at 1. */
const reporter =
  ({ file, line, column }: Place, gaps: Gap[]): Report =>
  (atLine, atColumn, feature, advice) =>
    void gaps.push({
      file,
      line: line + atLine - 1,
      column: atLine === 1 ? column + atColumn - 1 : atColumn,
      feature,
      advice,
    });

const declarations: readonly (readonly [RegExp, RegExp, string, string])[] = [
  [
    /^grid-template(-columns|-rows)?$|^grid$/,
    /\bsubgrid\b/,
    "subgrid",
    "The element gets tracks of its own. Repeat the parent's track sizes.",
  ],
  [
    /^container(-type|-name)?$/,
    /^(?!none$|normal$)/,
    "container queries",
    "Rules in @container never apply. Use @media, or a class.",
  ],
  [
    /./,
    /\d(cqw|cqh|cqi|cqb|cqmin|cqmax)\b/,
    "container query units",
    "They measure the window. Use %, vw or vh.",
  ],
  [
    /^(-webkit-)?transform$|^rotate$/,
    /\b(rotate[xy]|rotate3d|matrix3d|perspective)\(|^[xy]\s+-?[\d.]/i,
    "3D transforms",
    "The element is drawn flat. Use a 2D transform such as scaleX().",
  ],
  [
    /^(-webkit-)?border-image(-source)?$/,
    /^(?!none$|initial$|unset$)/,
    "border-image",
    "The image is not drawn. Use a background on a wrapper.",
  ],
  [
    /^background-blend-mode$/,
    /^(?!normal$)/,
    "background-blend-mode",
    "The layers are not blended. Put them in separate elements with mix-blend-mode.",
  ],
  [
    /^background(-attachment)?$/,
    /\bfixed\b/,
    "fixed backgrounds",
    "The background moves with its element. Put it on a fixed element.",
  ],
  [
    /^-webkit-text-stroke(-width)?$/,
    /^(?!0(px)?$)/,
    "-webkit-text-stroke",
    "The outline is not drawn. Use text-shadow.",
  ],
  [
    /^writing-mode$/,
    /^(vertical|sideways)-/,
    "vertical text",
    "The text stays horizontal. Rotate the element.",
  ],
  [
    /^(-webkit-)?(backdrop-)?filter$/,
    /\burl\(/,
    "a filter from an SVG",
    "The filter does nothing. Use CSS filter functions.",
  ],
  [
    /^offset-path$/,
    /^(?!none$)/,
    "offset-path",
    "The element does not move along the path. Animate its transform.",
  ],
  [
    /^(background|background-image|content|list-style|list-style-image|cursor)$/,
    /\bimage-set\(/,
    "image-set()",
    "The image is not drawn. Use url().",
  ],
  [
    /^cursor$/,
    /\burl\([^)]*(\.(svg|cur|ani)\b|image\/svg)/,
    "a cursor from an SVG, CUR or ANI file",
    "The pointer has the shape that follows the image. Use a PNG file.",
  ],
  [
    /^(anchor-name|position-anchor|position-area)$/,
    /^(?!none$|auto$)/,
    "anchor positioning",
    "The element is not placed. Use absolute positions in a common parent.",
  ],
];

const pseudoElements: Record<string, string> = {
  "first-letter": "The first letter looks like the rest. Wrap it in a span.",
  "first-line": "The first line looks like the rest. Wrap it in a span.",
  marker: "The marker keeps the color of the text. Draw it with ::before.",
};

/** Gaps of a style sheet. One that cannot be parsed, such as Sass with its own syntax, has none. */
export function cssGaps(css: string, place: Place | string): Gap[] {
  const gaps: Gap[] = [];
  const report = reporter(
    typeof place === "string" ? { file: place, line: 1, column: 1 } : place,
    gaps,
  );
  let root: postcss.Root;
  try {
    root = postcss.parse(css);
  } catch {
    return [];
  }
  root.walk((node) => {
    const { line, column } = node.source!.start!;
    if (node.type === "decl") {
      const name = node.prop.toLowerCase();
      for (const [property, value, feature, advice] of declarations)
        if (property.test(name) && value.test(node.value)) report(line, column, feature, advice);
      const { selector = "" } = node.parent as Partial<postcss.Rule>;
      if (name === "content" && /\burl\(/.test(node.value) && !/:(before|after)\b/i.test(selector))
        report(line, column, "an image in content", replaced);
    } else if (node.type === "rule") {
      for (const [, name] of node.selector.matchAll(/::?(first-letter|first-line|marker)\b/gi))
        report(line, column, "::" + name!.toLowerCase(), pseudoElements[name!.toLowerCase()]!);
    } else if (node.type === "atrule" && node.name.toLowerCase() === "container")
      report(line, column, "container queries", declarations[1]![3]);
  });
  return gaps;
}

const replaced = "The element shows its own content. Use an img element, or ::before.";
const notDrawn = "The app does not draw it.";
const elements: Record<string, string> = {
  video: notDrawn + " Use an image, or draw the scene in the canvas.",
  iframe: notDrawn + " Open the page with a link.",
};
const inputs: Record<string, string> = {
  color: notDrawn + " Use buttons.",
  date: notDrawn + " Use a text field.",
  file: "It cannot choose a file.",
};

function elementGap(
  name: string,
  attribute: (name: string) => string | undefined,
): [string, string] | undefined {
  const advice = Object.hasOwn(elements, name) ? elements[name] : undefined;
  if (advice) return [`<${name}>`, advice];
  if (name === "select" && (attribute("multiple") !== undefined || Number(attribute("size")) > 1))
    return ["<select> as a list", "It shows as a menu with one choice. Use checkboxes or buttons."];
  if (name === "audio" && attribute("controls") !== undefined)
    return [
      "<audio controls>",
      "The app does not draw the controls. Use buttons that call play().",
    ];
  if (name !== "input") return undefined;
  const type = attribute("type")?.toLowerCase() ?? "";
  return Object.hasOwn(inputs, type) ? [`<input type="${type}">`, inputs[type]!] : undefined;
}

/** The place at an offset of a text that starts at `place`. */
function placeAt(text: string, offset: number, place: Place): Place {
  const before = text.slice(0, offset).split("\n");
  const column = before.at(-1)!.length + 1;
  return before.length === 1
    ? { ...place, column: place.column + column - 1 }
    : { ...place, line: place.line + before.length - 1, column };
}

/** Gaps of a page, or of HTML in a script. */
export function htmlGaps(source: string, place: Place | string): Gap[] {
  const start = typeof place === "string" ? { file: place, line: 1, column: 1 } : place;
  const gaps: Gap[] = [];
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  let html = source.replace(/<!--[\s\S]*?-->/g, blank);
  html = html.replace(
    /(<(style|script)\b([^>]*)>)([\s\S]*?)(?=<\/\2\s*>)/gi,
    (all, open: string, tag: string, attributes: string, content: string, offset: number) => {
      const at = placeAt(source, offset + open.length, start);
      if (tag.toLowerCase() === "style") gaps.push(...cssGaps(content, at));
      else if (
        /^$|^module$|javascript/i.test(/\btype\s*=\s*["']?([^\s"']*)/i.exec(attributes)?.[1] ?? "")
      )
        gaps.push(...scriptGaps(content, at));
      return open + blank(content);
    },
  );
  for (const tag of html.matchAll(/<([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi)) {
    const attribute = (name: string) => {
      const found = new RegExp(
        `\\s${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))|(?=[\\s/]|$))`,
        "i",
      ).exec(tag[2]!);
      return found ? (found[1] ?? found[2] ?? found[3] ?? "") : undefined;
    };
    const at = placeAt(source, tag.index, start);
    const name = tag[1]!.toLowerCase();
    if (
      name === "details" &&
      !/^[^]*?<summary\b/i.test(html.slice(tag.index).split(/<\/details/i)[0]!)
    )
      reporter(at, gaps)(
        1,
        1,
        "<details> without a <summary>",
        "Nothing opens it. Add a <summary>.",
      );
    if (/^(true|plaintext-only|)$/.test(attribute("contenteditable") ?? "false"))
      reporter(at, gaps)(1, 1, "contenteditable", "Nobody can type in it. Use a text area.");
    if (name === "a" && attribute("download") !== undefined)
      reporter(at, gaps)(1, 1, "a link that saves a file", "The app cannot save the file.");
    const gap = elementGap(name, attribute);
    if (gap) reporter(at, gaps)(1, 1, ...gap);
    const style = attribute("style");
    if (style)
      for (const { feature, advice } of cssGaps(`a{${style}}`, ""))
        reporter(at, gaps)(1, 1, feature, advice);
  }
  return gaps;
}

const GLOBALS = new Set(["window", "self", "globalThis"]);
/** Whether a value can be tested before it is used, in `if (a)`, `a && b`, `a ? b : c` or `!a`. */
function isCondition(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent)) return parent.expression === node;
  if (ts.isConditionalExpression(parent)) return parent.condition === node;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isTypeOfExpression(parent)) return true;
  if (!ts.isBinaryExpression(parent)) return false;
  const { kind } = parent.operatorToken;
  if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken)
    return parent.left === node || isCondition(parent);
  return (
    kind === ts.SyntaxKind.QuestionQuestionToken ||
    kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    kind === ts.SyntaxKind.EqualsEqualsToken ||
    kind === ts.SyntaxKind.ExclamationEqualsToken
  );
}

/** Gaps of a script. A name that the script declares or tests for is not reported. */
export function scriptGaps(code: string, place: Place | string): Gap[] {
  const start = typeof place === "string" ? { file: place, line: 1, column: 1 } : place;
  const { file } = start;
  const kind = /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const gaps: Gap[] = [];
  const found: { name: string; gap: Gap }[] = [];
  const declared = new Set<string>();
  const tested = new Set<string>();
  const report = (node: ts.Node, name: string, feature: string, advice: string) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    const list: Gap[] = [];
    reporter(start, list)(line + 1, character + 1, feature, advice);
    found.push({ name, gap: list[0]! });
  };

  /** The path of a value from the global object, such as `navigator.clipboard`. */
  const path = (node: ts.Expression): string | undefined => {
    if (ts.isIdentifier(node)) return node.text;
    if (!ts.isPropertyAccessExpression(node)) return undefined;
    const object = path(node.expression);
    if (object === undefined) return undefined;
    return GLOBALS.has(object) ? node.name.text : `${object}.${node.name.text}`;
  };
  const visit = (node: ts.Node): void => {
    // Types name browser APIs without using them.
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node)) return;
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names = node.importClause?.namedBindings;
      if (node.moduleSpecifier.text === "three" && names && ts.isNamedImports(names))
        for (const { name, propertyName } of names.elements)
          if ((propertyName ?? name).text === "WebGLRenderer")
            report(name, "", "WebGLRenderer", webgl);
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isImportClause(node) ||
        ts.isNamespaceImport(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    )
      declared.add(node.name.text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      ts.isStringLiteralLike(node.left)
    )
      tested.add(node.left.text);
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const name = path(node);
      const own = ts.isPropertyAccessExpression(node) ? node.name.text : node.text;
      const optional =
        (ts.isPropertyAccessExpression(node.parent) || ts.isCallExpression(node.parent)) &&
        node.parent.expression === node &&
        !!node.parent.questionDotToken;
      if (optional || isCondition(node)) tested.add(own);
      const isValue =
        !ts.isIdentifier(node) ||
        !(
          (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
          ((ts.isPropertyAssignment(node.parent) ||
            ts.isMethodDeclaration(node.parent) ||
            ts.isPropertyDeclaration(node.parent) ||
            ts.isPropertySignature(node.parent) ||
            ts.isJsxAttribute(node.parent)) &&
            node.parent.name === node)
        );
      if (name && isValue && Object.hasOwn(missingApis, name))
        report(node, own, name, missingApis[name]!);
      if (ts.isPropertyAccessExpression(node)) {
        if (Object.hasOwn(missingMethods, own))
          report(node.name, own, own + "()", missingMethods[own]!);
        if (own === "WebGLRenderer") report(node.name, "", own, webgl);
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const method = node.expression.name.text;
      const [{ text }] = node.arguments as unknown as [ts.StringLiteralLike];
      if (method === "getContext" && /^(experimental-)?webgl2?$/.test(text))
        report(node.arguments[0], "", `a ${text} context`, webgl);
      if (method === "createElement") {
        const gap = elementGap(text.toLowerCase(), () => undefined);
        if (gap) report(node.arguments[0], "", ...gap);
      }
    }
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      ts.isIdentifier(node.tagName)
    ) {
      const attribute = (name: string) => {
        for (const property of node.attributes.properties)
          if (ts.isJsxAttribute(property) && property.name.getText(source) === name) {
            const { initializer } = property;
            return initializer && ts.isStringLiteral(initializer) ? initializer.text : "?";
          }
        return undefined;
      };
      const gap = elementGap(node.tagName.text, attribute);
      if (gap) report(node, "", ...gap);
    }
    // Pages often write their HTML and styles in template strings.
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = node.getText(source);
      if (/<[a-z][^>]*>/i.test(text)) {
        const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
        const at = {
          file,
          line: start.line + line,
          column: line ? character + 1 : start.column + character,
        };
        gaps.push(...htmlGaps(text, at));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const { name, gap } of found)
    if (
      !name ||
      !(tested.has(name) || declared.has(name) || declared.has(gap.feature.split(".")[0]!))
    )
      gaps.push(gap);
  return gaps;
}
const webgl = "The app draws with WebGPU only. Use WebGPURenderer from three/webgpu.";

/** Gaps of one source file of the game, by its extension. */
export function sourceGaps(file: string, source: string): Gap[] {
  if (/\.(css|scss|less|pcss|postcss)$/i.test(file)) return cssGaps(source, file);
  if (/\.(html?|vue|svelte|astro)$/i.test(file)) return htmlGaps(source, file);
  if (/\.[cm]?[jt]sx?$/i.test(file)) return scriptGaps(source, file);
  return [];
}

/** One warning for each feature, with the places that use it. */
export function describeGaps(gaps: readonly Gap[]): string[] {
  const features = new Map<string, { advice: string; places: Set<string> }>();
  for (const { file, line, column, feature, advice } of gaps) {
    let entry = features.get(feature);
    if (!entry) features.set(feature, (entry = { advice, places: new Set() }));
    entry.places.add(`${file}:${line}:${column}`);
  }
  return [...features].map(([feature, { advice, places }]) => {
    const [first, second, third, ...rest] = places;
    const shown = [first, second, third].filter(Boolean).join(", ");
    return `warning: ${feature}: ${advice} (${shown}${rest.length ? ` and ${rest.length} more` : ""})`;
  });
}

/** Gaps in the game's own files. Packages are left out, since they test for what they use. */
export function gameGaps(root: string, files: Iterable<string>): Gap[] {
  const gaps: Gap[] = [];
  for (const path of new Set([join(root, "index.html"), ...files])) {
    if (/[\\/]node_modules[\\/]/.test(path) || !existsSync(path) || !statSync(path).isFile())
      continue;
    gaps.push(
      ...sourceGaps(relative(root, path).replaceAll("\\", "/"), readFileSync(path, "utf8")),
    );
  }
  return gaps;
}

/** The files of the page in a folder, without its packages, builds and tests. */
export function sourceFiles(
  folder: string,
  skip = /^(\..*|node_modules|dist.*|build|out|public|tests?|__tests__)$/,
): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return skip.test(entry.name) ? [] : sourceFiles(path, skip);
    return /\.(test|spec|config|d)\.[^.]+$/.test(entry.name) ? [] : [path];
  });
}

/** Check the page in a folder without a build. Returns the warnings. */
export function check(root: string): string[] {
  const folder = resolve(root);
  // The files in `public` go into the app as they are.
  const all = sourceFiles(folder, /^(\..*|node_modules|dist.*|build|out|tests?|__tests__)$/);
  return describeGaps([...gameGaps(folder, sourceFiles(folder)), ...soundGaps(folder, all)]);
}
