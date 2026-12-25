// blitz-dom/browser-basics.ts for a phone, with what its system says about the user.
import { native } from "../native.ts";

export * from "../../../blitz-dom/browser-basics.ts";
export function navigatorFields(): Record<string, unknown> {
  const locale = native.locale();
  const [language = locale] = locale.split("-");
  return {
    language: locale,
    languages: locale === language ? [locale] : [locale, language],
    platform: native.system === "android" ? "Linux armv81" : "iPhone",
    onLine: !native.net.refusal(),
    maxTouchPoints: 5,
    vendor: "",
    cookieEnabled: true,
    webdriver: false,
    doNotTrack: null,
  };
}
