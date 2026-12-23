import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";
export * from "@antithesishq/bombadil/browser/defaults";

const map = extract(({ document }) => {
  const products = Array.from(document.querySelectorAll("article[id]"));
  return (
    products.length > 0 &&
    products.every(
      (product) =>
        product.querySelector("h2")?.textContent?.trim() &&
        product.querySelectorAll("pre").length === 1 &&
        product.querySelectorAll("a[href]").length > 0,
    ) &&
    Array.from(document.querySelectorAll('a[href^="#"]')).every(
      (link) => document.getElementById(link.getAttribute("href")!.slice(1)) !== null,
    )
  );
});

export const eachProductHasOneQuickstartAndAWorkingAnchor = always(() => map.current);
