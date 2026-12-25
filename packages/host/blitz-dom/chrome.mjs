import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");

/**
 * Open a browser without a window. HYLO_CHROME names one. Otherwise use the
 * Chrome that is installed, then the Chromium that `playwright-core install
 * chromium` downloads. `purpose` ends the sentence "Google Chrome is needed to".
 */
export function openChrome(purpose, args = []) {
  const { HYLO_CHROME } = process.env;
  return chromium
    .launch(HYLO_CHROME ? { executablePath: HYLO_CHROME, args } : { channel: "chrome", args })
    .catch((error) => (HYLO_CHROME ? Promise.reject(error) : chromium.launch({ args })))
    .catch((error) => {
      throw new Error(
        `Google Chrome is needed to ${purpose}. Install it, or set HYLO_CHROME ` +
          "to a Chromium browser. " +
          error.message.split("\n")[0],
      );
    });
}
