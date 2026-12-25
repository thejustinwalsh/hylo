// `element.animate()`. Blitz plays CSS animations, so each script animation
// becomes `@keyframes` in a style element, and an `animation` for its element.
// The time, the state and the events are kept here.
import type { DomDocument, DomElement } from "./dom.ts";
import { eventClasses } from "./browser-state.ts";

type Frame = { offset: number; easing: string; given: number | null; look: Record<string, string> };
export type Keyframes = Record<string, unknown>[] | Record<string, unknown> | null;
type Curve = (t: number) => number;
const curves: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};
const kebab = (name: string) =>
  name.startsWith("--") ? name : name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());

/** The function of an easing, or undefined for one with steps or points. */
function curveOf(easing: string): Curve | undefined {
  if (easing === "linear") return (t) => t;
  const written = /^cubic-bezier\(([^)]*)\)$/.exec(easing)?.[1]?.split(",").map(Number);
  const [x1, y1, x2, y2] = curves[easing] ?? written ?? [];
  if (y2 === undefined) return undefined;
  const at = (a: number, b: number, t: number) =>
    3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (x) => {
    if (x <= 0 || x >= 1) return Math.min(1, Math.max(0, x));
    let [low, high] = [0, 1];
    for (let i = 0; i < 30; i++) {
      const middle = (low + high) / 2;
      if (at(x1!, x2!, middle) < x) low = middle;
      else high = middle;
    }
    return at(y1!, y2!, low);
  };
}
/** When a curve first reaches a value. */
function reaches(curve: Curve, value: number): number {
  if (value <= 0 || value >= 1) return Math.min(1, Math.max(0, value));
  let high = 0;
  while (high < 1 && curve(high) < value) high += 1 / 256;
  let low = Math.max(0, high - 1 / 256);
  for (let i = 0; i < 20; i++) {
    const middle = (low + high) / 2;
    if (curve(middle) < value) low = middle;
    else high = middle;
  }
  return high;
}

/** One form for the two in which scripts write keyframes. */
function normalize(keyframes: Keyframes): Frame[] {
  let frames: Record<string, unknown>[];
  let written: unknown[] | undefined;
  if (Array.isArray(keyframes)) frames = keyframes.map((frame) => ({ ...frame }));
  else {
    const { offset, easing, composite: _, ...properties } = keyframes ?? {};
    const byOffset = new Map<number, Record<string, unknown>>();
    for (const [name, value] of Object.entries(properties)) {
      const values = Array.isArray(value) ? value : [value];
      for (const [i, item] of values.entries()) {
        const at = values.length === 1 ? 1 : i / (values.length - 1);
        byOffset.set(at, { ...byOffset.get(at), [name]: item });
      }
    }
    frames = [...byOffset].sort(([a], [b]) => a - b).map(([at, frame]) => ({ ...frame, offset: at }));
    const list = (value: unknown) => (value === undefined ? [] : [value].flat());
    written = list(offset);
    for (const [i, value] of written.entries())
      if (frames[i] && value !== null) frames[i].offset = value;
    const easings = list(easing);
    if (easings.length) for (const [i, frame] of frames.entries()) frame.easing = easings[i % easings.length];
  }
  const offsets = frames.map(({ offset }) => (offset == null ? undefined : Number(offset)));
  if (offsets.length) offsets[offsets.length - 1] ??= 1;
  if (offsets.length > 1) offsets[0] ??= 0;
  let before = 0;
  for (const [i, offset] of offsets.entries()) {
    if (offset === undefined) continue;
    if (!(offset >= (offsets[before] ?? 0) && offset <= 1))
      throw new TypeError("The offsets of keyframes must rise from 0 to 1");
    for (let k = before + 1; k < i; k++)
      offsets[k] = offsets[before]! + ((offset - offsets[before]!) * (k - before)) / (i - before);
    before = i;
  }
  return frames.map((frame, i) => {
    const { offset, easing, composite: _, ...values } = frame;
    const given = written ? written[i] : offset;
    const set = Object.entries(values).filter(([, value]) => value != null);
    return {
      offset: offsets[i]!,
      easing: String(easing ?? "linear"),
      given: given == null ? null : Number(given),
      look: Object.fromEntries(set.map(([name, value]) => [name, String(value)])),
    };
  });
}

