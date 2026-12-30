// Where the picture of the page's canvas goes in the window.
import type { DomElement } from "./dom.ts";
import { around } from "./dom.ts";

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
  // Read the current properties directly without allocating a style proxy on
  // every repaint. A change elsewhere in the page can still move this canvas.
  const style = (name: string) => canvas.ownerDocument.computed(canvas, name);
  const size = (name: string) => (parseFloat(style(name)) || 0) * scale;
  // The sizes in the style are without transforms, which move the finished picture below.
  const { box: outer, matrix } = canvas.place();
  // The content box. Its edges are on whole pixels, as those of its hole in the document.
  const left = Math.round(outer.x * scale + size("border-left-width") + size("padding-left"));
  const top = Math.round(outer.y * scale + size("border-top-width") + size("padding-top"));
  const right = Math.round((outer.x + outer.width) * scale - size("border-right-width") - size("padding-right"));
  const bottom = Math.round((outer.y + outer.height) * scale - size("border-bottom-width") - size("padding-bottom"));
  const [across, down] = [Math.max(right - left, 0), Math.max(bottom - top, 0)];
  let [width, height] = [across, down];
  const fit = style("object-fit") || "fill";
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
  const [atX, atY] = width === across && height === down ? [] : style("object-position").split(" ");
  const picture = {
    left: left + (width === across ? 0 : offset(atX, across - width, scale)),
    top: top + (height === down ? 0 : offset(atY, down - height, scale)),
    width,
    height,
  };
  const [a, b, c, d, e, f] = matrix;
  const move = (left: number, top: number, right: number, bottom: number) => {
    const from = { x: left, y: top, width: right - left, height: bottom - top };
    const to = around(from, [a, b, c, d, e * scale, f * scale]);
    return { left: to.x, top: to.y, width: to.width, height: to.height };
  };
  const shown = move(
    Math.max(left, Math.round(picture.left)),
    Math.max(top, Math.round(picture.top)),
    Math.min(right, Math.round(picture.left + width)),
    Math.min(bottom, Math.round(picture.top + height)),
  );
  // A turned picture is drawn upright in the box around it.
  const moved = move(picture.left, picture.top, picture.left + width, picture.top + height);
  const box: CanvasBox = {
    left: Math.max(Math.round(shown.left), 0),
    top: Math.max(Math.round(shown.top), 0),
    right: Math.min(Math.round(shown.left + shown.width), window.width),
    bottom: Math.min(Math.round(shown.top + shown.height), window.height),
    picture: moved,
    sharp: /pixelated|crisp-edges/.test(style("image-rendering")),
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
    near(moved.left, 0) &&
    near(moved.top, 0) &&
    near(moved.left + moved.width, window.width) &&
    near(moved.top + moved.height, window.height);
  return whole && !box.sharp ? undefined : box;
}
