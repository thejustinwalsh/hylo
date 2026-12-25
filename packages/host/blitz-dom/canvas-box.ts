// Where the picture of the page's canvas goes in the window.
import type { DomElement } from "./dom.ts";
import { getComputedStyle } from "./dom.ts";

/** In pixels of the window. The picture can reach out of the box, which then cuts it. */
export interface CanvasBox {
  /** The part of the window that shows the picture. */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The whole picture. */
  picture: { left: number; top: number; width: number; height: number };
  /** The part of the canvas's own box that the picture covers, when it leaves some free. */
  hole?: { left: number; top: number; right: number; bottom: number };
  /** For `image-rendering: pixelated`. */
  sharp: boolean;
}

/** An `object-position` offset: a share of the free space, or a length. */
function offset(value: string | undefined, free: number, scale: number): number {
  const number = parseFloat(value ?? "50%");
  if (Number.isNaN(number)) return free / 2;
  return value?.endsWith("px") ? number * scale : (free * number) / 100;
}

/** Undefined when the picture fills the window, as that of most games does. */
export function canvasBox(
  canvas: DomElement & { width: number; height: number },
  window: { width: number; height: number },
  scale: number,
): CanvasBox | undefined {
  const style = getComputedStyle(canvas) as unknown as Record<string, string | undefined>;
  const size = (name: string) => (parseFloat(style[name] ?? "") || 0) * scale;
  const outer = canvas.getBoundingClientRect();
  // The content box. Its edges are on whole pixels, as those of its hole in the document.
  const left = Math.round(outer.left * scale + size("borderLeftWidth") + size("paddingLeft"));
  const top = Math.round(outer.top * scale + size("borderTopWidth") + size("paddingTop"));
  const right = Math.round(outer.right * scale - size("borderRightWidth") - size("paddingRight"));
  const bottom = Math.round(outer.bottom * scale - size("borderBottomWidth") - size("paddingBottom"));
  const [across, down] = [Math.max(right - left, 0), Math.max(bottom - top, 0)];
  let [width, height] = [across, down];
  const fit = style.objectFit ?? "fill";
  if (fit !== "fill" && canvas.width && canvas.height) {
    const [x, y] = [across / canvas.width, down / canvas.height];
    const zoom = {
      cover: Math.max(x, y),
      none: scale,
      "scale-down": Math.min(x, y, scale),
      contain: Math.min(x, y),
    }[fit];
    if (zoom) [width, height] = [canvas.width * zoom, canvas.height * zoom];
  }
  const [atX, atY] = (style.objectPosition ?? "50% 50%").split(" ");
  const picture = {
    left: left + (width === across ? 0 : offset(atX, across - width, scale)),
    top: top + (height === down ? 0 : offset(atY, down - height, scale)),
    width,
    height,
  };
  const box: CanvasBox = {
    left: Math.max(left, Math.round(picture.left), 0),
    top: Math.max(top, Math.round(picture.top), 0),
    right: Math.min(right, Math.round(picture.left + width), window.width),
    bottom: Math.min(bottom, Math.round(picture.top + height), window.height),
    picture,
    sharp: /pixelated|crisp-edges/.test(style.imageRendering ?? ""),
  };
  const [x, y] = [Math.round(picture.left) - left, Math.round(picture.top) - top];
  const hole = {
    left: Math.max(x, 0),
    top: Math.max(y, 0),
    right: Math.max(Math.min(Math.round(x + width), across), 0),
    bottom: Math.max(Math.min(Math.round(y + height), down), 0),
  };
  if (hole.left || hole.top || hole.right < across || hole.bottom < down) box.hole = hole;
  // A box can be a part of a pixel smaller than the window.
  const near = (a: number, b: number) => Math.abs(a - b) <= 1;
  const whole =
    near(picture.left, 0) &&
    near(picture.top, 0) &&
    near(picture.left + width, window.width) &&
    near(picture.top + height, window.height);
  return whole && !box.sharp ? undefined : box;
}
