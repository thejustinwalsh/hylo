// `sheet` of a style element, with which libraries add rules one at a time.
import type { DomDocument, DomElement } from "./dom.ts";

/** Split CSS into its rules at the top level. */
export function splitRules(css: string): string[] {
  const rules: string[] = [];
  let start = 0;
  let depth = 0;
  const end = (at: number) => {
    const rule = css.slice(start, at).trim();
    if (rule) rules.push(rule);
    start = at;
  };
  // Comments, strings and escapes can contain braces.
  for (const { 0: token, index } of css.matchAll(
    /\/\*[^]*?(?:\*\/|$)|"(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|\\[^]|[{};]/g,
  )) {
    const after = index + token.length;
    if (token.startsWith("/*") && !css.slice(start, index).trim()) start = after;
    else if (token === "{") depth++;
    else if (token === "}" && depth && !--depth) end(after);
    else if (token === ";" && !depth) end(after);
  }
  end(css.length);
  return rules;
}

class CssRule {
  constructor(
    readonly cssText: string,
    readonly parentStyleSheet: CssSheet,
  ) {}
  get selectorText(): string | undefined {
    return /^@/.test(this.cssText) ? undefined : this.cssText.split("{")[0]!.trim();
  }
}

export class CssSheet {
  readonly type = "text/css";
  readonly href = null;
  readonly disabled = false;
  readonly cssRules: CssRule[];
  readonly #changed: () => void;
  constructor(
    readonly ownerNode: DomElement,
    css: string,
    changed: () => void,
  ) {
    this.cssRules = splitRules(css).map((rule) => new CssRule(rule, this));
    this.#changed = changed;
  }
  get rules() {
    return this.cssRules;
  }
  insertRule(rule: string, index = 0): number {
    if (index > this.cssRules.length || index < 0)
      throw new DOMException(`There is no place ${index} for a rule`, "IndexSizeError");
    const rules = splitRules(rule);
    if (rules.length !== 1 || !/[{;]/.test(rule))
      throw new DOMException(`Failed to parse the rule '${rule}'`, "SyntaxError");
    this.cssRules.splice(index, 0, new CssRule(rules[0]!, this));
    this.#changed();
    return index;
  }
  deleteRule(index: number): void {
    if (!this.cssRules[index])
      throw new DOMException(`There is no rule ${index}`, "IndexSizeError");
    this.cssRules.splice(index, 1);
    this.#changed();
  }
  get cssText(): string {
    return this.cssRules.map((rule) => rule.cssText).join("\n");
  }
}

/** The sheets of a document whose rules changed since the page was last read or painted. */
export class StyleSheets {
  #changed = new Set<CssSheet>();
  #sheets = new WeakMap<DomElement, { sheet: CssSheet; css: string }>();
  constructor(readonly document: DomDocument) {}

  of(element: DomElement): CssSheet {
    const css = element.textContent;
    const known = this.#sheets.get(element);
    // New text replaces the rules.
    if (known && (known.css === css || this.#changed.has(known.sheet))) return known.sheet;
    const sheet = new CssSheet(element, css, () => this.#changed.add(sheet));
    this.#sheets.set(element, { sheet, css });
    return sheet;
  }
  /** Libraries add hundreds of rules in a row, and the engine reads a whole sheet again. */
  apply(): void {
    if (!this.#changed.size) return;
    const changed = [...this.#changed];
    this.#changed.clear();
    for (const sheet of changed) {
      const css = sheet.cssText;
      this.#sheets.set(sheet.ownerNode, { sheet, css });
      sheet.ownerNode.textContent = css;
    }
  }
}
