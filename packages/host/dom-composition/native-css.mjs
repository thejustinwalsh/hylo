import postcss from "postcss";

// Chrome and the HTML standard size these controls by their border box. Blitz's
// default stylesheet does not. `:where` keeps any rule of the page stronger.
const controls =
  ":where(button, select, input:is([type=radio i], [type=checkbox i], [type=reset i], " +
  "[type=button i], [type=submit i], [type=color i], [type=search i]))";

/**
 * Rewrite CSS that Blitz renders differently into CSS that it renders like
 * Chrome. Returns the CSS and one message for each kind of change.
 *
 * The style engine knows only the standard form of `-webkit-line-clamp`, and
 * not the `-webkit-box` that it needs in browsers.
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
  const sizing = postcss.rule({ selector: controls }).append({ prop: "box-sizing", value: "border-box" });
  // `@charset`, `@import` and `@namespace` must stay first.
  const last = root.nodes.findLast(
    (node) => node.type === "atrule" && /^(charset|import|namespace)$/i.test(node.name),
  );
  if (last) last.after(sizing);
  else root.prepend(sizing);
  return {
    css: root.toString(),
    changes: [
      "sized form controls by their border box",
      ...(clamps ? [`replaced ${clamps} -webkit-line-clamp with line-clamp`] : []),
    ],
  };
}
