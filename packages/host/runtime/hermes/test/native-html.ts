// A macro for a test's bundle: the page of touch-page.ts with its styles as a build gives them.
import { transformNativeCss } from "../../../dom-composition/native-css.mjs";
import { html } from "./touch-page.ts";

export const nativeHtml = (): string =>
  html.replace(
    /(<style>)([^]*?)<\/style>/,
    (_, open, css) => `${open}${transformNativeCss(css).css}</style>`,
  );
