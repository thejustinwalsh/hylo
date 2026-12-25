// blitz-dom/page.ts for a phone: the page's place on the screen, touches, and the
// events for an app that leaves the screen and returns.
import { DomElement, DomNode, type DomDocument } from "../../../blitz-dom/dom.ts";
import { openPage as open, type PageOptions } from "../../../blitz-dom/page.ts";
import { CSSStyleDeclaration } from "../../../blitz-dom/style-declaration.ts";
import { CssSheet } from "../../../blitz-dom/style-sheets.ts";
import { on, phone, safeArea } from "./app.ts";
import { native, onEnd } from "../native.ts";
import { endHost, nativeWindow } from "./host.ts";
import { openKeyboard } from "./keyboard.ts";
import { readable } from "./document-files.ts";
import type { Display } from "./manifest.ts";
import { createMatchMedia } from "./media.ts";
import { covers, meta } from "./safe-area.ts";
import { cancelTouches, openTouches } from "./touch.ts";

export type { PageOptions } from "../../../blitz-dom/page.ts";
export interface PhonePageOptions extends PageOptions {
  /** manifest.ts gets it from the web app manifest. Without it the bars are hidden. */
  display?: Display;
  /** Keep the page clear of the display's cutouts, also when it has viewport-fit=cover. */
  safeArea?: boolean;
}

const styleId = "hylo-safe-area";
// Blitz knows env(safe-area-inset-top), and it is always 0 there.
const inset = /env\(\s*(safe-area-inset-(?:top|right|bottom|left))\s*(?=[,)])/gi;
const useVariables = (css: string) =>
  readable(css.includes("safe-area-inset") ? css.replace(inset, "var(--hylo-$1") : css);

/** #rgb or #rrggbb */
function hexColor(color: string): number {
  const hex = color.slice(1);
  return parseInt(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex, 16);
}
function themeColor(html: string): number {
  const color = meta(html, "theme-color").trim();
  return /^#([\da-f]{3}|[\da-f]{6})$/i.test(color) ? hexColor(color) : 0;
}

/** The color of the splash page, for the time before its first picture. */
function openingColor({ splash, html }: PhonePageOptions): number {
  const named = themeColor(splash ?? "") || themeColor(html);
  if (named) return named;
  const css = /background(?:-color)?\s*:\s*(#[\da-f]{6}|#[\da-f]{3})\b/i.exec(splash ?? html);
  return css ? hexColor(css[1]!) : 0;
}

/** CSS that a script writes gets the same variables. */
function rewriteScripts(): void {
  const style = CSSStyleDeclaration.prototype;
  const { setProperty } = style;
  style.setProperty = function (name, value, priority) {
    setProperty.call(this, name, typeof value === "string" ? useVariables(value) : value, priority);
  };
  const text = Object.getOwnPropertyDescriptor(style, "cssText")!;
  Object.defineProperty(style, "cssText", {
    ...text,
    set(css: unknown) {
      text.set!.call(this, useVariables(String(css)));
    },
  });
  const { insertRule } = CssSheet.prototype;
  CssSheet.prototype.insertRule = function (css, index) {
    return insertRule.call(this, useVariables(String(css)), index);
  };
  const { setAttribute } = DomElement.prototype;
  DomElement.prototype.setAttribute = function (name: string, value: string) {
    if (name === "style") value = useVariables(String(value));
    // Not of a sound, which the page reads by itself.
    else if (/^(?:src|href)$/.test(name) && /^(?:img|image|link|use)$/i.test(this.localName))
      value = readable(String(value));
    setAttribute.call(this, name, value);
  };
  for (const [owner, name] of [
    [DomNode.prototype, "textContent"],
    [DomElement.prototype, "innerHTML"],
  ] as const) {
    const property = Object.getOwnPropertyDescriptor(owner, name)!;
    Object.defineProperty(owner, name, {
      ...property,
      set(value: string) {
        property.set!.call(this, value == null ? value : useVariables(String(value)));
      },
    });
  }
}

export function openPage(options: PhonePageOptions): ReturnType<typeof open> {
  const { html, display = "fullscreen", safeArea: clear = false } = options;
  const cover = !clear && covers(html);
  phone.hylo_phone_fit(cover, themeColor(html), display !== "fullscreen");
  // The window still has the last picture of the page before.
  if (!native.page) phone.hylo_phone_open(openingColor(options));
  const style = `<style id="${styleId}"></style>`;
  const text = useVariables(html);
  const page = open({
    ...options,
    html: /<head\b[^>]*>/i.test(text)
      ? text.replace(/<head\b[^>]*>/i, (head) => head + style)
      : style + text,
  });
  rewriteScripts();
  onEnd(() => {
    document.close();
    endHost();
  });
  const { document, window } = globalThis as unknown as {
    document: DomDocument;
    window: Window & { dispatchEvent(event: object): void };
  };
  openTouches(document, window as never);
  openKeyboard(nativeWindow!, document);

  let area = "";
  const updateArea = () => {
    const css = Object.entries(safeArea())
      .map(([edge, size]) => `--hylo-safe-area-inset-${edge}:${size}px`)
      .join(";");
    if (css === area) return;
    area = css;
    const element = document.getElementById(styleId);
    if (element) element.textContent = `:root{${css}}`;
  };
  updateArea();
  on("frame", updateArea);

  const media = createMatchMedia(window, display, (feature) => document.media(feature)[1]);
  window.addEventListener("resize", media.resized);
  // The page's scripts ask for it before the first frame, where page.ts sets it.
  let { dark } = nativeWindow!.state;
  if (dark) {
    const { pixelWidth, pixelHeight, width } = nativeWindow!.metrics();
    document.dark = dark;
    document.resize(pixelWidth, pixelHeight, pixelWidth / width);
  }
  on("frame", () => {
    if (dark === document.dark) return;
    dark = document.dark;
    media.resized();
  });
  for (const target of [globalThis, window] as unknown as Record<string, unknown>[]) {
    target.matchMedia = media.matchMedia;
    // Libraries look for the name to see whether there is a touch screen.
    target.ontouchstart = null;
  }
  const { orientation } = screen as unknown as {
    orientation: { type: string; angle: number; dispatchEvent(event: object): void };
  };
  const turn = () => {
    const wide = innerWidth > innerHeight;
    const type = wide ? "landscape-primary" : "portrait-primary";
    if (type === orientation.type) return false;
    Object.assign(orientation, { type, angle: wide ? 90 : 0 });
    return true;
  };
  turn();
  window.addEventListener("resize", () => {
    if (turn()) orientation.dispatchEvent(new Event("change"));
  });

  // The order of the HTML standard, for a page that is kept.
  const show = (visible: boolean) => {
    document.hidden = !visible;
    document.notify("visibilitychange");
  };
  const tell = (type: string, fields = {}) =>
    window.dispatchEvent(Object.assign(new Event(type), fields));
  // The page's own thread stops with its frames, and Android lets the others run.
  const { hyloWorkers } = globalThis as { hyloWorkers?: { pause(paused: boolean): void } };
  on("hide", () => {
    hyloWorkers?.pause(true);
    cancelTouches();
    document.focused = false;
    tell("blur");
    tell("pagehide", { persisted: true });
    show(false);
  });
  on("show", () => {
    hyloWorkers?.pause(false);
    show(true);
    tell("pageshow", { persisted: true });
    document.focused = true;
    tell("focus");
  });
  return page;
}
