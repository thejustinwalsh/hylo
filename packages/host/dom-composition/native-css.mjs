import postcss from "postcss";
import { useStandardNames } from "./aliases.mjs";
import { matchStates } from "./states.mjs";

// Chrome and the HTML standard size these controls by their border box. Blitz's
// default stylesheet does not. `:where` keeps any rule of the page stronger.
const controls =
  ":where(button, select, input:is([type=radio i], [type=checkbox i], [type=reset i], " +
  "[type=button i], [type=submit i], [type=color i], [type=search i]))";

// Chrome draws a progress bar and a slider with boxes inside them that CSS can
// style. Here `::before` is the bar or track, and `::after` the value or thumb.
// Chrome gives these elements no `::before` and `::after` of their own.
const range = "input[type=range i]";
// Blitz has no top layer. Each modal dialog and popover lies over the one before, up to eight.
const levels = Array.from({ length: 8 }, (_, i) => {
  const z = 2147480000 + 2 * i;
  return `hylo-backdrop[hylo-level="${i + 1}"] { z-index: ${z} !important } dialog[hylo-modal="${i + 1}"], [hylo-popover="${i + 1}"] { z-index: ${z + 1} !important }`;
}).join("\n");
const parts = `
:where(:root) { color-scheme: light; color: light-dark(#000, #fff) }
:where(:root:has(meta[name="color-scheme" i][content*="dark" i])) { color-scheme: dark }
:where(:root:has(meta[name="color-scheme" i][content*="dark" i][content*="light" i])) { color-scheme: light dark }
:where(progress, ${range}) {
  --hylo-inset: 25%; --hylo-bar: light-dark(#efefef, #3b3b3b); --hylo-edge: 1px; --hylo-line: light-dark(rgb(0 0 0 / 0.25), #858585); --hylo-round: 99px; --hylo-value: var(--hylo-accent, light-dark(#0075ff, #99c8ff));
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
:where(${range}:disabled) { --hylo-value: light-dark(#cbcbcb, #757575); --hylo-bar: light-dark(#fafafa, #363636); --hylo-line: light-dark(rgb(0 0 0 / 0.25), #626262) }
:where(progress)::before {
  content: ""; position: absolute; box-sizing: border-box; inset: var(--hylo-inset) 0;
  background: var(--hylo-bar); border: var(--hylo-edge) solid var(--hylo-line); border-radius: var(--hylo-round);
}
:where(progress)::after {
  content: ""; position: absolute; box-sizing: border-box; inset: var(--hylo-inset) auto var(--hylo-inset) 0;
  width: min(100%, 100% * var(--hylo-ratio)); background: var(--hylo-value);
  --hylo-end: clamp(0px, (var(--hylo-ratio) - 0.98) * 1000px, var(--hylo-round));
  border-radius: var(--hylo-round) var(--hylo-end) var(--hylo-end) var(--hylo-round);
}
:where(${range})::before {
  content: ""; position: absolute; box-sizing: border-box; left: var(--hylo-edge); right: var(--hylo-edge); top: 50%; translate: 0 -50%;
  height: 8px; background: var(--hylo-fill); border: var(--hylo-edge) solid var(--hylo-line); border-radius: 99px;
}
:where(${range})::after {
  content: ""; position: absolute; box-sizing: border-box; width: 16px; height: 16px; border-radius: 50%;
  background: var(--hylo-value); top: var(--hylo-top); left: calc(100% * var(--hylo-ratio));
  translate: calc(-100% * var(--hylo-ratio)) var(--hylo-shift);
}
input:is([type=checkbox i], [type=radio i]) { caret-color: var(--hylo-accent, auto) !important }
[hylo-fullscreen]:not(html) {
  position: fixed !important; inset: 0 !important; margin: 0 !important; box-sizing: border-box !important;
  width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important;
  z-index: 2147483647 !important;
}
:where(meter) {
  --hylo-gauge: light-dark(#efefef, #3b3b3b); --hylo-edge: 1px; --hylo-round: 99px;
  --hylo-good: light-dark(#107c10, #74b374); --hylo-fair: light-dark(#ffb900, #f2c812); --hylo-poor: light-dark(#d83b01, #e98f6d); --hylo-level: var(--hylo-good);
  --hylo-low: attr(min type(<number>), 0); --hylo-high: attr(max type(<number>), 1);
  --hylo-ratio: clamp(0, (attr(value type(<number>), 0) - var(--hylo-low)) / (var(--hylo-high) - var(--hylo-low)), 1);
  display: inline-block; position: relative; box-sizing: border-box; text-indent: -9999px;
  width: 5em; height: 1em; vertical-align: -0.2em;
}
:where(meter[hylo-level="2"]) { --hylo-level: var(--hylo-fair) }
:where(meter[hylo-level="3"]) { --hylo-level: var(--hylo-poor) }
:where(meter)::before {
  content: ""; position: absolute; box-sizing: border-box; inset: 25% 0;
  background: var(--hylo-gauge); border: var(--hylo-edge) solid light-dark(rgb(0 0 0 / 0.2), #858585); border-radius: var(--hylo-round);
}
:where(meter)::after {
  content: ""; position: absolute; box-sizing: border-box; inset: calc(25% + var(--hylo-edge)) auto calc(25% + var(--hylo-edge)) var(--hylo-edge);
  width: calc((100% - 2 * var(--hylo-edge)) * var(--hylo-ratio)); background: var(--hylo-level);
  --hylo-end: clamp(0px, (var(--hylo-ratio) - 0.98) * 1000px, var(--hylo-round));
  border-radius: var(--hylo-round) var(--hylo-end) var(--hylo-end) var(--hylo-round);
}
:where(select) {
  --hylo-mark: 7px; --hylo-room: 17px; --hylo-pad: 4px; --hylo-line: 1px;
  display: inline-grid; position: relative; align-items: center; align-content: center; overflow: hidden; white-space: pre; cursor: default;
  font: 13.3333px Arial, sans-serif; color: light-dark(#000, #fff); background: light-dark(#fff, #3b3b3b); border: 1px solid light-dark(#767676, #858585); border-radius: 1px;
}
:where(select:disabled) { opacity: 0.7; color: light-dark(gray, #aaa); background: light-dark(rgb(255 255 255 / 0.65), #3b3b3b); border-color: rgb(118 118 118 / 0.3) }
:where(select option:not([hidden])) { display: block }
select optgroup { display: contents !important }
select option {
  grid-area: 1 / 1 !important; height: auto !important; visibility: hidden !important; pointer-events: none !important; box-sizing: content-box !important;
  min-height: 1.125em !important; margin: 0 !important; padding: var(--hylo-line) var(--hylo-room) var(--hylo-line) var(--hylo-pad) !important;
  border: 0 !important; font: inherit !important; color: inherit !important; background: none !important;
}
select optgroup option { padding-right: calc(var(--hylo-room) + 1.11em) !important }
select option[hylo-shown] { visibility: inherit !important }
:where(select)::after {
  content: ""; position: absolute; right: 6px; top: 50%; width: var(--hylo-mark); height: var(--hylo-mark); box-sizing: border-box;
  border: solid currentcolor; border-width: 0 calc(var(--hylo-mark) * 2 / 7) calc(var(--hylo-mark) * 2 / 7) 0; transform: translateY(-75%) rotate(45deg);
}
:where(input[type=file i]) {
  display: inline-block; box-sizing: border-box; width: 19em; height: auto; overflow: hidden; white-space: pre; cursor: default;
  text-align: start; text-overflow: ellipsis; font: 13.3333px Arial, sans-serif; color: inherit; background: none; border: 0; padding: 0;
}
:where(hylo-file-button) {
  display: inline-block; box-sizing: border-box; margin-inline-end: 4px; padding: 1px 6px; text-align: center; font: inherit;
  color: light-dark(#000, #fff); background: light-dark(#efefef, #6b6b6b); border: 1px solid light-dark(#767676, #858585); border-radius: 3px;
}
:where(input:disabled > hylo-file-button) { color: light-dark(rgb(16 16 16 / 0.3), rgb(255 255 255 / 0.3)); background: light-dark(rgb(239 239 239 / 0.3), rgb(19 1 1 / 0.3)); border-color: rgb(118 118 118 / 0.3) }
:where(input:disabled:has(> hylo-file-label)) { color: light-dark(rgb(84 84 84), #aaa) }
[inert] { pointer-events: none !important }
:where(dialog[hylo-modal]) {
  position: fixed; inset-block: 0; overflow: auto; visibility: visible; pointer-events: auto;
  max-width: calc(100% - 6px - 2em); max-height: calc(100% - 6px - 2em);
}
:where([popover]:not([hylo-popover], dialog[open])) { display: none }
:where([hylo-popover]) { display: block }
:where([popover]) {
  position: fixed; inset: 0; width: fit-content; height: fit-content; margin: auto; border: solid; padding: 0.25em;
  overflow: auto; color: CanvasText; background-color: Canvas;
}
${levels}
hylo-backdrop { display: none }
:where([hylo-popover]) + hylo-backdrop { display: block; pointer-events: none }
:where([hylo-popover] + hylo-backdrop) { background: none }
:where(dialog[hylo-modal][open]) + hylo-backdrop { display: block; pointer-events: auto }
:where(hylo-backdrop) { position: fixed; inset: 0; background: rgb(0 0 0 / 0.1) }`;
/** What `appearance: none` leaves of the parts above. */
const plain = {
  "--hylo-inset": "0px",
  "--hylo-bar": "gray",
  "--hylo-edge": "0px",
  "--hylo-round": "0px",
  "--hylo-value": "green",
  "--hylo-fill": "none",
  "--hylo-gauge": "linear-gradient(#ddd, #eee 20%, #ccc 45%, #ccc 55%, #ddd)",
  "--hylo-good": "linear-gradient(#ad7, #cea 20%, #7a3 45%, #7a3 55%, #ad7)",
  "--hylo-fair": "linear-gradient(#fe7, #ffc 20%, #db3 45%, #db3 55%, #fe7)",
  "--hylo-poor": "linear-gradient(#f77, #fcc 20%, #d44 45%, #d44 55%, #f77)",
  "--hylo-mark": "0px",
  "--hylo-room": "0px",
  "--hylo-pad": "0px",
  "--hylo-line": "0px",
};
// The style engine takes no state after a part, so `:hover` on a thumb becomes
// `:hover` on its slider.
const partOf = {
  "-webkit-progress-bar": ":where(progress)::before",
  "-webkit-progress-value": ":where(progress)::after",
  "-webkit-meter-bar": ":where(meter)::before",
  "-webkit-meter-optimum-value": ":where(meter:not([hylo-level]))::after",
  "-webkit-meter-suboptimum-value": ':where(meter[hylo-level="2"])::after',
  "-webkit-meter-even-less-good-value": ':where(meter[hylo-level="3"])::after',
  "-webkit-slider-runnable-track": `:where(${range})::before`,
  "-webkit-slider-thumb": `:where(${range})::after`,
};
// Browsers use the colors of an option in the open list, and never in the closed
// select. The host's list reads them from these variables.
const optionRule = /(^|[\s>+~])option(?![\w-])[^\s>+~]*$/i;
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
  const names = useStandardNames(root);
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
  let options = 0;
  root.walkRules(/option/i, (rule) => {
    // Without a choice of its own, a select shows an option that lacks the attribute.
    rule.selector = rule.selector.replace(/\boption:checked/gi, "option[selected]");
    const own = rule.selectors.filter((selector) => optionRule.test(selector));
    if (!own.length) return;
    const list = rule.clone({ selectors: own });
    const others = rule.selectors.filter((selector) => !own.includes(selector));
    list.walkDecls((look) => {
      const [, name] = /^(color|background)(-color)?$/i.exec(look.prop) ?? [];
      if (name) look.prop = "--hylo-" + name.toLowerCase();
    });
    rule.before(list);
    if (others.length) rule.selectors = others;
    else rule.remove();
    options++;
  });
  root.walkRules(/:/, (rule) => {
    const selector = matchStates(rule.selector);
    if (selector !== rule.selector) rule.selector = selector;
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
      ...(options ? [`gave the colors of options in ${options} rules to the open list`] : []),
      ...(names ? [`gave ${names} prefixed or old names their standard form`] : []),
      ...(styled ? [`moved the parts of bars and sliders in ${styled} rules`] : []),
    ],
  };
}
