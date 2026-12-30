// Fingers as a browser gives them to a page: pointer events and touch events, a
// finger that stays with its element, scrolling, and mouse events and a click
// after a tap.
import {
  type DomEvent,
  DomElement,
  type DomDocument,
  type DomNode,
  getComputedStyle,
} from "../../../blitz-dom/dom.ts";
import { phone, run } from "./app.ts";

interface Contact {
  id: number;
  finger: number;
  /** `Touch.identifier`, the lowest number that no other finger has. */
  identifier: number;
  /** The first of the fingers that are down together. */
  primary: boolean;
  x: number;
  y: number;
  pressure: number;
  startX: number;
  startY: number;
  /** The element under the finger at the start. Touch events stay with it. */
  target: DomElement;
  /** The element that gets the pointer events wherever the finger is. */
  captured: DomElement | null;
  /** What `captured` becomes before the next pointer event. */
  capturing: DomElement | null;
  /** The elements that had `pointerenter`, from the target up. */
  over: DomElement[];
  moved: boolean;
  /** No mouse events: the page prevented `pointerdown`. */
  quiet: boolean;
  /** No mouse events and no click: the page prevented a touch event, or it was no tap. */
  claimed: boolean;
  /** The page prevented `touchstart`, so the browser takes no drag. */
  prevented: boolean;
  scrolling: DomElement | null;
  /** The slider that the finger moves: its value before, and the finger's place in the thumb. */
  slide?: { from: string; offset: number };
  /** The browser took the finger, so its pointer events are over. */
  cancelled: boolean;
}
type Target = { dispatchEvent(event: never): unknown };
type Fields = Record<string, unknown>;
type EventClass = new (type: string, fields?: never) => object;

/** How far a finger moves, in points, before it is a drag and not a tap. */
const slop = 10;
const contacts = new Map<number, Contact>();
// A mouse has 1.
let nextId = 2;
let page: { document: DomDocument & Target; window: Target } | undefined;
let lastTap = { time: -Infinity, x: 0, y: 0, count: 0 };

const parents = (node: DomNode | null): DomElement[] => {
  const all: DomElement[] = [];
  for (let at = node; at; at = at.parentNode) if (at instanceof DomElement) all.push(at);
  return all;
};

/** Dispatch to an element, and up to the window. Returns whether the page let it be. */
function fire(
  type: string,
  target: DomElement,
  name: "Event" | "PointerEvent" | "MouseEvent" | "TouchEvent",
  fields: Fields,
  { bubbles = true, cancelable = true } = {},
): boolean {
  const { document, window } = page!;
  const Class = (globalThis as unknown as Record<string, EventClass>)[name]!;
  const event = new Class(type, { bubbles, cancelable, composed: true, ...fields } as never);
  let prevented = false;
  let stopped = false;
  const path: unknown[] = [];
  for (let node: DomNode | null = target; node; node = node.parentNode) path.push(node);
  const own = (key: string, value: unknown) =>
    Object.defineProperty(event, key, { value, writable: true, configurable: true });
  own("target", target);
  own("currentTarget", null);
  own("stopPropagation", () => void (stopped = true));
  own("stopImmediatePropagation", () => void (stopped = true));
  own("preventDefault", () => void (prevented ||= cancelable));
  Object.defineProperty(event, "defaultPrevented", { get: () => prevented, configurable: true });
  own("composedPath", () => [...path, document, window]);
  for (const node of bubbles ? path : [target]) {
    (node as DomNode).invoke(event as never);
    if (stopped) return !prevented;
  }
  if (!bubbles) return !prevented;
  for (const last of [document, window]) {
    own("currentTarget", last);
    last.dispatchEvent(event as never);
    if (stopped) break;
  }
  return !prevented;
}

