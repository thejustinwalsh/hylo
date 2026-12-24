// Properties for the side-by-side page, checked while Bombadil clicks its
// buttons at random. The page runs the original and the optimized build of
// one app, gives both the same actions, and writes a verdict in `#verdict`.
import { always, eventually } from "@antithesishq/bombadil";

import { extract, weighted } from "@antithesishq/bombadil/browser";
import { clicks, reload } from "@antithesishq/bombadil/browser/defaults/actions";

// The page around the two builds must itself stay free of errors.
export {
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  noConsoleErrors,
} from "@antithesishq/bombadil/browser/defaults";

// Mostly the page's buttons. A reload now and then starts both builds afresh.
// Waiting is always possible, which matters while the builds still load.
export const explore = weighted([
  [60, clicks],
  [2, "Wait"],
  [1, reload],
]);

const verdict = extract(({ document }) => {
  const node = document.querySelector<HTMLElement>("#verdict");
  return {
    ready: node?.dataset.ready === "true",
    equal: node?.dataset.equal !== "false",
    errors: node?.dataset.errors ?? "",
    invariants: node?.dataset.invariants ?? "",
    actions: Number(node?.dataset.actions ?? 0),
  };
});

/** The optimized build is in the same state as the original after every action. */
export const optimizedBuildMatchesOriginal = always(() => verdict.current.equal);

/** Neither build throws, rejects or logs an error. */
export const neitherBuildReportsAnError = always(() => verdict.current.errors === "");

/** The optimized build's state keeps the app's own rules. */
export const stateInvariantsHold = always(() => verdict.current.invariants === "");

/** Both builds load, and the run then drives them: a test that did nothing proves nothing. */
export const bothBuildsLoad = eventually(() => verdict.current.ready).within(20, "seconds");
export const actionsReachTheBuilds = eventually(() => verdict.current.actions >= 5).within(
  25,
  "seconds",
);
