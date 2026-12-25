// Gives a style sheet the names that Blitz's style engine knows.
import postcss from "postcss";
import { standardDeclaration } from "./names.mjs";

/** Returns how many names it replaced. */
export function useStandardNames(root) {
  let count = 0;
  root.walkDecls((node) => {
    const name = node.prop.toLowerCase();
    const [prop, value] = standardDeclaration(name, node.value);
    if (prop !== name || value !== node.value) {
      node.prop = prop;
      node.value = value;
      count++;
    }
    // With a vertical direction, the box is there to cut its lines.
    if (name === "display" && /^-webkit-(inline-)?box$/i.test(node.value)) {
      const others = node.parent.nodes.filter(({ type }) => type === "decl");
      const cuts = others.some(({ prop, value }) => /line-clamp$/i.test(prop) || (/box-orient$/i.test(prop) && /vertical/i.test(value)));
      if (!cuts) {
        node.value = /inline/i.test(node.value) ? "inline-flex" : "flex";
        count++;
      }
    }
  });
  return count + styleScrollBars(root);
}

const bar = /::-webkit-scrollbar(-thumb|-track)?(?![\w-])((?::[a-z-]+(?:\([^)]*\))?)*)/i;
/** Chrome styles the parts of a scroll bar. Blitz knows whether there is one, and its colors. */
function styleScrollBars(root) {
  let count = 0;
  const colored = [];
  root.walkRules(bar, (rule) => {
    const own = rule.selectors.filter((selector) => bar.test(selector));
    const others = rule.selectors.filter((selector) => !own.includes(selector));
    for (const selector of own) {
      const [, part, state] = bar.exec(selector);
      // The bar of the element, and not of its scroll bar's part under the pointer.
      if (state) continue;
      const element = selector.replace(bar, "").replace(/(^|[\s>+~])$/, "$1*");
      const look = {};
      rule.walkDecls((node) => void (look[node.prop.toLowerCase()] = node.value));
      const color = look["background-color"] ?? look.background;
      const made = [];
      if (!part && (/^none$/i.test(look.display) || /^0(px)?$/.test(look.width ?? look.height)))
        made.push({ prop: "scrollbar-width", value: "none" });
      if (part && color) {
        made.push({ prop: "--hylo" + part.toLowerCase(), value: color });
        if (/thumb/i.test(part)) colored.push([rule, element]);
      }
      if (made.length) rule.before(postcss.rule({ selector: element }).append(...made));
      count++;
    }
    if (others.length) rule.selectors = others;
    else rule.remove();
  });
  for (const [, selector] of colored)
    root.append(
      postcss.rule({ selector: `:where(${selector})` }).append({
        prop: "scrollbar-color",
        value: "var(--hylo-thumb) var(--hylo-track, transparent)",
      }),
    );
  return count;
}