const place = ({ x, y }: { x: number; y: number }, target: DomElement): Fields => {
  const local = target.toLocal(x, y);
  return {
    clientX: x,
    clientY: y,
    x,
    y,
    pageX: x,
    pageY: y,
    screenX: x,
    screenY: y,
    offsetX: local.x - target.clientLeft,
    offsetY: local.y - target.clientTop,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
  };
};
function firePointer(
  type: string,
  contact: Contact,
  target: DomElement,
  {
    button = 0,
    buttons = 0,
    coalesced = [] as Fields[],
    ...options
  }: {
    button?: number;
    buttons?: number;
    coalesced?: Fields[];
    bubbles?: boolean;
    cancelable?: boolean;
  } = {},
): boolean {
  if (options.bubbles === false && !target.listens(type)) return true;
  const fields: Fields = {
    ...place(contact, target),
    pointerId: contact.id,
    pointerType: "touch",
    isPrimary: contact.primary,
    width: 1,
    height: 1,
    pressure: buttons ? contact.pressure || 0.5 : 0,
    tangentialPressure: 0,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    button,
    buttons,
    detail: 0,
  };
  return fire(
    type,
    target,
    "PointerEvent",
    {
      ...fields,
      getCoalescedEvents: () => coalesced.map((at) => ({ ...fields, ...at })),
      getPredictedEvents: () => [],
    },
    options,
  );
}
/** One event for the fingers in `changed`. */
function fireTouch(
  type: string,
  changed: Contact[],
  down: boolean,
  target = changed[0]!.target,
): boolean {
  // All three lists describe the same instant. Read each finger's position
  // once per event, before the page has a chance to move its target.
  const positions = new Map<Contact, Fields>();
  const position = (contact: Contact) => {
    let at = positions.get(contact);
    if (!at) positions.set(contact, (at = place(contact, contact.target)));
    return at;
  };
  const touch = (contact: Contact) => ({
    ...position(contact),
    identifier: contact.identifier,
    target: contact.target,
    radiusX: 1,
    radiusY: 1,
    rotationAngle: 0,
    force: contact.pressure,
  });
  const list = (all: Contact[]) => {
    const items = all.map(touch);
    return Object.assign(items, { item: (index: number) => items[index] ?? null });
  };
  const touches = [...contacts.values()].filter((contact) => down || !changed.includes(contact));
  return fire(
    type,
    target,
    "TouchEvent",
    {
      touches: list(touches),
      targetTouches: list(touches.filter((contact) => contact.target === target)),
      changedTouches: list(changed),
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    },
    { cancelable: type !== "touchcancel" && !changed.some((contact) => contact.scrolling) },
  );
}

/** Tell the elements that the finger is over other ones. */
function moveOver(contact: Contact, next: DomElement | null, buttons: number): void {
  const before = contact.over;
  const after = parents(next);
  if (before[0] === after[0]) return;
  contact.over = after;
  const options = { button: buttons && before.length ? -1 : 0, buttons };
  const quiet = { ...options, bubbles: false, cancelable: false };
  if (before[0]) firePointer("pointerout", contact, before[0], options);
  for (const node of before)
    if (!after.includes(node)) firePointer("pointerleave", contact, node, quiet);
  if (after[0]) firePointer("pointerover", contact, after[0], options);
  for (const node of [...after].reverse())
    if (!before.includes(node)) firePointer("pointerenter", contact, node, quiet);
}
/** Do what the page and the system asked for since the last pointer event. */
function capture(contact: Contact, buttons: number, button = 0): void {
  const { captured: before, capturing: element } = contact;
  if (before === element) return;
  contact.captured = element;
  const options = { button, buttons, cancelable: false };
  if (before) firePointer("lostpointercapture", contact, before, options);
  if (element) firePointer("gotpointercapture", contact, element, options);
}
const elementAt = ({ x, y }: { x: number; y: number }): DomElement =>
  page!.document.elementFromPoint(x, y) ?? page!.document.documentElement;

function down(finger: number, x: number, y: number, pressure: number): void {
  const { document } = page!;
  const primary = contacts.size === 0;
  const target = document.elementFromPoint(x, y) ?? document.documentElement;
  const contact: Contact = {
    id: nextId++,
    finger,
    identifier: 0,
    primary,
    x,
    y,
    pressure,
    startX: x,
    startY: y,
    target,
    captured: null,
    capturing: target,
    over: [],
    moved: false,
    quiet: false,
    claimed: !primary,
    prevented: false,
    scrolling: null,
    cancelled: false,
  };
  // Two fingers are a gesture, and no tap.
  if (!primary) for (const other of contacts.values()) other.claimed = true;
  const used = new Set([...contacts.values()].map((other) => other.identifier));
  while (used.has(contact.identifier)) contact.identifier++;
  contacts.set(finger, contact);
  if (primary) press(contact);
  moveOver(contact, target, 1);
  contact.quiet = !firePointer("pointerdown", contact, target, { buttons: 1 });
  if (!fireTouch("touchstart", [contact], true)) contact.claimed = contact.prevented = true;
  else if (primary && target.isSlider && !target.disabled) hold(contact);
}

