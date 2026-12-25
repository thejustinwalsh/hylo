// Small browser APIs that pages and libraries read without a test: the classes
// of nodes, the language, the screen and the state of the window.
import {
  DomComment,
  DomDocument,
  DomElement,
  DomFragment,
  DomNode,
  DomText,
  NodeList,
} from "./dom.ts";
import { CSSStyleDeclaration } from "./style-declaration.ts";
import { sheetClasses } from "./style-sheets.ts";
import { Range, Selection } from "./selection.ts";
import { NodeFilter } from "./tree-walker.ts";

/** A class that only answers `instanceof`, as pages cannot make such objects. */
function nodeClass(name: string, base: { prototype: object }, test: (node: DomNode) => boolean) {
  const Class = function () {
    throw new TypeError("Illegal constructor");
  };
  Object.defineProperties(Class, {
    name: { value: name },
    // A method that a library adds here must reach the elements.
    prototype: { value: base.prototype },
    [Symbol.hasInstance]: { value: (value: unknown) => value instanceof DomNode && test(value) },
  });
  return Class;
}

const tagsOf: Record<string, string> = {
  Anchor: "a",
  Body: "body",
  BR: "br",
  Button: "button",
  Details: "details",
  Dialog: "dialog",
  Div: "div",
  FieldSet: "fieldset",
  Form: "form",
  Head: "head",
  Heading: "h1 h2 h3 h4 h5 h6",
  HR: "hr",
  Html: "html",
  IFrame: "iframe",
  Input: "input",
  Label: "label",
  LI: "li",
  Link: "link",
  Meta: "meta",
  Meter: "meter",
  OList: "ol",
  OptGroup: "optgroup",
  Option: "option",
  Paragraph: "p",
  Pre: "pre",
  Progress: "progress",
  Script: "script",
  Select: "select",
  Source: "source",
  Span: "span",
  Style: "style",
  Table: "table",
  TableCell: "td th",
  TableRow: "tr",
  Template: "template",
  TextArea: "textarea",
  Title: "title",
  UList: "ul",
  Video: "video",
};

/** `Node`, `Element`, `HTMLInputElement` and the others. */
export function nodeClasses(): Record<string, unknown> {
  const classes: Record<string, unknown> = {
    NodeFilter,
    Range,
    Selection,
    NodeList,
    HTMLCollection: NodeList,
    ...sheetClasses,
    CSSStyleDeclaration,
    Document: DomDocument,
    HTMLDocument: DomDocument,
    SVGSVGElement: nodeClass(
      "SVGSVGElement",
      DomElement,
      (node) => node instanceof DomElement && node.localName === "svg",
    ),
    Node: Object.assign(
      nodeClass("Node", DomNode, () => true),
      {
        ELEMENT_NODE: 1,
        TEXT_NODE: 3,
        COMMENT_NODE: 8,
        DOCUMENT_NODE: 9,
        DOCUMENT_FRAGMENT_NODE: 11,
        DOCUMENT_POSITION_DISCONNECTED: 1,
        DOCUMENT_POSITION_PRECEDING: 2,
        DOCUMENT_POSITION_FOLLOWING: 4,
        DOCUMENT_POSITION_CONTAINS: 8,
        DOCUMENT_POSITION_CONTAINED_BY: 16,
      },
    ),
    Element: nodeClass("Element", DomElement, (node) => node instanceof DomElement),
    HTMLElement: nodeClass(
      "HTMLElement",
      DomElement,
      (node) => node instanceof DomElement && !node.isSvg,
    ),
    SVGElement: nodeClass(
      "SVGElement",
      DomElement,
      (node) => node instanceof DomElement && node.isSvg,
    ),
    Text: nodeClass("Text", DomText, (node) => node instanceof DomText),
    Comment: nodeClass("Comment", DomComment, (node) => node instanceof DomComment),
    DocumentFragment: nodeClass(
      "DocumentFragment",
      DomFragment,
      (node) => node instanceof DomFragment,
    ),
  };
  for (const [name, tags] of Object.entries(tagsOf)) {
    const names = new Set(tags.split(" "));
    classes[`HTML${name}Element`] = nodeClass(
      `HTML${name}Element`,
      DomElement,
      (node) => node instanceof DomElement && names.has(node.localName),
    );
  }
  return classes;
}

