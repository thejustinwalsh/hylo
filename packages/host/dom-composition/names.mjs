// Names that Chrome knows and Blitz's style engine does not, and their standard forms.
// Apps use them for the styles that a page sets while it runs, so this file has no imports.
// `blitz-support.ts` checks that each property, value and selector of Chrome is here, has a
// warning, or is left out with a reason.

const sides = { before: "block-start", after: "block-end", start: "inline-start", end: "inline-end" };
/** The standard name of a property, or undefined. */
export function standardProperty(name) {
  const [, kind, side, part = ""] =
    /^-webkit-(border|margin|padding)-(before|after|start|end)(-\w+)?$/.exec(name) ?? [];
  if (kind) return `${kind}-${sides[side]}${part}`;
  const [, limit = "", axis] = /^-webkit-(min-|max-)?logical-(width|height)$/.exec(name) ?? [];
  if (axis) return limit + (axis === "width" ? "inline-size" : "block-size");
  if (/^-webkit-(columns|column-(count|gap|rule|rule-\w+|span|width))$/.test(name)) return name.slice(8);
  if (/^-webkit-column-break-/.test(name)) return name.slice(15);
  if (/^-webkit-(opacity|text-orientation|writing-mode|line-break|hyphenate-character|box-decoration-break)$/.test(name))
    return name.slice(8);
  return { "-webkit-mask-box-image": "mask-border" }[name];
}

const values = [
  // Only shapes of an SVG tell these apart.
  [/^pointer-events$/, /^(all|fill|stroke|visible|painted|visible(painted|fill|stroke))$/i, "auto"],
  [/^(-webkit-)?text-orientation$/, /^sideways-right$/i, "sideways"],
  [/^-webkit-(background-origin|mask|mask-origin|mask-clip)$/, /\bcontent\b(?!-)/gi, "content-box"],
  [/^mask(-clip|-origin)?$/, /\bfill-box\b/gi, "content-box"],
  [/^mask(-clip|-origin)?$/, /\b(stroke|view)-box\b/gi, "border-box"],
  [/^baseline-shift$/, /^baseline$/i, "0"],
  [/^alignment-baseline$/, /^auto$/i, "baseline"],
  [/^cursor$/, /-webkit-(grab|grabbing|zoom-in|zoom-out)\b/gi, "$1"],
  [/^image-rendering$/, /^-webkit-optimize-contrast$/i, "auto"],
  [/^(-webkit-)?animation-duration$/, /\bauto\b/gi, "0s"],
  [/^(?!--)/, /-webkit-link\b/gi, "LinkText"],
];

// The flexbox of 2009, which prefixing tools still write.
const align = { start: "flex-start", end: "flex-end", justify: "space-between" };
const oldFlex = {
  "-webkit-box-align": (value) => ["align-items", align[value] ?? value],
  "-webkit-box-pack": (value) => ["justify-content", align[value] ?? value],
  "-webkit-box-flex": (value) => ["flex", value === "0" ? "none" : value],
  "-webkit-box-ordinal-group": (value) => ["order", value],
};

/** A declaration with the names that the style engine knows. */
export function standardDeclaration(name, value) {
  const flex = oldFlex[name]?.(value.trim().toLowerCase());
  if (flex) return flex;
  for (const [property, old, replacement] of values)
    if (property.test(name) && value.search(old) >= 0) value = value.replace(old, replacement);
  return [standardProperty(name) ?? name, value];
}

const rtl = "[dir=rtl i], [dir=rtl i] :not([dir=ltr i], [dir=ltr i] *)";
const never = new RegExp(
  "::?(" +
    "picture-in-picture|-webkit-autofill|active-view-transition(-type\\([^)]*\\))?|paused|playing|muted|seeking|buffering|stalled|" +
    "volume-locked|target-current|host-context\\([^)]*\\)|cue|grammar-error|spelling-error|highlight\\([^)]*\\)|picker\\([^)]*\\)|" +
    "picker-icon|checkmark|scroll-button\\([^)]*\\)|scroll-marker(-group)?|column|target-text|search-text|" +
    "view-transition(-(group|image-pair|new|old)\\([^)]*\\))?|" +
    "-webkit-(resizer|scrollbar-(button|corner|track-piece)|search-(cancel-button|decoration|results-button)|(inner|outer)-spin-button|clear-button|calendar-picker-indicator|" +
    "color-swatch(-wrapper)?|date-and-time-value|datetime-edit[\\w-]*|details-marker|textfield-decoration-container|media-[\\w-]+|" +
    "progress-inner-element|meter-inner-element))(?![\\w-])",
  "gi",
);
/** One selector that the style engine does not know would drop the whole rule. */
export const standardSelector = (selector) =>
  selector
    .replace(/:dir\(\s*rtl\s*\)/gi, `:is(${rtl})`)
    .replace(/:dir\(\s*ltr\s*\)/gi, `:not(${rtl})`)
    .replace(/:-webkit-any-link\b/gi, ":any-link")
    .replace(/:-webkit-any\(/gi, ":is(")
    .replace(/::-webkit-input-placeholder\b/gi, "::placeholder")
    .replace(/:-webkit-full-screen\b/gi, ":fullscreen")
    .replace(never, ":not(*)");