// A finger moves a slider by its touch events, so there are no mouse events, no click and
// no focus as with a mouse.
/** Where the middle of a slider's thumb is at its lowest value, and how far it can go, in the
 *  slider's own pixels. */
function track(slider: DomElement) {
  const size = (name: string, part?: string) =>
    Number.parseFloat(String(getComputedStyle(slider, part)[name])) || 0;
  const [left, right] = [size("borderLeftWidth"), size("borderRightWidth")];
  const thumb = size("width", "::after");
  const { width } = slider.place().box;
  return { start: left + thumb / 2, room: width - left - right - thumb, thumb };
}
function hold(contact: Contact): void {
  const { target } = contact;
  const { x } = target.toLocal(contact.x, contact.y);
  const { start, room, thumb } = track(target);
  const { min, max } = target.slider;
  const ratio = max > min ? (target.valueAsNumber - min) / (max - min) : 0;
  const offset = x - start - ratio * room;
  const inside = Math.abs(offset) <= thumb / 2;
  contact.slide = { from: target.value, offset: inside ? offset : 0 };
  if (!inside) slideTo(contact);
}
function slideTo({ target, slide, ...at }: Contact): void {
  const { x } = target.toLocal(at.x, at.y);
  const { start, room } = track(target);
  const { min, max } = target.slider;
  if (room > 0) target.slide(min + ((x - slide!.offset - start) / room) * (max - min));
}
function letGo({ target, slide }: Contact): void {
  if (target.value !== slide!.from) fire("change", target, "Event", {}, { cancelable: false });
}

/** Whether touch-action lets the browser take a drag, and the element that it then scrolls.
 *  In Chrome, a drag of two fingers needs what a pinch needs. */
function pan(from: DomElement, sideways: boolean): { scrolls: DomElement | null } | undefined {
  const needs = contacts.size > 1 ? "pinch-zoom" : sideways ? "pan-x" : "pan-y";
  let scrolls: DomElement | null = null;
  for (const node of parents(from)) {
    const action = String(getComputedStyle(node).touchAction || node.style.touchAction || "auto");
    if (!/auto|manipulation/.test(action) && !action.includes(needs)) return undefined;
    if (!scrolls && node.scrolls()) scrolls = node;
    if (scrolls && needs !== "pinch-zoom") break;
  }
  return { scrolls };
}
type Points = { x: number; y: number; pressure: number }[];
/** Each finger's moves since the last frame, as one event for each. */
function move(moves: Map<Contact, Points>): void {
  const before = new Map([...moves.keys()].map((contact) => [contact, { ...contact }]));
  const targets = new Map<DomElement, Contact[]>();
  for (const [contact, points] of moves) {
    Object.assign(contact, points.at(-1));
    const { target } = contact;
    if (targets.has(target)) targets.get(target)!.push(contact);
    else targets.set(target, [contact]);
    if (contact.cancelled) continue;
    capture(contact, 1, -1);
    const over = contact.captured ?? elementAt(contact);
    moveOver(contact, over, 1);
    const coalesced = points.map((at) => ({ clientX: at.x, clientY: at.y, pressure: at.pressure }));
    firePointer("pointermove", contact, over, { button: -1, buttons: 1, coalesced });
  }
  // As in Chrome, each target hears of all fingers that moved, and only then the browser
  // takes a drag.
  const all = [...moves.keys()];
  const free = new Map(
    [...targets.keys()].map((target) => [target, fireTouch("touchmove", all, true, target)]),
  );
  for (const [target, fingers] of targets)
    for (const contact of fingers) drag(contact, before.get(contact)!, free.get(target)!);
}
/** Like Chrome, take a drag that touch-action allows, also when nothing scrolls. The page gets
 *  `pointercancel` for each finger, and its touch events go on. */
