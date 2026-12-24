// Identifies a 2D canvas by what was drawn on it. The build runs this in a
// browser beside a real context. The native host runs it alone, so a game's
// painting code needs no changes and the host needs no 2D renderer.
//
// Keep this function self-contained. The build injects its source into the page.
export function createCanvasTracer() {
  const reads = new Set(["getImageData", "measureText", "isPointInPath", "isPointInStroke"]);
  const states = new WeakMap();

  function mix(state, text) {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      state.a = Math.imul(state.a ^ code, 0x01000193);
      state.b = Math.imul(state.b ^ code, 0x5bd1e995) ^ (state.b >>> 15);
    }
    state.a = Math.imul(state.a ^ 0x1f, 0x01000193);
  }
  // JavaScript engines can differ in the last bits of a trigonometric result.
  const number = (value) => String(Math.round(value * 1024) / 1024);
  function describe(value) {
    if (typeof value === "number") return number(value);
    if (value === null || typeof value !== "object") return String(value);
    if (states.has(value)) return key(value);
    if (Array.isArray(value) || ArrayBuffer.isView(value)) return "[" + [...value].map(describe) + "]";
    return "?" + (value.constructor?.name ?? "object");
  }
  function key(canvas) {
    const state = states.get(canvas);
    if (!state) return undefined;
    const hex = (word) => (word >>> 0).toString(16).padStart(8, "0");
    return `${canvas.width}x${canvas.height}-${hex(state.a)}${hex(state.b)}`;
  }
  const start = () => ({ a: 0x811c9dc5, b: 0x9747b28c, counts: {} });

  /** Trace calls on `context`, or only record them when there is no context. */
  function trace(canvas, context) {
    const state = start();
    states.set(canvas, state);
    const values = {};
    const count = (name) => (state.counts[name] = (state.counts[name] ?? 0) + 1);
    const gradient = (name, args, real) => {
      const own = { ...start(), width: 0, height: 0 };
      mix(own, name + args.map(describe));
      const result = {
        width: 0,
        height: 0,
        real,
        addColorStop(offset, color) {
          mix(own, number(offset) + color);
          real?.addColorStop(offset, color);
        },
      };
      states.set(result, own);
      return result;
    };
    return new Proxy(values, {
      get(_, name) {
        if (name === "canvas") return canvas;
        if (typeof name !== "string") return undefined;
        if (name in values) return values[name];
        if (context && typeof context[name] !== "function") return context[name];
        return (...args) => {
          count(name);
          if (/^create\w+Gradient$/.test(name))
            return gradient(name, args, context?.[name](...args));
          if (!context && reads.has(name))
            throw new Error(`Canvas 2D ${name}() needs a 2D renderer and cannot be baked`);
          mix(state, name + args.map(describe));
          return context?.[name](...args);
        };
      },
      set(_, name, value) {
        count("set " + name);
        mix(state, name + "=" + describe(value));
        values[name] = value;
        if (context) context[name] = value?.real ?? value;
        return true;
      },
    });
  }
  return { trace, key, counts: (canvas) => states.get(canvas)?.counts };
}
