// The API of a script that drives a game, for a shader recording or a test.

/** A name from `KeyboardEvent.code`, such as "ArrowLeft", "Space" or "KeyW". */
export type KeyCode = string;

export interface ScriptApi {
  /** The page's document. The game's globals are globals of the script too. */
  readonly document: Document;
  /**
   * Run one named part of the script, such as a level. The recording reports how
   * many pipelines each step added, and an error names the step.
   */
  step<T>(name: string, run: () => T | Promise<T>): Promise<T>;
  /** Wait for a condition, checked every frame. Fails after `timeout` ms (10,000 by default). */
  until(condition: () => unknown, timeout?: number): Promise<void>;
  /** Wait until the page has created no pipeline for `quiet` ms (500 by default). */
  settle(quiet?: number): Promise<void>;
  sleep(ms: number): Promise<void>;
  /** Press a key and let it go after `ms`, or in the same frame. */
  press(key: KeyCode, ms?: number): Promise<void>;
  /** Type text into the focused field at once. Use `press` for the events of the keys. */
  type(text: string): Promise<void>;
  /** Move the pointer to an element or a CSS selector and click it. */
  click(target: string | Element): Promise<void>;
  /** Move the pointer. `buttons` is a bit field, as in `PointerEvent.buttons`. */
  point(x: number, y: number, buttons?: number): void;
}

/** The default export of a script file. */
export type Script = (api: ScriptApi) => Promise<unknown>;

const named: Record<string, number> = {
  Enter: 40,
  Escape: 41,
  Backspace: 42,
  Tab: 43,
  Space: 44,
  ArrowRight: 79,
  ArrowLeft: 80,
  ArrowDown: 81,
  ArrowUp: 82,
  ControlLeft: 224,
  ShiftLeft: 225,
  AltLeft: 226,
  MetaLeft: 227,
};

/** The USB scancode of a key, which is what the native window reports. */
export function scancode(key: KeyCode): number {
  const letter = /^Key([A-Z])$/.exec(key)?.[1];
  if (letter) return letter.charCodeAt(0) - 65 + 4;
  const digit = /^Digit(\d)$/.exec(key)?.[1];
  if (digit) return digit === "0" ? 39 : 29 + Number(digit);
  const code = Object.hasOwn(named, key) ? named[key] : undefined;
  if (code === undefined) throw new Error("A script cannot press the key " + key);
  return code;
}

export interface StepReport {
  readonly name: string;
  /** Pipelines that no earlier step of this session used. */
  readonly pipelines: number;
  readonly ms: number;
}

export interface ScriptHost {
  readonly document: Document;
  key(scancode: number, down: boolean): void;
  point(x: number, y: number, buttons: number): void;
  type(text: string): void;
  /** How many different pipelines the page has created. */
  pipelines(): number;
}

/** Join the API to a running page. `steps` fills up as the script runs. */
export function createScriptApi(host: ScriptHost): { api: ScriptApi; steps: StepReport[] } {
  const steps: StepReport[] = [];
  const names: string[] = [];
  const sleep = (ms: number) => new Promise<void>((wake) => setTimeout(wake, ms));
  const frame = 16;
  const api: ScriptApi = {
    document: host.document,
    sleep,
    async step(name, run) {
      const before = host.pipelines();
      const started = performance.now();
      names.push(name);
      try {
        const result = await run();
        // Count what the step's last frame still creates.
        await sleep(frame * 2);
        return result;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // The inner step has already added the names around it.
        if (reason.startsWith("Step ")) throw error;
        throw new Error(`Step "${names.join(" > ")}" failed: ${reason}`, { cause: error });
      } finally {
        steps.push({
          name: names.join(" > "),
          pipelines: host.pipelines() - before,
          ms: Math.round(performance.now() - started),
        });
        names.pop();
      }
    },
    async until(condition, timeout = 10_000) {
      const end = performance.now() + timeout;
      while (!condition()) {
        if (performance.now() > end) throw new Error(`Nothing happened within ${timeout} ms`);
        await sleep(frame);
      }
    },
    async settle(quiet = 500) {
      let count = host.pipelines();
      for (let since = performance.now(); performance.now() - since < quiet; ) {
        await sleep(frame);
        if (host.pipelines() === count) continue;
        count = host.pipelines();
        since = performance.now();
      }
    },
    async press(key, ms = 0) {
      const code = scancode(key);
      host.key(code, true);
      if (ms) await sleep(ms);
      host.key(code, false);
    },
    async type(text) {
      host.type(text);
    },
    async click(target) {
      const element = typeof target === "string" ? host.document.querySelector(target) : target;
      if (!element) throw new Error("There is no element " + String(target));
      const box = element.getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      // The page samples the pointer once a frame, so hold each state for a few.
      for (const buttons of [0, 1, 0]) {
        host.point(x, y, buttons);
        await sleep(frame * 6);
      }
    },
    point: (x, y, buttons = 0) => host.point(x, y, buttons),
  };
  return { api, steps };
}
