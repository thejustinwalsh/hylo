/**
 * States that the style engine never matches. The host sets an attribute for
 * each, so style sheets and `querySelector` ask for that.
 *
 * @param {string} selector
 */
export const matchStates = (selector) =>
  selector
    .replace(/:indeterminate\b/gi, ":is([hylo-indeterminate], progress:not([value]))")
    .replace(/:(-webkit-)?full-?screen\b/gi, "[hylo-fullscreen]")
    .replace(/:popover-open\b/gi, "[hylo-popover]")
    .replace(/:modal\b/gi, "[hylo-modal]");
