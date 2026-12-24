import postcss from "postcss";
import selectorParser from "postcss-selector-parser";

// Chrome and the HTML standard size these controls by their border box. Blitz's
// default stylesheet does not. `:where` keeps any rule of the page stronger.
const controls =
  ":where(button, select, input:is([type=radio i], [type=checkbox i], [type=reset i], " +
  "[type=button i], [type=submit i], [type=color i], [type=search i]))";

/**
 * Rewrite CSS that Blitz renders differently into CSS that it renders like
 * Chrome. Returns the CSS and one message for each kind of change.
 *
 * Blitz 0.3 never matches `:focus-visible`. `:focus` shows the same ring, and
 * also shows it after a click.
 *
 * @param {string} css
 * @returns {{ css: string, changes: string[] }}
 */
export function transformNativeCss(css) {
  const root = postcss.parse(css);
  let focus = 0;
  const rewrite = selectorParser((selectors) => {
    selectors.walkPseudos((pseudo) => {
      if (pseudo.value.toLowerCase() !== ":focus-visible") return;
      pseudo.value = ":focus";
      focus++;
    });
  });
  root.walkRules((rule) => {
    if (/:focus-visible/i.test(rule.selector)) rule.selector = rewrite.processSync(rule.selector);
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
      ...(focus ? [`replaced :focus-visible with :focus in ${focus} selectors`] : []),
    ],
  };
}
