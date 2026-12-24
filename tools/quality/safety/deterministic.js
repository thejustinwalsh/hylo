// Loaded first in each copy of an app on the side-by-side page.
//
// Two copies of one app can only be compared if both see the same world. This
// file gives each copy its own random numbers, clock, frames, timers and
// storage, all driven by the page around it. Nothing happens in a copy until
// the page steps it, so the same actions always give the same state.
(function () {
  "use strict";
  const real = {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    error: console.error.bind(console),
  };

  // --- random numbers: one seeded stream, and a count of the draws ----------
  let seed = 0x2f6e2b1;
  let draws = 0;
  Math.random = function () {
    draws++;
    // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // --- clock, frames and timers ---------------------------------------------
  // Until the app is ready its timers run in real time, so start-up code that
  // waits on one still finishes. After that every timer waits for a step.
  let now = 0;
  let virtual = false;
  let nextId = 1;
  const frames = new Map();
  const timers = new Map();
  const BASE_DATE = 1700000000000;
  performance.now = () => now;
  Date.now = () => BASE_DATE + Math.floor(now);
  window.requestAnimationFrame = (callback) => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  const schedule = (callback, delay, repeat, args) => {
    const id = nextId++;
    const wait = Math.max(0, Number(delay) || 0);
    const timer = { callback, due: now + wait, every: repeat ? Math.max(1, wait) : 0, args };
    timers.set(id, timer);
    if (!virtual) {
      const fire = () => {
        if (virtual || !timers.has(id)) return;
        if (timer.every === 0) timers.delete(id);
        else timer.handle = real.setTimeout(fire, timer.every);
        callback(...args);
      };
      timer.handle = real.setTimeout(fire, wait);
    }
    return id;
  };
  window.setTimeout = (callback, delay, ...args) => schedule(callback, delay, false, args);
  window.setInterval = (callback, delay, ...args) => schedule(callback, delay, true, args);
  window.clearTimeout = window.clearInterval = (id) => {
    const timer = timers.get(id);
    if (timer && timer.handle !== undefined) real.clearTimeout(timer.handle);
    timers.delete(id);
  };

  // --- audio clock: sound is scheduled against it, so it follows the steps too
  if (typeof BaseAudioContext === "function") {
    Object.defineProperty(BaseAudioContext.prototype, "currentTime", {
      configurable: true,
      get: () => now / 1000,
    });
  }

  // --- storage: each copy has its own, so the copies cannot talk -------------
  const stored = new Map();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => (stored.has(String(key)) ? stored.get(String(key)) : null),
      setItem: (key, value) => void stored.set(String(key), String(value)),
      removeItem: (key) => void stored.delete(String(key)),
      clear: () => stored.clear(),
    },
  });

  // --- errors: everything that goes wrong in the copy is kept ---------------
  const errors = [];
  const note = (kind, value) => {
    const text = value instanceof Error ? `${value.name}: ${value.message}` : String(value);
    errors.push(`${kind}: ${text}`.slice(0, 300));
  };
  window.addEventListener("error", (event) => note("uncaught", event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => note("rejection", event.reason));
  console.error = (...args) => {
    note("console.error", args.map(String).join(" "));
    real.error(...args);
  };

  /** The `key` a keyboard gives for a `code`: "KeyP" types "p", "Space" types " ". */
  function keyOf(code) {
    if (code === "Space") return " ";
    if (code.startsWith("Key")) return code.slice(3).toLowerCase();
    if (code === "Equal") return "=";
    if (code === "Minus") return "-";
    return code;
  }

  function runFrame() {
    now += 1000 / 60;
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.due <= now)
      .sort((a, b) => a[1].due - b[1].due || a[0] - b[0]);
    for (const [id, timer] of due) {
      if (!timers.has(id)) continue;
      if (timer.every === 0) timers.delete(id);
      else timer.due += timer.every;
      try {
        timer.callback(...timer.args);
      } catch (error) {
        note("uncaught", error);
      }
    }
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) {
      try {
        callback(now);
      } catch (error) {
        note("uncaught", error);
      }
    }
  }

  window.__hylo = {
    /** From here on, time moves only when the page steps this copy. */
    takeControl() {
      for (const timer of timers.values()) {
        if (timer.handle !== undefined) real.clearTimeout(timer.handle);
        timer.handle = undefined;
        timer.due = now + (timer.every || 0);
      }
      virtual = true;
      seed = 0x2f6e2b1;
      draws = 0;
    },
    step(count) {
      for (let index = 0; index < count; index++) runFrame();
    },
    key(code) {
      for (const type of ["keydown", "keyup"]) {
        window.dispatchEvent(
          new KeyboardEvent(type, { code, key: keyOf(code), bubbles: true, cancelable: true }),
        );
      }
    },
    /** Click at a point given as fractions of the copy's width and height. */
    click(x, y) {
      const clientX = Math.round(x * window.innerWidth);
      const clientY = Math.round(y * window.innerHeight);
      const target = document.elementFromPoint(clientX, clientY) ?? document.body;
      const init = { clientX, clientY, bubbles: true, cancelable: true, pointerId: 1, button: 0 };
      target.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse" }));
      target.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerType: "mouse" }));
      target.dispatchEvent(new MouseEvent("click", init));
    },
    draws: () => draws,
    errors: () => errors.slice(),
  };
})();