function take(contact: Contact, sideways: boolean): void {
  const fingers = [...contacts.values()];
  const allows = (finger: Contact) => !finger.prevented && pan(finger.target, sideways);
  if (!fingers.every(allows)) return;
  if (!fingers.some((finger) => finger.scrolling))
    contact.scrolling = pan(contact.target, sideways)!.scrolls;
  for (const finger of fingers) cancelPointer(finger);
}
function drag(contact: Contact, { x, y }: Contact, free: boolean): void {
  const [dx, dy] = [contact.x - contact.startX, contact.y - contact.startY];
  if (!contact.moved && Math.hypot(dx, dy) > slop) {
    contact.moved = true;
    const sideways = Math.abs(dx) > Math.abs(dy);
    if (free && !(contact.slide && sideways)) take(contact, sideways);
    contact.claimed = true;
  }
  contact.scrolling?.scrollBy(x - contact.x, y - contact.y);
  if (contact.slide && contact.moved && free && !contact.cancelled) slideTo(contact);
}
function endPointer(contact: Contact): void {
  contact.capturing = null;
  capture(contact, 0);
  moveOver(contact, null, 0);
}
function cancelPointer(contact: Contact): void {
  if (contact.cancelled) return;
  // As in Chrome, a capture that waits for the next event never comes.
  contact.cancelled = true;
  firePointer("pointercancel", contact, contact.captured ?? contact.target, { cancelable: false });
  endPointer(contact);
}
function up(contact: Contact): void {
  if (!contact.cancelled) {
    page!.document.activate();
    capture(contact, 0);
    firePointer("pointerup", contact, contact.captured ?? elementAt(contact));
    endPointer(contact);
  }
  const free = fireTouch("touchend", [contact], false);
  contacts.delete(contact.finger);
  if (contact.primary) release(contact);
  if (contact.slide) letGo(contact);
  else if (free && !contact.claimed) tap(contact);
}
function tap(contact: Contact): void {
  const now = performance.now();
  const near = Math.hypot(contact.x - lastTap.x, contact.y - lastTap.y) < 40;
  const count = now - lastTap.time < 300 && near ? lastTap.count + 1 : 1;
  lastTap = { time: now, x: contact.x, y: contact.y, count };
  const mouse = (type: string, target: DomElement, buttons: number, detail: number) =>
    fire(type, target, "MouseEvent", {
      ...place(contact, target),
      button: 0,
      buttons,
      detail,
      movementX: 0,
      movementY: 0,
    });
  const click = (target: DomElement) =>
    fire("click", target, "PointerEvent", {
      ...place(contact, target),
      button: 0,
      buttons: 0,
      detail: count,
      pointerId: contact.id,
      pointerType: "touch",
      isPrimary: true,
    });
  let clicked: DomElement | undefined;
  const answer: Gate = (target, { type }) => {
    if (type === "click") {
      // The start's element can be gone, or can have moved away from the finger.
      const around = parents(contact.target);
      clicked = parents(target).find((node) => around.includes(node));
      return clicked ? click(clicked) : false;
    }
    if (contact.quiet || !/^mouse(move|down|up)$/.test(type)) return true;
    return mouse(type, target, type === "mousedown" ? 1 : 0, type === "mousemove" ? 0 : count);
  };
  // Blitz selects a word with its second click.
  if (count === 2) {
    drive("down", contact, no);
    drive("cancel", contact, no);
  }
  for (const kind of ["move", "down", "up"] as const) drive(kind, contact, answer);
  if (clicked && count === 2) mouse("dblclick", clicked, 0, 2);
  run("tap");
}
function cancel(contact: Contact): void {
  cancelPointer(contact);
  fireTouch("touchcancel", [contact], false);
  contacts.delete(contact.finger);
  if (contact.primary) release(contact);
}

// Blitz sends its own events for a pointer. The ones above follow the rules for a finger,
// so Blitz's are only asked what the page prevents, and Blitz then does what a browser
// does for a tap: the focus, the caret, check boxes, labels and forms.
type Gate = (element: DomElement, event: DomEvent) => boolean;
let gate: Gate | undefined;
/** The events that the gate answers. */
let asked: RegExp;
const own = /^(pointer|gotpointer|lostpointer|mouse|click|auxclick|dblclick|contextmenu)/;
function guard(): void {
  const { send } = DomElement.prototype;
  DomElement.prototype.send = function (event) {
    const answer = gate;
    if (!answer) return send.call(this, event);
    // A listener can click something itself.
    gate = undefined;
    try {
      return asked.test(event.type) ? answer(this, event) : send.call(this, event);
    } finally {
      gate = answer;
      // After the click, a label clicks its control. That is an event of the page.
      if (event.type === "click") asked = /^dblclick$/;
    }
  };
}
function drive(kind: "move" | "down" | "up" | "cancel", { x, y }: Contact, answer: Gate): void {
  gate = answer;
  asked = own;
  try {
    const keys = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
    const buttons = { button: kind === "move" ? -1 : 0, buttons: kind === "down" ? 1 : 0 };
    // The list of a select has higher rows for a finger.
    const type = kind === "down" ? { pointerType: "touch" } : {};
    page!.document.pointerInput(kind, { clientX: x, clientY: y, ...buttons, ...keys, ...type });
  } finally {
    gate = undefined;
  }
}
const no: Gate = () => false;
/** Set :hover and :active. A prevented press does nothing else. */
const press = (contact: Contact) => drive("down", contact, no);
/** The press must not count as a click before the tap, so another place gets one. */
function release(contact: Contact): void {
  const away = { ...contact, x: -100, y: -100 };
  drive("down", away, no);
  drive("cancel", away, no);
}

