// CSS that the app draws differently from a browser, with what to use instead.
// packages/host/blitz-dom/blitz-support.ts checks that everything that Chrome knows and
// the style engine does not is here, is translated, or is left out with a reason.

/** Property, value, feature and advice. */
export type CssGap = readonly [RegExp, RegExp, string, string];
const any = /^(?!none$|auto$|normal$|initial$|unset$|0(px)?$)/;

export const declarations: readonly CssGap[] = [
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
    /^(-webkit-)?border-image(-source)?$|^-webkit-mask-box-image/,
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
    /\b(fixed|local)\b/,
    "fixed backgrounds",
    "The background moves with its element. Put it on a fixed element.",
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
    "-webkit-text-stroke",
    "The outline is not drawn. Use text-shadow.",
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
    "balanced text",
    "The lines fill from the first. Set the width, or break the line with <br>.",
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

export const pseudoElements: Record<string, string> = {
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
export const atRules: Record<string, readonly [string, string]> = {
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
