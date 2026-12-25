// Prints, as JSON, what Chrome knows of CSS: its properties, their keywords, and which of the
// conditions and at-rules it takes. The words to try come on the standard input.
import { createRequire } from "node:module";
import { text } from "node:stream/consumers";
const { words, conditions, rules } = JSON.parse(await text(process.stdin));
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch(
  process.env.HYLO_CHROME ? { executablePath: process.env.HYLO_CHROME } : { channel: "chrome" },
);
const page = await browser.newPage();
const known = await page.evaluate(
  ({ words, conditions, rules }) => {
    const names = new Set();
    for (const key in document.body.style) {
      const name = key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()).replace(/^webkit-/, "-webkit-");
      if (CSS.supports(name, "initial")) names.add(name);
    }
    const every = new Set(words.filter((word) => ["color", "width"].every((name) => CSS.supports(name, word))));
    const special = words.filter((word) => !every.has(word));
    const properties = {};
    for (const name of [...names].sort())
      properties[name] = special.filter((word) => CSS.supports(name, word));
    const takes = (rule) => {
      const sheet = new CSSStyleSheet();
      try {
        sheet.insertRule(rule);
        return sheet.cssRules.length > 0;
      } catch {
        return false;
      }
    };
    return {
      properties,
      conditions: conditions.filter((condition) => CSS.supports(condition)),
      rules: rules.filter(takes),
    };
  },
  { words, conditions, rules },
);
await browser.close();
process.stdout.write(JSON.stringify(known));
