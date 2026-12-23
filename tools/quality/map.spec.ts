import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
export * from "@antithesishq/bombadil/browser/defaults";

const page = extract(({ document }) => {
  const article = document.querySelector("article[id]");
  if (!article?.querySelector("h1")?.textContent?.trim()) return false;
  if (article.querySelectorAll("#quickstart-command pre").length !== 1) return false;
  if (article.id === "optimizer") {
    const diffs = Array.from(article.querySelectorAll(".code-diff"));
    if (
      diffs.length === 0 ||
      !diffs.every((pair) =>
        Array.from(pair.children).every((side) => side.querySelector(".line.diff") !== null),
      )
    )
      return false;
  }
  if (["native", "shaders", "plugins", "ubrowser", "test262", "benchmarks"].includes(article.id)) {
    const links = Array.from(article.querySelectorAll<HTMLAnchorElement>(".catalog-index a"));
    if (
      links.length < 6 ||
      links.some(
        (link) =>
          document.getElementById(link.hash.slice(1))?.querySelectorAll(".pair pre").length !== 2,
      )
    )
      return false;
  }
  const selected = document.querySelector("[data-choice][aria-pressed=true]");
  const examples = Array.from(document.querySelectorAll<HTMLElement>("[data-example]"));
  const visible = examples.filter((example) => !example.hidden);
  return (
    visible.length === 1 &&
    visible[0]?.querySelectorAll(".pair pre").length === 2 &&
    (!selected ||
      selected.getAttribute("data-choice") === visible[0]?.getAttribute("data-example")) &&
    Array.from(document.querySelectorAll('a[href^="#"]')).every(
      (link) => document.getElementById(link.getAttribute("href")!.slice(1)) !== null,
    )
  );
});

export const productHasOneVisibleExampleAndQuickstart = always(() => page.current);