type Timing = {
  delay: number;
  endDelay: number;
  duration: number | "auto";
  iterations: number;
  iterationStart: number;
  direction: string;
  easing: string;
  fill: string;
};
const defaults: Timing = {
  delay: 0,
  endDelay: 0,
  duration: "auto",
  iterations: 1,
  iterationStart: 0,
  direction: "normal",
  easing: "linear",
  fill: "auto",
};
export type AnimateOptions = Partial<Timing> & {
  id?: string;
  pseudoElement?: string | null;
  playbackRate?: number;
};

export class KeyframeEffect {
  /** The animation that plays the effect. */
  owner?: ScriptAnimation;
  frames: Frame[];
  timing: Timing;
  readonly pseudoElement: string | null;
  constructor(
    readonly target: DomElement | null,
    keyframes: Keyframes,
    options: number | AnimateOptions = {},
  ) {
    this.frames = normalize(keyframes);
    const given = typeof options === "number" ? { duration: options } : options;
    this.pseudoElement = given.pseudoElement ?? null;
    this.timing = { ...defaults };
    this.updateTiming(given);
  }
  updateTiming(changes: Partial<Timing> = {}): void {
    const timing: Record<string, unknown> = { ...this.timing };
    for (const name of Object.keys(defaults))
      if (changes[name as keyof Timing] !== undefined) timing[name] = changes[name as keyof Timing];
    const { duration, iterations } = timing as Timing;
    if ((duration !== "auto" && !(duration >= 0)) || !(iterations >= 0))
      throw new TypeError("The duration and the iterations of an animation cannot be negative");
    this.timing = timing as Timing;
    this.owner?.changed();
  }
  getTiming(): Timing {
    return { ...this.timing };
  }
  getComputedTiming() {
    const { duration, delay, iterationStart, iterations, direction, fill, easing } = this.timing;
    const time = this.owner?.currentTime ?? null;
    const active = this.active;
    const before = time === null || time < delay;
    const after = time !== null && time >= delay + active;
    const shown =
      time !== null &&
      !(before && !/^(backwards|both)$/.test(fill)) &&
      !(after && !/^(forwards|both)$/.test(fill));
    let progress: number | null = null;
    let currentIteration: number | null = null;
    if (shown) {
      const inside = Math.min(active, Math.max(0, time - delay));
      const overall = iterationStart + (this.length ? inside / this.length : after ? iterations : 0);
      const ends = after && overall > 0 && overall % 1 === 0;
      currentIteration = ends ? overall - 1 : Math.floor(overall);
      const simple = ends ? 1 : overall % 1;
      const odd = currentIteration % 2 === 1;
      const back =
        direction === "reverse" ||
        (direction === "alternate" && odd) ||
        (direction === "alternate-reverse" && !odd);
      progress = (curveOf(easing) ?? ((t) => t))(back ? 1 - simple : simple);
    }
    return {
      ...this.timing,
      fill: fill === "auto" ? "none" : fill,
      duration: duration === "auto" ? 0 : duration,
      activeDuration: active,
      endTime: this.end,
      localTime: time,
      progress,
      currentIteration,
    };
  }
  getKeyframes() {
    return this.frames.map(({ offset, easing, given, look }) => ({
      ...look,
      offset: given,
      computedOffset: offset,
      easing,
      composite: "auto",
    }));
  }
  setKeyframes(keyframes: Keyframes): void {
    this.frames = normalize(keyframes);
    this.base = undefined;
    this.owner?.changed();
  }
  get length(): number {
    return this.timing.duration === "auto" ? 0 : Number(this.timing.duration);
  }
  get active(): number {
    return this.length && this.timing.iterations ? this.length * this.timing.iterations : 0;
  }
  get end(): number {
    return Math.max(0, this.timing.delay + this.active + this.timing.endDelay);
  }
  /** The names of the CSS properties that change. */
  get properties(): string[] {
    const names = this.frames.flatMap(({ look }) => Object.keys(look));
    return [...new Set(names.map(cssName))];
  }
  /** What the first or last keyframe leaves out, by the value from before the animation. */
  base?: Record<string, string>;
  /** Whether all keyframes at a place set the property. */
  has(property: string, offset: number): boolean {
    return this.frames.some((frame) => frame.offset === offset && Object.keys(frame.look).some((name) => cssName(name) === property));
  }
  /** The `@keyframes` rule. */
  rule(name: string): string {
    const whole = this.timing.easing.trim();
    const curve = whole === "linear" ? undefined : curveOf(whole);
    // In CSS an easing belongs to the way between two keyframes, and here to the
    // whole animation. They are the same with two keyframes that have none.
    const simple = this.frames.length <= 2 && this.frames.every(({ easing }) => easing === "linear");
    let last = -1;
    const frames = [...this.frames];
    for (const offset of [0, 1]) {
      const look = Object.fromEntries(
        Object.entries(this.base ?? {}).filter(([property]) => !this.has(property, offset)),
      );
      if (!Object.keys(look).length) continue;
      const at = frames.find((frame) => frame.offset === offset);
      const frame = { easing: "linear", given: null, ...at, offset, look: { ...at?.look, ...look } };
      if (at) frames[frames.indexOf(at)] = frame;
      else if (offset) frames.push(frame);
      else frames.unshift(frame);
    }
    const rules = frames.map(({ offset, easing, look }, i) => {
      let at = offset;
      let timing = whole !== "linear" && (simple || !curve) ? whole : easing;
      if (curve && !simple) {
        const end = frames[i + 1]?.offset ?? 1;
        at = reaches(curve, offset);
        const until = reaches(curve, end);
        const inner = curveOf(easing) ?? ((t: number) => t);
        const points = Array.from({ length: 41 }, (_, k) => {
          const value = curve(at + ((until - at) * k) / 40);
          return +inner(end > offset ? (value - offset) / (end - offset) : 1).toFixed(4);
        });
        timing = `linear(${points.join(", ")})`;
      }
      // Two keyframes at the same place make a jump. CSS would merge them.
      at = Math.min(1, Math.max(at, last + 1e-6));
      last = at;
      const lines = Object.entries(look).map(([name, value]) => `${cssName(name)}: ${value};`);
      return `${+(at * 100).toFixed(4)}% { animation-timing-function: ${timing}; ${lines.join(" ")} }`;
    });
    return `@keyframes ${name} { ${rules.join(" ")} }`;
  }
}
const cssName = (name: string) =>
  name === "cssFloat" ? "float" : name === "cssOffset" ? "offset" : kebab(name);