/** What the page can read about the player's system. */
export function navigatorFields(): Record<string, unknown> {
  const { locale } = new Intl.DateTimeFormat().resolvedOptions();
  const platforms: Record<string, string> = { darwin: "MacIntel", win32: "Win32" };
  return {
    language: locale,
    languages: [locale, ...(locale.includes("-") ? [locale.split("-")[0]!] : [])],
    platform: platforms[process.platform] ?? "Linux x86_64",
    onLine: true,
    maxTouchPoints: 0,
    vendor: "",
    cookieEnabled: true,
    webdriver: false,
    doNotTrack: null,
  };
}

/** The CSS functions that scripts call. */
export function cssFunctions(document: DomDocument) {
  return {
    escape(value: string): string {
      const text = String(value);
      return [...text]
        .map((c, i) => {
          const code = c.codePointAt(0)!;
          if (code === 0) return "\uFFFD";
          const isDigit = code >= 48 && code <= 57;
          if (code < 32 || code === 127 || (isDigit && (i === 0 || (i === 1 && text[0] === "-"))))
            return `\\${code.toString(16)} `;
          if (c === "-" && text.length === 1) return "\\-";
          return code >= 128 || /[\w-]/.test(c) ? c : `\\${c}`;
        })
        .join("");
    },
    supports(...query: [string, string?]): boolean {
      const [property, value] = query;
      if (value === undefined) return document.supportsCss(property);
      // An `!important` is no part of a value.
      return !/[!;{}]/.test(value) && document.supportsCss(`(${property}: ${value})`);
    },
    registerProperty(rule: { name: string; syntax?: string; inherits: boolean; initialValue?: string }) {
      const { name, syntax = "*", inherits, initialValue } = rule;
      const problem = document.registerProperty(name, syntax, Boolean(inherits), initialValue);
      const reasons: Record<number, [string, string]> = {
        2: [`The name '${name}' is already registered.`, "InvalidModificationError"],
        4: ["An initial value must be provided if the syntax is not '*'", "SyntaxError"],
      };
      if (problem)
        throw new DOMException(...(reasons[problem] ?? [`'${name}' cannot have this syntax or value.`, "SyntaxError"]));
    },
  };
}

/** A rectangle that a page makes. */
export class DOMRect {
  constructor(
    public x = 0,
    public y = 0,
    public width = 0,
    public height = 0,
  ) {}
  static fromRect({ x = 0, y = 0, width = 0, height = 0 } = {}) {
    return new DOMRect(x, y, width, height);
  }
  get left() {
    return Math.min(this.x, this.x + this.width);
  }
  get top() {
    return Math.min(this.y, this.y + this.height);
  }
  get right() {
    return Math.max(this.x, this.x + this.width);
  }
  get bottom() {
    return Math.max(this.y, this.y + this.height);
  }
  toJSON() {
    const { x, y, width, height, top, right, bottom, left } = this;
    return { x, y, width, height, top, right, bottom, left };
  }
}
export class DOMPoint {
  constructor(
    public x = 0,
    public y = 0,
    public z = 0,
    public w = 1,
  ) {}
  matrixTransform(matrix: { transformPoint(point: DOMPoint): object }) {
    return matrix.transformPoint(this);
  }
  toJSON() {
    const { x, y, z, w } = this;
    return { x, y, z, w };
  }
  static fromPoint({ x = 0, y = 0, z = 0, w = 1 } = {}) {
    return new DOMPoint(x, y, z, w);
  }
}
