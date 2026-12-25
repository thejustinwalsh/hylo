import { expect, test } from "vitest";
import { covers, safeAreaWarning } from "../../host/runtime/hermes/phone/safe-area.ts";

const page = (viewport: string, css = "") =>
  `<head><meta name="viewport" content="${viewport}"><style>${css}</style></head>`;

test("a page under the cutout that does not keep clear of it gets a warning", () => {
  const html = page(
    "width=device-width, viewport-fit=cover",
    "p{bottom:env(safe-area-inset-bottom)}",
  );
  expect(covers(html)).toBe(true);
  expect(safeAreaWarning(html)).toContain("env(safe-area-inset-top)");
});
test("a page that uses the inset, in its styles or its scripts, gets none", () => {
  const top = "env(safe-area-inset-top, 0px)";
  expect(safeAreaWarning(page("viewport-fit=cover", `p{top:${top}}`))).toBeUndefined();
  expect(safeAreaWarning(page("viewport-fit=cover"), [`style.top = "${top}"`])).toBeUndefined();
});
test("a page without viewport-fit=cover gets none", () => {
  expect(safeAreaWarning(page("width=device-width"))).toBeUndefined();
});