let names = 0;
export class ScriptAnimation extends EventTarget {
  id = "";
  readonly replaceState = "active";
  /** The name of its current `@keyframes`. A new one starts Blitz's animation again. */
  name = "";
  #start: number | null = null;
  #hold: number | null = null;
  #rate = 1;
  #pending = false;
  #paused = false;
  #finished = Promise.withResolvers<ScriptAnimation>();
  #ready = Promise.withResolvers<ScriptAnimation>();
  #isFinished = false;
  #effect: KeyframeEffect | null = null;

  constructor(
    effect: KeyframeEffect | null = null,
    readonly timeline: { currentTime: number } = { get currentTime() { return performance.now(); } },
  ) {
    super();
    this.#ready.resolve(this);
    this.effect = effect;
  }
  get effect() {
    return this.#effect;
  }
  set effect(effect: KeyframeEffect | null) {
    if (this.#effect) this.#animations?.remove(this);
    if (this.#effect) this.#effect.owner = undefined;
    this.#effect = effect;
    if (effect) effect.owner = this;
    this.changed();
  }
  get #animations(): Animations | undefined {
    return this.#effect?.target?.ownerDocument.animations;
  }
  get #end() {
    return this.#effect?.end ?? 0;
  }
  get finished() {
    return this.#finished.promise;
  }
  get ready() {
    return this.#ready.promise;
  }
  get pending() {
    return this.#pending;
  }
  get startTime(): number | null {
    return this.#start;
  }
  set startTime(time: number | null) {
    const now = this.currentTime;
    this.#start = time;
    this.#hold = time === null ? now : null;
    this.#paused = false;
    this.#settle();
    this.changed();
  }
  get currentTime(): number | null {
    if (this.#hold !== null) return this.#hold;
    if (this.#start === null) return null;
    const time = (this.timeline.currentTime - this.#start) * this.#rate;
    return this.#rate < 0 ? Math.max(0, time) : Math.min(this.#end, time);
  }
  set currentTime(time: number | null) {
    if (time === null) {
      if (this.currentTime !== null) throw new TypeError("The time of an animation cannot be null");
      return;
    }
    if (this.#paused || this.#pending || this.#start === null || !this.#rate) this.#hold = Number(time);
    else this.#start = this.timeline.currentTime - Number(time) / this.#rate;
    this.#reopen();
    this.changed();
  }
  get playbackRate() {
    return this.#rate;
  }
  set playbackRate(rate: number) {
    const time = this.currentTime;
    this.#rate = Number(rate);
    if (time !== null) this.currentTime = time;
  }
  updatePlaybackRate(rate: number): void {
    this.playbackRate = rate;
  }
  get playState(): "idle" | "paused" | "finished" | "running" {
    const time = this.currentTime;
    if (time === null) return "idle";
    if (this.#paused) return "paused";
    return this.#ended(time) ? "finished" : "running";
  }
  #ended(time: number) {
    return this.#rate > 0 ? time >= this.#end : this.#rate < 0 && time <= 0;
  }
  play(): void {
    const time = this.currentTime;
    const outside = time === null || time < 0 || time > this.#end || (!this.#paused && this.#ended(time));
    if (this.#rate < 0 && this.#end === Infinity)
      throw new DOMException("An endless animation cannot run backwards", "InvalidStateError");
    if (outside) this.#hold = this.#rate < 0 ? this.#end : 0;
    else if (this.playState === "running") return;
    else this.#hold = time;
    this.#start = null;
    this.#paused = false;
    this.#wait();
    this.#reopen();
    this.changed();
  }
  pause(): void {
    if (this.#paused) return;
    this.#hold = this.currentTime ?? (this.#rate < 0 ? this.#end : 0);
    this.#start = null;
    this.#paused = true;
    this.#wait();
    this.#reopen();
    this.changed();
  }
  reverse(): void {
    this.#rate = -this.#rate;
    const time = this.currentTime;
    const running = this.#start !== null;
    if (running && time !== null) {
      // The time stays, and from now on it runs the other way.
      const held = (this.timeline.currentTime - this.#start!) * -this.#rate;
      this.#hold = Math.min(this.#end, Math.max(0, held));
      this.#start = null;
    }
    this.#paused = true;
    this.play();
  }
  finish(): void {
    if (!this.#rate || (this.#rate > 0 && this.#end === Infinity))
      throw new DOMException("An endless animation cannot finish", "InvalidStateError");
    const time = this.#rate > 0 ? this.#end : 0;
    this.#hold = null;
    this.#start = this.timeline.currentTime - time / this.#rate;
    this.#paused = false;
    this.#settle();
    this.#complete();
    this.changed();
  }
  cancel(): void {
    if (this.playState !== "idle") {
      if (!this.#isFinished) {
        this.#finished.promise.catch(() => {});
        this.#finished.reject(new DOMException("The animation was canceled", "AbortError"));
      }
      this.#finished = Promise.withResolvers();
      this.#isFinished = false;
      this.#announce("cancel");
    }
    this.#start = this.#hold = null;
    this.#paused = false;
    this.#settle();
    this.changed();
  }
  persist(): void {}
  /** Write the current look into the element's style. */
  commitStyles(): void {
    const { target, properties } = this.#effect ?? {};
    if (!target) return;
    const { ownerDocument: document } = target;
    const look = properties!.map((name) => [name, document.computed(target, name)] as const);
    const set = target.style.setProperty as (name: string, value: string) => void;
    for (const [name, value] of look) set(name, value);
  }

  #wait(): void {
    if (!this.#pending) this.#ready = Promise.withResolvers();
    this.#pending = true;
  }
  #settle(): void {
    this.#pending = false;
    this.#ready.resolve(this);
  }
  /** After a finished animation goes on, it can finish again. */
  #reopen(): void {
    const time = this.currentTime;
    if (!this.#isFinished || time === null || this.#ended(time)) return;
    this.#isFinished = false;
    this.#finished = Promise.withResolvers();
  }
  #complete(): void {
    if (this.#isFinished) return;
    this.#isFinished = true;
    this.#finished.resolve(this);
    this.#announce("finish");
  }
  #announce(type: "finish" | "cancel"): void {
    const currentTime = type === "finish" ? this.currentTime : null;
    const timelineTime = this.timeline.currentTime;
    setImmediate(() => {
      const event = new eventClasses.AnimationPlaybackEvent(type, {}) as unknown as Event;
      Object.assign(event, { currentTime, timelineTime });
      this.dispatchEvent(event);
    });
  }

  /** A frame begins. */
  tick(now: number): void {
    if (this.#pending) {
      if (!this.#paused && this.#hold !== null) {
        this.#start = now - (this.#rate ? this.#hold / this.#rate : 0);
        if (this.#rate) this.#hold = null;
      }
      this.#settle();
    }
    if (this.playState !== "finished") return;
    this.#complete();
    this.#animations?.update(this);
  }
  /** The look must follow a change of the state or the time. */
  changed(): void {
    if (!this.#effect?.target) return;
    this.name = `hylo-${++names}`;
    this.#animations?.update(this);
  }
  /** Whether the element looks different because of the animation. */
  get shows(): boolean {
    const { playState } = this;
    if (playState === "idle") return false;
    const { fill } = this.#effect!.timing;
    const kept = this.#rate < 0 ? /^(backwards|both)$/ : /^(forwards|both)$/;
    return playState !== "finished" || kept.test(fill);
  }
  /** The value for the CSS property `animation`. */
  get css(): string {
    const { timing, length, active } = this.#effect!;
    const { delay, endDelay, iterationStart } = timing;
    let { iterations, direction, fill } = timing;
    const time = this.currentTime ?? 0;
    const speed = Math.abs(this.#rate) || 1;
    let wait = delay - iterationStart * length - time;
    if (this.#rate < 0) {
      wait = endDelay - (delay + active + endDelay - time);
      const alternates = direction.startsWith("alternate");
      const flipped = alternates && iterations % 2 === 0 ? direction : reversed[direction]!;
      direction = flipped;
      fill = { forwards: "backwards", backwards: "forwards" }[fill] ?? fill;
    }
    iterations += iterationStart;
    const count = iterations === Infinity ? "infinite" : iterations;
    // Blitz must hold the last picture until the end is announced.
    const state = this.#paused || !this.#rate ? "paused" : "running";
    return `${this.name} ${length / speed}ms linear ${wait / speed}ms ${count} ${direction} ${fill === "auto" ? "none" : fill} ${state}`;
  }
}
export interface ScriptAnimation {
  onfinish: ((event: Event) => void) | null;
  oncancel: ((event: Event) => void) | null;
  onremove: ((event: Event) => void) | null;
}
for (const type of ["finish", "cancel", "remove"]) {
  const handlers = new WeakMap<ScriptAnimation, (event: Event) => void>();
  const call = function (this: ScriptAnimation, event: Event) {
    handlers.get(this)?.call(this, event);
  };
  Object.defineProperty(ScriptAnimation.prototype, "on" + type, {
    configurable: true,
    get(this: ScriptAnimation) {
      return handlers.get(this) ?? null;
    },
    set(this: ScriptAnimation, handler: unknown) {
      if (typeof handler !== "function") return void handlers.delete(this);
      handlers.set(this, handler as (event: Event) => void);
      this.addEventListener(type, call);
    },
  });
}
const reversed: Record<string, string> = {
  normal: "reverse",
  reverse: "normal",
  alternate: "alternate-reverse",
  "alternate-reverse": "alternate",
};

type Animated = {
  id: number;
  animations: Set<ScriptAnimation>;
  sheet: DomElement;
  /** The names of the `@keyframes` that Blitz has. */
  names: string[];
};
/** The script animations of a document. */
export class Animations {
  #elements = new Map<DomElement, Animated>();
  #changed = new Set<DomElement>();
  #running = new Set<ScriptAnimation>();
  #ids = 0;
  constructor(readonly document: DomDocument) {}

  all(target?: DomElement, inside = false): ScriptAnimation[] {
    const targets = [...this.#elements].filter(
      ([element]) => !target || element === target || (inside && target.contains(element)),
    );
    return targets.flatMap(([, { animations }]) => [...animations]).filter(({ shows }) => shows);
  }
  update(animation: ScriptAnimation): void {
    const element = animation.effect!.target!;
    if (!animation.shows) return this.remove(animation);
    let entry = this.#elements.get(element);
    if (!entry) {
      entry = { id: ++this.#ids, animations: new Set(), names: [], sheet: this.document.createElement("style") };
      this.#elements.set(element, entry);
    }
    entry.animations.add(animation);
    if (animation.playState === "finished" && !animation.pending) this.#running.delete(animation);
    else this.#running.add(animation);
    this.#changed.add(element);
  }
  remove(animation: ScriptAnimation): void {
    const element = animation.effect!.target!;
    this.#running.delete(animation);
    if (this.#elements.get(element)?.animations.delete(animation)) this.#changed.add(element);
  }
  /** Give Blitz what changed. */
  apply(): void {
    if (!this.#changed.size) return;
    // Reading a style below comes back here.
    const changed = [...this.#changed];
    this.#changed.clear();
    for (const element of changed) {
      const entry = this.#elements.get(element)!;
      const { id, animations, sheet } = entry;
      if (!animations.size) {
        this.#elements.delete(element);
        sheet.remove();
        this.document.mark(element, null);
        continue;
      }
      const list = [...animations];
      // Without this, an animation that ended would still color the values below.
      // The style engine drops it from the look only with the second change.
      if (entry.names.length && !list.some(({ name }) => entry.names.includes(name))) {
        this.document.mark(element, null);
        this.document.computed(element, "opacity");
        this.document.mark(element, "0");
      }
      // The style engine starts no animation that comes after one that already runs.
      // The one that started last is still the one that counts.
      const isNew = ({ name }: ScriptAnimation) => !entry.names.includes(name);
      const ordered = [...list.filter(isNew), ...list.filter((animation) => !isNew(animation))];
      entry.names = list.map(({ name }) => name);
      for (const { effect } of list) {
        if (effect!.base) continue;
        const missing = effect!.properties.filter((name) => !effect!.has(name, 0) || !effect!.has(name, 1));
        const { pseudoElement: part } = effect!;
        effect!.base = Object.fromEntries(
          missing.map((name) => [name, this.document.computed(element, (part ? part + " " : "") + name)]),
        );
      }
      const rules = list.map(({ effect, name }) => effect!.rule(name));
      for (const pseudo of new Set(list.map(({ effect }) => effect!.pseudoElement ?? ""))) {
        const own = pseudo ? "" : this.#own(element);
        const mine = ordered.filter(({ effect }) => (effect!.pseudoElement ?? "") === pseudo);
        const value = [...mine.map(({ css }) => css), ...(own ? [own] : [])].join(", ");
        rules.push(`[hylo-animated="${id}"]${pseudo} { animation: ${value} !important }`);
      }
      sheet.textContent = rules.join("\n");
      if (!sheet.isConnected) this.document.head.append(sheet);
      this.document.mark(element, String(id));
    }
  }
  flush(): void {
    const now = performance.now();
    for (const animation of [...this.#running]) animation.tick(now);
    this.apply();
  }
  /** The animations that the page's CSS gives the element. */
  #own(element: DomElement): string {
    const parts = [
      "name",
      "duration",
      "timing-function",
      "delay",
      "iteration-count",
      "direction",
      "fill-mode",
      "play-state",
    ].map((part) => this.document.computed(element, "animation-" + part).split(/,\s*(?![^(]*\))/));
    return parts[0]!
      .map((name, i) => ({ name, value: parts.map((part) => part[i % part.length]).join(" ") }))
      .filter(({ name }) => name && name !== "none" && !name.startsWith("hylo-"))
      .map(({ value }) => value)
      .join(", ");
  }
}
