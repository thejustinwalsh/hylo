// CSS that the app draws differently from a browser, with what to use instead.
// packages/host/blitz-dom/blitz-support.ts checks that everything that Chrome knows and
// the style engine does not is here, is translated, or is left out with a reason.

import postcss from "postcss";

export interface Gap {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  /** What the game uses, such as `scroll-snap-type`. */
  readonly feature: string;
  /** What happens in the app, and what to use instead. */
  readonly advice: string;
}

/** Where a piece of code starts in its file. */
export interface Place {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

type Report = (line: number, column: number, feature: string, advice: string) => void;

/** Collects gaps of a piece of code, whose lines and columns start at 1. */
export const reporter =
  ({ file, line, column }: Place, gaps: Gap[]): Report =>
  (atLine, atColumn, feature, advice) =>
    void gaps.push({
      file,
      line: line + atLine - 1,
      column: atLine === 1 ? column + atColumn - 1 : atColumn,
      feature,
      advice,
    });

/** Property, value, feature and advice. */
export type CssGap = readonly [RegExp, RegExp, string, string];
const any = /^(?!none$|auto$|normal$|initial$|unset$|0(px)?$)/;

/** Look at content functions without mistaking text or a URL for a function. */
function contentFunctions(value: string): string {
  return (
    value
      .replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\//g, " ")
      .replace(/(?<![-\w])url\((?:\\[\s\S]|[^)\\])*\)/gi, " ")
      .match(/[-\w]+\(/g)
      ?.join(" ") ?? ""
  );
}

const declarations: readonly CssGap[] = [
  [
    /^grid-template(-columns|-rows)?$|^grid$/,
    /\bsubgrid\b/,
    "subgrid",
    "The element gets tracks of its own. Repeat the parent's track sizes.",
  ],
  [
    /^(-webkit-)?transform$|^rotate$/,
    /\b(rotate[xy]|rotate3d|matrix3d|perspective)\(|^[xy]\s+-?[\d.]/i,
    "3D transforms",
    "The element is drawn flat. Use a 2D transform such as scaleX().",
  ],
  [
    /^-webkit-mask-box-image/,
    /^(?!none$|initial$|unset$)/,
    "-webkit-mask-box-image",
    "The element is not masked. Use a mask.",
  ],
  [
    /^content$/,
    /(?:^| )(?:-webkit-gradient|(?:-webkit-)?(?:(?:repeating-)?(?:linear|radial|conic)-gradient|image-set|cross-fade))\(/i,
    "a gradient or image-set() in content",
    "Nothing is drawn for it. Use url(), or a background.",
  ],
  [
    /^background(-attachment)?$/,
    /\bfixed\b/,
    "fixed backgrounds",
    "The background can stay fixed inside a transformed element. Use a scrolling background there.",
  ],
  [
    /^background(-attachment)?$/,
    /\blocal\b/,
    "a background that scrolls with the content",
    "It stays in its place. Put it on an element inside.",
  ],
  [
    /^background(-clip)?$/,
    /\bborder-area\b/,
    "background-clip: border-area",
    "The background covers the whole box. Put it on a wrapper.",
  ],
  [
    /^(background|background-image|-webkit-mask|-webkit-mask-image|mask|mask-image)$/,
    /\b(-webkit-)?cross-fade\(/,
    "cross-fade()",
    "The image is not drawn. Put two elements over each other and change their opacity.",
  ],
  [
    /^(-webkit-)?mask(-clip|-composite)?$/,
    /\b(no-clip|text|copy|plus-lighter)\b/,
    "a mask by text or with an old way to combine",
    "The mask does something else. Use mask-composite, or background-clip: text.",
  ],
  [
    /^-webkit-text-stroke(-width)?$/,
    /^(?!0(px)?$)/,
    "-webkit-text-stroke on generated ellipses",
    "A generated ellipsis has no outline. Use an ellipsis character if it needs an outline.",
  ],
  [
    /^(-webkit-)?writing-mode$/,
    /^(vertical|sideways)-/,
    "vertical text",
    "The lines are turned, and their letters are not. Rotate the element.",
  ],
  [
    /^(-webkit-)?(backdrop-)?filter$/,
    /\burl\(/,
    "a filter from an SVG",
    "The filter does nothing. Use CSS filter functions.",
  ],
  [
    /^offset(-path|-position|-distance|-anchor|-rotate)?$/,
    any,
    "offset-path",
    "The element does not move along the path. Animate its transform.",
  ],
  [
    /^(list-style|list-style-image|cursor)$/,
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
    /^(anchor-(name|scope)|position-(anchor|area|try|try-fallbacks|try-order|visibility))$/,
    /^(?!none$|auto$)/,
    "anchor positioning",
    "The element is not placed. Use absolute positions in a common parent.",
  ],
  [
    /^(?!--)/,
    /\banchor(-size)?\(|\banchor-center\b/,
    "anchor positioning",
    "The element is not placed. Use absolute positions in a common parent.",
  ],
  [
    /^scroll-snap-(type|align|stop)$/,
    any,
    "scroll snapping",
    "The list stops anywhere. Call scrollTo when the scrolling ends.",
  ],
  [
    /^scroll-(margin|padding)/,
    any,
    "scroll-margin and scroll-padding",
    "scrollIntoView goes to the edge. Call scrollTo with the distance.",
  ],
  [
    /^(animation-(timeline|range|range-start|range-end|trigger)|(scroll|view)-timeline(-\w+)?|timeline-(scope|trigger.*)|trigger-scope)$/,
    any,
    "animations by scrolling",
    "The animation runs by time. Set it from a scroll listener.",
  ],
  [
    /^(-webkit-)?shape-(outside|margin|image-threshold)$/,
    any,
    "shape-outside",
    "The text flows around the box. Set the line breaks yourself.",
  ],
  [/^resize$/, any, "resize", "The player cannot resize the element. Use a drag listener."],
  [
    /^(column-|row-)?rule(-.*)?$|^-webkit-column-rule/,
    any,
    "lines between columns",
    "They are not drawn. Use a border or a background.",
  ],
  [
    /^((-webkit-)?columns|(-webkit-)?column-(count|width|fill|height|wrap))$/,
    /^(?!auto$|initial$|unset$|1$)/,
    "columns",
    "Text inside one paragraph stays in one column. Use several blocks, or a grid.",
  ],
  [
    /^(-webkit-)?text-emphasis|^(-webkit-)?ruby-|^(-webkit-text-combine|text-combine-upright)$/,
    any,
    "marks beside letters",
    "They are not drawn. Use elements of their own.",
  ],
  [/^display$/, /\b(ruby|math)\b/, "ruby and formulas", "The parts stand in one line. Use a grid."],
  [
    /^text-box(-trim|-edge)?$/,
    any,
    "text-box",
    "The line keeps its full height. Use line-height and a margin.",
  ],
  [/^initial-letter$/, any, "initial-letter", "The letter stays small. Float a larger span."],
  [
    /^(-webkit-)?hyphens$/,
    /^(auto|none)$/,
    "hyphens",
    "Words break only where the text allows, and show no hyphen.",
  ],
  [
    /^text-wrap(-style)?$/,
    /\bbalance\b/,
    "balanced text beside a float or in a line clamp",
    "The lines there fill from the first. Balance a block of its own, without a float or a clamp.",
  ],
  [/^word-break$/, /^auto-phrase$/, "word-break: auto-phrase", "Lines break between any letters."],
  [
    /^font-variant(-caps)?$/,
    /\b(small-caps|petite-caps|unicase|titling-caps)\b/,
    "small capitals",
    "They show only if the font has them. Use text-transform and a smaller size.",
  ],
  [
    /^font(-palette|-variant-emoji|-variant)$/,
    /\b(dark|light|--[\w-]+|emoji|unicode|text)\b/,
    "colors of a font",
    "The font keeps its own colors. Use an image.",
  ],
  [
    /^font$/,
    /^(menu|caption|icon|message-box|small-caption|status-bar)$/,
    "fonts of the system",
    "The text keeps its font. Use font-family: system-ui.",
  ],
  [/^font-size$/, /^math$/, "font-size: math", "The size stays the same. Set a size."],
  [/^field-sizing$/, /^content$/, "field-sizing", "The field keeps its size. Set its width."],
  [
    /^(dominant|alignment)-baseline$/,
    /^(?!auto$|baseline$|initial$|unset$)/,
    "lines of SVG text",
    "The letters stand on the line. Move them with dy.",
  ],
  [
    /^(-webkit-)?appearance$/,
    /^base-select$/,
    "appearance: base-select",
    "The list keeps the look of a select element. Style its option elements.",
  ],
  [/^margin-trim$/, any, "margin-trim", "The margins stay. Use gap."],
  [/^-webkit-box-reflect$/, any, "-webkit-box-reflect", "The reflection is not drawn."],
  [/^border-shape$/, any, "border-shape", "The box stays a rectangle. Use clip-path."],
  [
    /^image-orientation$/,
    /^none$/,
    "image-orientation",
    "Photos show the way that the camera noted. Turn the file.",
  ],
  [/^object-view-box$/, any, "object-view-box", "The whole image shows. Use a background."],
  [
    /^interpolate-size$/,
    /^allow-keywords$/,
    "animations to a size of auto",
    "The size changes at once. Animate grid-template-rows, or a length.",
  ],
  [
    /^(?!--)/,
    /\b(calc-size|if)\(|(^|[\s(,])--[\w-]+\(/,
    "new CSS functions",
    "The declaration has no effect. Set the value from a script.",
  ],
  [
    /^(caret-shape|caret-animation|overflow-anchor)$/,
    any,
    "the look of the caret and of scrolling",
    "It has no effect in the app.",
  ],
  [/^view-transition-/, any, "view transitions", "The page changes at once. Use CSS transitions."],
  [/^container-type$/, /scroll-state/, "scroll-state queries", "Their rules never apply."],
  [
    /^(interest-delay|scroll-(marker|target)-group|scroll-(initial-target|axis-lock)|reading-(flow|order)|frame-sizing|text-(fit|autospace|spacing-trim)|dynamic-range-limit|overlay|math-shift)/,
    any,
    "new properties",
    "The app does not know them, and they have no effect.",
  ],
];

const pseudoElements: Record<string, string> = {
  "first-letter": "The first letter looks like the rest. Wrap it in a span.",
  "first-line": "The first line looks like the rest. Wrap it in a span.",
  marker: "The marker keeps the color of the text. Draw it with ::before.",
  highlight: "The text keeps its look. Wrap it in a span.",
  "target-text": "The text keeps its look. Wrap it in a span.",
  "view-transition": "The page changes at once. Use CSS transitions.",
  "scroll-button": "The button is not drawn. Use a button that calls scrollBy().",
  "scroll-marker": "The marker is not drawn. Use a button that calls scrollTo().",
  picker: "The list has the look of its options. Style the option elements.",
};

/** At-rules, by name. */
const atRules: Record<string, readonly [string, string]> = {
  "counter-style": ["@counter-style", "The list has numbers. Draw the marks with ::before."],
  "font-feature-values": ["@font-feature-values", "Use font-feature-settings."],
  "font-palette-values": ["colors of a font", "The font keeps its own colors. Use an image."],
  "view-transition": ["view transitions", "The page changes at once. Use CSS transitions."],
  "position-try": ["anchor positioning", "The element is not placed. Use absolute positions."],
  function: ["new CSS functions", "The declaration has no effect. Set the value from a script."],
};

/** What has no effect in the app and needs no warning, with the reason. */
export const harmless: readonly (readonly [RegExp, string])[] = [
  [/^(page(-.*)?|orphans|widows|size|(-webkit-)?print-color-adjust)$/, "An app does not print."],
  [/^(-webkit-column-)?break-(after|before|inside)$/, "Blitz never cuts a block between columns."],
  [/^(content-visibility|contain-intrinsic-.*)$/, "They only save time. The app draws the same."],
  [/^(-webkit-)?text-size-adjust$|^-webkit-tap-highlight-color$/, "Only phones' browsers use it."],
  [/^-webkit-font-smoothing$/, "It changes only how thick macOS draws letters."],
  [
    /^((buffered|color)-rendering|color-interpolation)$/,
    "Chrome draws the same with and without it.",
  ],
  [/^scrollbar-gutter$/, "Scroll bars lie over the content and need no room."],
  [/^-webkit-text-stroke-color$/, "Without a width it does nothing, and the width has a warning."],
  [/^accent-color$/, "The translation gives it to the controls."],
  [/^text-decoration-skip-ink$/, "A line keeps clear of letters in either case."],
  [/^speak$/, "No screen reader reads the app yet."],
  [
    /^((-webkit-)?app-region|window-drag|-webkit-user-(drag|modify))$/,
    "Only apps of Chrome use it.",
  ],
  [
    /^-webkit-(locale|rtl-ordering|text-decorations-in-effect|border-(horizontal|vertical)-spacing)$/,
    "Chrome's own bookkeeping, which pages do not set.",
  ],
  [/^-webkit-(perspective|transform)-origin-[xyz]$/, "Pages set the origin as one value."],
  [
    /^-webkit-box-(align|direction|flex|ordinal-group|orient|pack)$/,
    "The translation makes a flexbox of it.",
  ],
  [/^-webkit-line-clamp$/, "The translation gives it the standard name."],
];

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
      const shown = name === "content" ? contentFunctions(node.value) : node.value;
      for (const [property, value, feature, advice] of declarations)
        if (property.test(name) && value.test(shown)) report(line, column, feature, advice);
    } else if (node.type === "rule") {
      for (const [, name] of node.selector.matchAll(/::?([a-z-]+)/gi)) {
        const part = /^view-transition-/i.test(name!) ? "view-transition" : name!.toLowerCase();
        if (Object.hasOwn(pseudoElements, part))
          report(line, column, "::" + part, pseudoElements[part]!);
      }
    } else if (node.type === "atrule") {
      const name = node.name.toLowerCase();
      if (Object.hasOwn(atRules, name)) report(line, column, ...atRules[name]!);
      if (name === "container" && /scroll-state\(/.test(node.params))
        report(line, column, "scroll-state queries", "Their rules never apply.");
    }
  });
  return gaps;
}
