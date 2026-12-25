// What the page's modules share about the app on a phone.
import { openLibrary } from "../../hermes.ts";
import { paceFrames } from "../apis/timers.ts";
import { phoneSymbols } from "./symbols.ts";

export const phone = openLibrary("the app", phoneSymbols);
paceFrames(() => phone.hylo_phone_frame_wait());

export interface SafeArea {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
const edges = new Float32Array(4);
/** What the system covers of the page, in points. */
export function safeArea(): SafeArea {
  phone.hylo_phone_safe_area(edges);
  const [top, right, bottom, left] = edges as unknown as [number, number, number, number];
  return { top, right, bottom, left };
}

const part = new Float32Array(4);
/** The part of the page that the keyboard leaves free, or nothing without a keyboard. */
export function visibleArea() {
  if (!phone.hylo_phone_visible_area(part)) return undefined;
  const [left, top, width, height] = part as unknown as [number, number, number, number];
  return { left, top, width, height };
}

type Step = () => void;
const steps = {
  frame: new Set<Step>(),
  hide: new Set<Step>(),
  save: new Set<Step>(),
  show: new Set<Step>(),
  tap: new Set<Step>(),
};
/**
 * Run `step` before each frame, when the app leaves the screen, then to save what
 * the page has, when the app is back, or after a tap. The system can end the app after "save".
 */
export function on(when: keyof typeof steps, step: Step): void {
  steps[when].add(step);
}
export function run(when: keyof typeof steps): void {
  for (const step of steps[when]) step();
}
