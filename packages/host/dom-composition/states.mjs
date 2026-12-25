import { standardSelector } from "./names.mjs";

/**
 * States that the style engine never matches. The host sets an attribute for
 * each, so style sheets and `querySelector` ask for that.
 *
 * @param {string} selector
 */
export const matchStates = (selector) =>
  standardSelector(selector)
    .replace(/:indeterminate\b/gi, ":is([hylo-indeterminate], progress:not([value]))")
    .replace(/:(-webkit-)?full-?screen\b/gi, "[hylo-fullscreen]")
    .replace(/:popover-open\b/gi, "[hylo-popover]")
    .replace(/:modal\b/gi, "[hylo-modal]")
    // The page's `showModal` puts the backdrop after the dialog.
    .replace(/(^|[\s,>+~(])(?=::backdrop\b)/gi, "$1*")
    .replace(/::backdrop\b/gi, " + hylo-backdrop")
    .replace(/(^|[\s,>+~(])(?=::(-webkit-)?file-(selector|upload)-button\b)/gi, "$1input")
    .replace(/::(-webkit-)?file-(selector|upload)-button\b/gi, " > hylo-file-button");
