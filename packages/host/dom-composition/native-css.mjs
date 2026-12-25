import postcss from "postcss";

// Chrome and the HTML standard size these controls by their border box. Blitz's
// default stylesheet does not. `:where` keeps any rule of the page stronger.
const controls =
  ":where(button, select, input:is([type=radio i], [type=checkbox i], [type=reset i], " +
  "[type=button i], [type=submit i], [type=color i], [type=search i]))";

// Chrome draws a progress bar and a slider with boxes inside them that CSS can
// style. Here `::before` is the bar or track, and `::after` the value or thumb.
// Chrome gives these elements no `::before` and `::after` of their own.
const range = "input[type=range i]";
const parts = `
:where(progress, ${range}) {
  --hylo-inset: 25%; --hylo-bar: #efefef; --hylo-edge: 1px; --hylo-round: 99px; --hylo-value: var(--hylo-accent, #0075ff);
  display: inline-block; position: relative; box-sizing: border-box; text-indent: -9999px;
}
:where(progress) {
  --hylo-ratio: calc(attr(value type(<number>), 0) / attr(max type(<number>), 1));
  width: 10em; height: 1em; vertical-align: -0.2em;
}
:where(${range}) {
  --hylo-low: attr(min type(<number>), 0); --hylo-high: attr(max type(<number>), 100);
  --hylo-ratio: clamp(0, (attr(value type(<number>), calc((var(--hylo-low) + var(--hylo-high)) / 2)) - var(--hylo-low)) / (var(--hylo-high) - var(--hylo-low)), 1);
  --hylo-fill: linear-gradient(to right, var(--hylo-value) calc(100% * var(--hylo-ratio)), var(--hylo-bar) calc(100% * var(--hylo-ratio)));
  --hylo-top: 50%; --hylo-shift: -50%;
  width: 129px; height: 16px; margin: 2px; padding: 0; border: 0; background: none;
}
:where(${range}:disabled) { --hylo-value: #cbcbcb; --hylo-bar: #fafafa }
:where(progress)::before {
  content: ""; position: absolute; box-sizing: border-box; inset: var(--hylo-inset) 0;
  background: var(--hylo-bar); border: var(--hylo-edge) solid rgb(0 0 0 / 0.25); border-radius: var(--hylo-round);
}
:where(progress)::after {
  content: ""; position: absolute; box-sizing: border-box; inset: var(--hylo-inset) auto var(--hylo-inset) 0;
  width: min(100%, 100% * var(--hylo-ratio)); background: var(--hylo-value);
  --hylo-end: clamp(0px, (var(--hylo-ratio) - 0.98) * 1000px, var(--hylo-round));
  border-radius: var(--hylo-round) var(--hylo-end) var(--hylo-end) var(--hylo-round);
}
:where(${range})::before {
  content: ""; position: absolute; box-sizing: border-box; left: var(--hylo-edge); right: var(--hylo-edge); top: 50%; translate: 0 -50%;
  height: 8px; background: var(--hylo-fill); border: var(--hylo-edge) solid rgb(0 0 0 / 0.25); border-radius: 99px;
}
:where(${range})::after {
  content: ""; position: absolute; box-sizing: border-box; width: 16px; height: 16px; border-radius: 50%;
  background: var(--hylo-value); top: var(--hylo-top); left: calc(100% * var(--hylo-ratio));
  translate: calc(-100% * var(--hylo-ratio)) var(--hylo-shift);
}`;
// The style engine takes no state after a part, so `:hover` on a thumb becomes
// `:hover` on its slider.
/** What `appearance: none` leaves of the parts above. */
const plain = {
  "--hylo-inset": "0px",
  "--hylo-bar": "gray",
  "--hylo-edge": "0px",
  "--hylo-round": "0px",
  "--hylo-value": "green",
  "--hylo-fill": "none",
};
const partOf = {
  "-webkit-progress-bar": ":where(progress)::before",
  "-webkit-progress-value": ":where(progress)::after",
  "-webkit-slider-runnable-track": `:where(${range})::before`,
  "-webkit-slider-thumb": `:where(${range})::after`,
};
const partName = new RegExp(`::(${Object.keys(partOf).join("|")})((?::[a-z-]+)*)`, "gi");

/**
 * Rewrite CSS that Blitz renders differently into CSS that it renders like
 * Chrome. Returns the CSS and one message for each kind of change.
 *
 * The style engine knows only the standard form of `-webkit-line-clamp`, and
 * not the `-webkit-box` that it needs in browsers.
 *
 * The parts of progress bars and sliders become `::before` and `::after`.
 *
 * @param {string} css
 * @returns {{ css: string, changes: string[] }}
 */
export function transformNativeCss(css) {
  const root = postcss.parse(css);
  let clamps = 0;
  root.walkDecls(/^-webkit-line-clamp$/i, (clamp) => {
    const lines = clamp.value.trim();
    clamp.replaceWith({
      prop: "line-clamp",
      value: /^\d+$/.test(lines) ? `${lines} -webkit-legacy` : lines,
      important: clamp.important,
    });
    clamps++;
  });
  root.walkDecls(/^display$/i, (display) => {
    const clamped = display.parent?.some((node) => node.type === "decl" && node.prop === "line-clamp");
    if (clamped && /^-webkit-box$/i.test(display.value)) display.value = "flow-root";
  });
  let styled = 0;
  root.walkRules((rule) => {
    if (rule.selector.search(partName) < 0) return;
    // A thumb lies at the top of a track with a height of its own.
    if (/::-webkit-slider-runnable-track/i.test(rule.selector))
      rule.walkDecls(/^height$/i, ({ value }) => {
        const selector = rule.selector.replace(/::-webkit-slider-runnable-track/gi, `:where(${range})`);
        rule.before(
          postcss.rule({ selector: `:where(${selector})` }).append({ prop: "height", value }),
        );
        rule.before(
          postcss
            .rule({ selector })
            .append({ prop: "--hylo-top", value: `calc(50% - (${value}) / 2)` })
            .append({ prop: "--hylo-shift", value: "0px" }),
        );
      });
    rule.selector = rule.selector.replace(partName, (_, name, state) => state + partOf[name.toLowerCase()]);
    styled++;
  });
  root.walkDecls(/^(-webkit-)?appearance$/i, (appearance) => {
    if (/::after\b/i.test(appearance.parent?.selector) && /^none$/i.test(appearance.value))
      for (const [prop, value] of [["border-radius", "0"], ["background", "none"]])
        appearance.before({ prop, value });
    if (/::(before|after)\b/i.test(appearance.parent?.selector) || !/^none$/i.test(appearance.value))
      return;
    for (const [prop, value] of Object.entries(plain)) appearance.before({ prop, value });
  });
  root.walkDecls(/^accent-color$/i, (accent) => {
    const value = /^auto$/i.test(accent.value) ? "initial" : accent.value;
    accent.before({ prop: "--hylo-accent", value });
  });
  const sizing = postcss.rule({ selector: controls }).append({ prop: "box-sizing", value: "border-box" });
  // `@charset`, `@import` and `@namespace` must stay first.
  const last = root.nodes.findLast(
    (node) => node.type === "atrule" && /^(charset|import|namespace)$/i.test(node.name),
  );
  const added = [sizing, ...postcss.parse(parts).nodes];
  if (last) last.after(added);
  else root.prepend(added);
  return {
    css: root.toString(),
    changes: [
      "sized form controls by their border box",
      ...(clamps ? [`replaced ${clamps} -webkit-line-clamp with line-clamp`] : []),
      ...(styled ? [`moved the parts of progress bars and sliders in ${styled} rules`] : []),
    ],
  };
}