// The open list of a select lies over the page, which hears nothing of its touches: a tap
// chooses, a drag scrolls, and a touch beside it closes it.
let listed: { finger: number; x: number; y: number; from: number; scrolls: boolean } | undefined;
/** Returns whether the touch was for an open list. */
function touchList(kind: number, finger: number, x: number, y: number): boolean {
  const { document } = page!;
  const point = (type: "down" | "up") =>
    document.pointerInput(type, {
      ...{ clientX: x, clientY: y, button: 0, buttons: type === "down" ? 1 : 0 },
      ...{ shiftKey: false, ctrlKey: false, altKey: false, metaKey: false },
    });
  if (listed && listed.finger !== finger) return true;
  const list = document.querySelector("hylo-list");
  if (!listed) {
    if (kind !== 0 || !list || contacts.size) return false;
    const under = document.elementFromPoint(x, y);
    listed = { finger, x, y, from: y, scrolls: false };
    if (!under || !list.contains(under)) point("down");
    return true;
  }
  if (list && kind === 1) {
    listed.scrolls ||= Math.abs(y - listed.from) > slop;
    if (listed.scrolls) list.scrollTop += listed.y - y;
    listed.y = y;
  }
  if (kind < 2) return true;
  const chooses = list && kind === 2 && !listed.scrolls;
  listed = undefined;
  if (chooses) {
    point("down");
    point("up");
  }
  return true;
}

const event = new Float64Array(5);
/** Give the page the touches since the last frame. */
export function drainTouches(): void {
  // Like a browser, one event for all moves of a finger in a frame.
  const moves = new Map<Contact, Points>();
  const flush = () => {
    if (moves.size) move(moves);
    moves.clear();
  };
  while (phone.hylo_phone_next_touch(event)) {
    if (!page) continue;
    const [kind, finger, x, y, pressure] = event as unknown as [
      number,
      number,
      number,
      number,
      number,
    ];
    if (touchList(kind, finger, x, y)) continue;
    const contact = contacts.get(finger);
    if (kind === 1) {
      if (!contact) continue;
      const points = moves.get(contact);
      const last = points?.at(-1) ?? contact;
      // Android repeats the fingers that did not move.
      if (last.x === x && last.y === y) continue;
      if (points) points.push({ x, y, pressure });
      else moves.set(contact, [{ x, y, pressure }]);
      continue;
    }
    flush();
    if (contact && kind !== 2) cancel(contact);
    if (kind === 0) down(finger, x, y, pressure);
    else if (contact && kind === 2) {
      Object.assign(contact, { x, y });
      up(contact);
    }
  }
  flush();
}
export function cancelTouches(): void {
  listed = undefined;
  for (const contact of [...contacts.values()]) cancel(contact);
}

/** Give touches to this page, and pointer capture to its elements. */
export function openTouches(document: DomDocument, window: Target): void {
  page = { document: document as DomDocument & Target, window };
  guard();
  document.answersPointer = (type) => !!gate && asked.test(type);
  const find = (id: number) => [...contacts.values()].find((contact) => contact.id === id);
  Object.assign(DomElement.prototype, {
    setPointerCapture(this: DomElement, id: number) {
      const contact = find(id);
      if (contact && !contact.cancelled) contact.capturing = this;
      // The mouse's pointer has no capture in the host.
      else if (id !== 1) throw new DOMException(`No pointer has the id ${id}`, "NotFoundError");
    },
    releasePointerCapture(this: DomElement, id: number) {
      const contact = find(id);
      if (contact?.capturing === this) contact.capturing = null;
    },
    hasPointerCapture(this: DomElement, id: number) {
      return find(id)?.capturing === this;
    },
  });
}
