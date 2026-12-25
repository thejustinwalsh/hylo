// Exercise the platform contract with in-memory host modules.
import { describe, expect, test } from "vitest";
import {
  discover,
  type GamepadLike,
  gamepadPointer,
  type InputModule,
  install,
  makeEvent,
  makeEventTarget,
  makeRaf,
  mergePointerFeeds,
  override,
  type Platform,
  type PointerEventInit,
  type PointerFeed,
  pointerFromState,
  type PointerStateSnapshot,
  prefer,
  required,
  type RectLike,
  type UbEvent,
  type WheelEventInit,
} from "ubrowser/core";

describe("makeEventTarget", () => {
  test("runs a `once` listener once, and stops at the signal", () => {
    const target = makeEventTarget();
    const seen: string[] = [];
    const stop = new AbortController();
    target.addEventListener("a", () => seen.push("once"), { once: true });
    target.addEventListener("a", () => seen.push("signal"), { signal: stop.signal });
    target.dispatchEvent(makeEvent("a", {}));
    stop.abort();
    target.dispatchEvent(makeEvent("a", {}));
    expect(seen).toEqual(["once", "signal"]);
  });
});

describe("makeRaf", () => {
  test("reports an error and runs the other callbacks", () => {
    const errors: unknown[] = [];
    const raf = makeRaf((error) => errors.push(error));
    let ran = 0;
    raf.requestAnimationFrame(() => {
      throw "first";
    });
    raf.requestAnimationFrame(() => ran++);
    raf.drain(0);
    expect(errors).toEqual(["first"]);
    expect(ran).toBe(1);
  });

  test("queues callbacks and drain runs them with the timestamp", () => {
    const raf = makeRaf();
    const seen: number[] = [];
    raf.requestAnimationFrame((t) => seen.push(t));
    raf.requestAnimationFrame((t) => seen.push(t * 2));
    raf.drain(10);
    expect(seen).toEqual([10, 20]);
  });

  test("cancelAnimationFrame drops a pending callback so it never fires", () => {
    const raf = makeRaf();
    let fired = false;
    const id = raf.requestAnimationFrame(() => {
      fired = true;
    });
    raf.cancelAnimationFrame(id);
    raf.drain(0);
    expect(fired).toBe(false);
  });

  test("a callback can cancel a later callback due in the same frame", () => {
    const raf = makeRaf();
    const frames: number[] = [];
    raf.requestAnimationFrame(() => {
      raf.cancelAnimationFrame(later);
      raf.requestAnimationFrame((time) => frames.push(time));
    });
    const later = raf.requestAnimationFrame((time) => frames.push(time));
    raf.drain(1);
    raf.drain(2);
    expect(frames).toEqual([2]);
  });

  test("pending animation frames have distinct nonnegative integer ids", () => {
    const raf = makeRaf();
    const ids = Array.from({ length: 3 }, () => raf.requestAnimationFrame(() => {}));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(Number.isSafeInteger(id)).toBe(true);
      expect(id).toBeGreaterThanOrEqual(0);
    }
  });

  test("a callback that re-queues itself during drain runs next frame, not this one", () => {
    const raf = makeRaf();
    let count = 0;
    const tick = (): void => {
      count++;
      if (count < 2) {
        raf.requestAnimationFrame(tick);
      }
    };
    raf.requestAnimationFrame(tick);
    raf.drain(0);
    expect(count).toBe(1);
    raf.drain(0);
    expect(count).toBe(2);
  });
});

describe("override", () => {
  test("wraps a method; next is the base implementation", () => {
    const mod = { add: (a: number, b: number) => a + b, name: "base" };
    const wrapped = override(mod, { add: (next) => (a, b) => next(a, b) + 1 });
    expect(wrapped.add(2, 3)).toBe(6);
    expect(wrapped.name).toBe("base");
  });

  test("middleware preserves the base method receiver and live getters", () => {
    let size = 1;
    const mod = {
      get size() {
        return size;
      },
      area() {
        return this.size ** 2;
      },
    };
    const wrapped = override(mod, { area: (next) => () => next() * 2 });
    size = 3;
    expect(wrapped.size).toBe(3);
    expect(wrapped.area()).toBe(18);
    expect(mod.area()).toBe(9);
  });

  test("can replace without calling next", () => {
    const mod = { f: () => "base" };
    const wrapped = override(mod, { f: () => () => "replaced" });
    expect(wrapped.f()).toBe("replaced");
  });

  test("leaves the original module unmutated", () => {
    const mod = { f: () => 1 };
    override(mod, { f: () => () => 2 });
    expect(mod.f()).toBe(1);
  });
});

describe("prefer / required", () => {
  test("prefer uses the discovered value when present", () => {
    expect(prefer(7, () => 42)).toBe(7);
  });

  test("prefer builds the fallback when absent", () => {
    expect(prefer(undefined, () => 42)).toBe(42);
  });

  test("prefer does not build the fallback when the value is present", () => {
    let built = false;
    prefer(1, () => {
      built = true;
      return 0;
    });
    expect(built).toBe(false);
  });

  test("required returns a present value", () => {
    expect(required("ok", "thing")).toBe("ok");
  });

  test("required throws with the member name when absent", () => {
    expect(() => required(undefined, "fetch")).toThrow("fetch");
  });
});

const fakeFetch = async () => ({});

describe("discover", () => {
  test("returns only the contract globals the runtime has", () => {
    const g = {
      fetch: fakeFetch,
      TextDecoder: class {
        decode() {
          return "";
        }
      },
    };
    const d = discover(g);
    expect(d.fetch).toBe(fakeFetch);
    expect(d.TextDecoder).toBeDefined();
    expect(d.XMLHttpRequest).toBeUndefined();
    expect(d.WebAssembly).toBeUndefined();
  });

  test("empty globals yield an empty result", () => {
    expect(discover({})).toEqual({});
  });
});

const noop = (): void => {};

// A minimal fake Platform without a graphics context, so install() can be exercised against a plain
// globals bag. present() is a spy; the canvas getContext returns null.
function fakePlatform(present: () => void): Platform {
  const rect: RectLike = { left: 0, top: 0, right: 4, bottom: 4, width: 4, height: 4, x: 0, y: 0 };
  return {
    raf: makeRaf(),
    window: { innerWidth: 4, innerHeight: 4, devicePixelRatio: 2, ...makeEventTarget() },
    document: {
      createElement: () => ({}),
      createElementNS: () => ({}),
      ...makeEventTarget(),
      body: {},
    },
    navigator: { userAgent: "ubrowser-test", platform: "test" },
    canvas: {
      width: 4,
      height: 4,
      clientWidth: 4,
      clientHeight: 4,
      style: {},
      getContext: () => null,
      getBoundingClientRect: () => rect,
      ...makeEventTarget(),
      setPointerCapture: noop,
      releasePointerCapture: noop,
      hasPointerCapture: () => false,
      present,
    },
    images: {
      Image: class {
        src = "";
        crossOrigin: string | null = null;
        onload: (() => void) | null = null;
        onerror: ((e?: unknown) => void) | null = null;
        addEventListener(): void {}
        removeEventListener(): void {}
        complete = false;
        width = 0;
        height = 0;
      },
      createImageBitmap: async () => ({ width: 0, height: 0, data: new Uint8Array() }),
    },
    net: {
      fetch: fakeFetch,
      TextDecoder: class {
        decode(): string {
          return "";
        }
      },
      XMLHttpRequest: class {
        readyState = 0;
      },
      ProgressEvent: class {
        loaded = 0;
      },
    },
  };
}

describe("install", () => {
  test("wires the required globals onto the provided globals bag", () => {
    const g: Record<string, unknown> = {};
    const session = install(
      fakePlatform(() => {}),
      {},
      g,
    );
    expect(typeof g.requestAnimationFrame).toBe("function");
    expect(typeof g.cancelAnimationFrame).toBe("function");
    expect(g.devicePixelRatio).toBe(2);
    expect((g.window as { innerWidth: number }).innerWidth).toBe(4);
    expect(typeof (g.window as { requestAnimationFrame: unknown }).requestAnimationFrame).toBe(
      "function",
    );
    expect((g.navigator as { userAgent: string }).userAgent).toBe("ubrowser-test");
    expect(typeof g.Image).toBe("function");
    expect(typeof g.createImageBitmap).toBe("function");
    expect(typeof g.fetch).toBe("function");
    expect(typeof g.XMLHttpRequest).toBe("function");
    expect(session.canvas.width).toBe(4);
  });

  test("update drains rAF first, then presents, with the clock timestamp", () => {
    const order: string[] = [];
    const g: Record<string, unknown> = { performance: { now: () => 123 } };
    const session = install(
      fakePlatform(() => order.push("present")),
      {},
      g,
    );
    let seenT = -1;
    (g.requestAnimationFrame as (cb: (t: number) => void) => number)((t) => {
      order.push("raf");
      seenT = t;
    });
    session.update();
    expect(seenT).toBe(123);
    expect(order).toEqual(["raf", "present"]);
  });

  test("update tolerates a runtime with no performance (timestamp 0)", () => {
    const g: Record<string, unknown> = {};
    const session = install(
      fakePlatform(() => {}),
      {},
      g,
    );
    let seenT = -1;
    (g.requestAnimationFrame as (cb: (t: number) => void) => number)((t) => {
      seenT = t;
    });
    session.update();
    expect(seenT).toBe(0);
  });

  test("a host-provided GPU entry point and canvas context retain their identities", () => {
    const platform = fakePlatform(() => {});
    const gpu = { requestAdapter: () => Promise.resolve(null) };
    const context = { getCurrentTexture: () => ({}) };
    platform.navigator.gpu = gpu;
    platform.canvas.getContext = (type) => (type === "webgpu" ? context : null);
    const globals: Record<string, unknown> = {};
    const session = install(platform, {}, globals);
    expect((globals.navigator as { gpu: unknown }).gpu).toBe(gpu);
    expect(session.canvas.getContext("webgpu")).toBe(context);
    expect(session.canvas.getContext("webgl2")).toBeNull();
  });

  test("a host can expose navigator through a configurable read-only getter", () => {
    const globals: Record<string, unknown> = {};
    Object.defineProperty(globals, "navigator", {
      configurable: true,
      get: () => ({ language: "fr" }),
    });
    const platform = fakePlatform(() => {});
    install(platform, {}, globals);
    expect(globals.navigator).toEqual({ ...platform.navigator, language: "fr" });
  });

  test("global window sizes are plain values that follow the host before each frame", () => {
    const globals: Record<string, unknown> = {};
    const platform = fakePlatform(() => {});
    const session = install(platform, {}, globals);
    for (const name of ["innerWidth", "innerHeight", "devicePixelRatio"])
      expect(Object.getOwnPropertyDescriptor(globals, name)).toHaveProperty("value");
    platform.window.devicePixelRatio = 3;
    platform.window.innerWidth = 8;
    const seen: unknown[] = [];
    platform.raf.requestAnimationFrame(() =>
      seen.push(globals.devicePixelRatio, globals.innerWidth),
    );
    session.update(0);
    expect(seen).toEqual([3, 8]);
  });

  test("window holds the installed APIs and never the global object", () => {
    const platform = fakePlatform(() => {});
    const g: Record<string, unknown> = { privateRuntimeApi: 1 };
    install(platform, {}, g);
    const window = g.window as Record<string, unknown>;
    expect(window).not.toBe(g);
    expect([window.window, window.self, g.self]).toEqual([window, window, window]);
    for (const name of ["fetch", "Image", "location", "document", "navigator", "reportError"])
      expect(window[name]).toBe(g[name]);
    expect("privateRuntimeApi" in window).toBe(false);
  });

  test("a base URL fills location and resolves relative fetches", async () => {
    const platform = fakePlatform(() => {});
    const requested: unknown[] = [];
    platform.net.fetch = async (input) => requested.push(input);
    const g: Record<string, unknown> = {};
    install(platform, { baseUrl: "file:///game/index.html?level=2" }, g);
    const { fetch, location } = g as unknown as {
      fetch: (input: unknown) => Promise<unknown>;
      location: { pathname: string; search: string };
    };
    expect([location.pathname, location.search]).toEqual(["/game/index.html", "?level=2"]);
    const absolute = new URL("https://example.com/a.json");
    await fetch("./assets/x.json");
    await fetch(absolute);
    expect(requested).toEqual(["file:///game/assets/x.json", absolute]);
  });

  test("reportError dispatches an error event on window", () => {
    const platform = fakePlatform(() => {});
    const g: Record<string, unknown> = {};
    install(platform, {}, g);
    const seen: unknown[] = [];
    platform.window.addEventListener("error", (event) => seen.push(event));
    const error = new Error("late");
    (g.reportError as (error: unknown) => void)(error);
    expect(seen).toMatchObject([
      { type: "error", error, message: "late", target: platform.window },
    ]);
  });

  test("a native audio provider exposes identical WebAudio constructors on global and window", () => {
    const AudioContext = class {};
    const AudioBuffer = class {};
    const OfflineAudioContext = class {};
    const constructors = { AudioBuffer, OfflineAudioContext };
    const g: Record<string, unknown> = {};
    install(
      fakePlatform(() => {}),
      { audio: { AudioContext, constructors } },
      g,
    );
    const window = g.window as Record<string, unknown>;
    for (const target of [g, window]) {
      expect(target.AudioContext).toBe(AudioContext);
      expect(target.webkitAudioContext).toBe(AudioContext);
      expect(target.AudioBuffer).toBe(AudioBuffer);
      expect(target.OfflineAudioContext).toBe(OfflineAudioContext);
    }
  });

  test("optional modules wire only when provided", () => {
    const g: Record<string, unknown> = {};
    install(
      fakePlatform(() => {}),
      {
        xml: {
          DOMParser: class {
            parseFromString() {
              return {};
            }
          },
        },
        wasm: { WebAssembly: { tag: 1 } },
      },
      g,
    );
    expect(typeof g.DOMParser).toBe("function");
    expect(g.WebAssembly).toEqual({ tag: 1 });
    expect(g.AudioContext).toBeUndefined();
  });
});

describe("makeEventTarget + makeEvent", () => {
  test("dispatches to listeners and removeEventListener detaches", () => {
    const t = makeEventTarget();
    const seen: string[] = [];
    const fn = (e: UbEvent): void => {
      seen.push(e.type);
    };
    t.addEventListener("x", fn);
    t.dispatchEvent(makeEvent("x", {}));
    t.removeEventListener("x", fn);
    t.dispatchEvent(makeEvent("x", {}));
    expect(seen).toEqual(["x"]);
  });

  test("listener names may coincide with object properties, with one registration per listener", () => {
    const target = makeEventTarget();
    const seen: string[] = [];
    const listener = (event: UbEvent): void => {
      seen.push(event.type);
    };
    for (const type of ["constructor", "__proto__", "toString"]) {
      target.addEventListener(type, listener);
      target.addEventListener(type, listener);
      target.dispatchEvent(makeEvent(type, {}));
      target.removeEventListener(type, listener);
      target.dispatchEvent(makeEvent(type, {}));
    }
    expect(seen).toEqual(["constructor", "__proto__", "toString"]);
  });

  test("a dispatch respects removal and defers newly registered listeners", () => {
    const target = makeEventTarget();
    const seen: string[] = [];
    const remove = () => seen.push("removed");
    const next = () => seen.push("new");
    target.addEventListener("tick", () => {
      seen.push("first");
      target.removeEventListener("tick", remove);
      target.addEventListener("tick", next);
    });
    target.addEventListener("tick", remove);
    target.dispatchEvent(makeEvent("tick", {}));
    target.dispatchEvent(makeEvent("tick", {}));
    expect(seen).toEqual(["first", "first", "new"]);
  });

  test("makeEvent carries type, the init fields, and a no-op preventDefault", () => {
    const e = makeEvent("pointermove", { clientX: 3, clientY: 4 });
    expect(e.type).toBe("pointermove");
    expect(e.clientX).toBe(3);
    expect(() => e.preventDefault()).not.toThrow();
  });
});

const pointerInit = (clientX: number, buttons: number): PointerEventInit => ({
  clientX,
  clientY: 0,
  button: -1,
  buttons,
  pointerId: 1,
  pointerType: "mouse",
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
});

describe("install: input dispatch (ubrowser owns the dispatch)", () => {
  test("a pointer feed dispatches pointermove to the canvas", () => {
    const input: InputModule = { pointer: { drain: (emit) => emit.move(pointerInit(10, 0)) } };
    const platform = fakePlatform(() => {});
    const session = install(platform, { input }, {});
    const got: (PointerEventInit & UbEvent)[] = [];
    platform.canvas.addEventListener("pointermove", (e) =>
      got.push(e as PointerEventInit & UbEvent),
    );
    session.update(0);
    expect(got.length).toBe(1);
    expect(got[0]).toMatchObject({ type: "pointermove", clientX: 10, pageX: 10 });
  });

  test("a pointer event bubbles from the canvas to document and window", () => {
    // three's OrbitControls registers pointermove/pointerup on canvas.ownerDocument, not the canvas, so
    // a drag dispatched only to the canvas would go dead after pointerdown. The event must bubble.
    const input: InputModule = { pointer: { drain: (emit) => emit.move(pointerInit(42, 1)) } };
    const platform = fakePlatform(() => {});
    const session = install(platform, { input }, {});
    const seen: string[] = [];
    platform.canvas.addEventListener("pointermove", () => seen.push("canvas"));
    platform.document.addEventListener("pointermove", () => seen.push("document"));
    platform.window.addEventListener("pointermove", () => seen.push("window"));
    session.update(0);
    expect(seen).toEqual(["canvas", "document", "window"]);
  });

  test("a pointer feed also dispatches the legacy MouseEvents (mousemove/down/up + click)", () => {
    const input: InputModule = {
      pointer: {
        drain: (emit) => {
          emit.move(pointerInit(11, 0));
          emit.down(pointerInit(11, 1));
          emit.up(pointerInit(11, 0));
        },
      },
    };
    const platform = fakePlatform(() => {});
    const session = install(platform, { input }, {});
    const got: string[] = [];
    let moveX = -1;
    for (const t of ["mousemove", "mousedown", "mouseup", "click"]) {
      platform.document.addEventListener(t, (e) => {
        got.push(t);
        if (t === "mousemove") {
          moveX = (e as PointerEventInit & UbEvent).clientX ?? -1;
        }
      });
    }
    session.update(0);
    expect(got).toEqual(["mousemove", "mousedown", "mouseup", "click"]);
    expect(moveX).toBe(11);
  });

  test("a keyboard feed dispatches keydown to window", () => {
    const input: InputModule = {
      keyboard: {
        drain: (emit) =>
          emit.down({
            key: "a",
            code: "KeyA",
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            metaKey: false,
            repeat: false,
          }),
      },
    };
    const platform = fakePlatform(() => {});
    const session = install(platform, { input }, {});
    const got: UbEvent[] = [];
    platform.window.addEventListener("keydown", (e) => got.push(e));
    session.update(0);
    expect(got.length).toBe(1);
    expect((got[0] as unknown as { key: string }).key).toBe("a");
  });

  test("a resize feed triggers a window resize; the canvas tracks the LIVE drawable, not the event payload", () => {
    // The resize event is a TRIGGER. window.innerWidth/innerHeight/devicePixelRatio are live (they query the
    // backend), so the feed does NOT overwrite them with the event's payload -- it fires "resize" and the
    // canvas backing store is sized to the current drawable (innerWidth * devicePixelRatio). fakePlatform
    // reports 4x4 @ dpr 2, so innerWidth stays the live 4 and the canvas backing store becomes 4*2 = 8.
    const input: InputModule = { resize: { drain: (emit) => emit.resize(800, 600) } };
    const platform = fakePlatform(() => {});
    const session = install(platform, { input }, {});
    let resized = false;
    platform.window.addEventListener("resize", () => {
      resized = true;
    });
    session.update(0);
    expect(resized).toBe(true);
    expect(platform.window.innerWidth).toBe(4); // live, unchanged by the event payload
    expect(platform.canvas.width).toBe(8); // innerWidth (4) * devicePixelRatio (2)
  });

  test("a gamepad feed wires navigator.getGamepads and dispatches gamepadconnected", () => {
    const pad: GamepadLike = {
      id: "pad",
      index: 0,
      connected: true,
      buttons: [],
      axes: [],
      mapping: "standard",
      timestamp: 0,
    };
    const input: InputModule = {
      gamepad: { snapshot: () => [pad], drain: (emit) => emit.connected(pad) },
    };
    const platform = fakePlatform(() => {});
    const g: Record<string, unknown> = {};
    const session = install(platform, { input }, g);
    let connected: GamepadLike | null = null;
    platform.window.addEventListener("gamepadconnected", (e) => {
      connected = (e as unknown as { gamepad: GamepadLike }).gamepad;
    });
    session.update(0);
    expect((g.navigator as { getGamepads(): unknown[] }).getGamepads()).toEqual([pad]);
    expect(connected as GamepadLike | null).toEqual(pad);
  });

  test("setPointerCapture routes to the pointer feed's capture (the OS seam)", () => {
    const calls: [number, boolean][] = [];
    const input: InputModule = {
      pointer: { drain: () => {}, capture: (id, on) => calls.push([id, on]) },
    };
    const platform = fakePlatform(() => {});
    install(platform, { input }, {});
    platform.canvas.setPointerCapture(7);
    platform.canvas.releasePointerCapture(7);
    expect(calls).toEqual([
      [7, true],
      [7, false],
    ]);
  });
});

describe("pointerFromState (the synthesis helper)", () => {
  test("synthesizes move on position change and down/up on button bits", () => {
    let state: PointerStateSnapshot | null = { clientX: 0, clientY: 0, buttons: 0 };
    const feed = pointerFromState(() => state);
    const events: string[] = [];
    const sink = {
      move: () => events.push("move"),
      down: () => events.push("down"),
      up: () => events.push("up"),
      cancel: () => events.push("cancel"),
      wheel: () => events.push("wheel"),
    };
    feed.drain(sink); // prev null: nothing, sets baseline
    state = { clientX: 5, clientY: 0, buttons: 1 };
    feed.drain(sink); // move (x changed) + down (button 0 pressed)
    state = { clientX: 5, clientY: 0, buttons: 0 };
    feed.drain(sink); // up (button 0 released)
    expect(events).toEqual(["move", "down", "up"]);
  });
});

describe("mergePointerFeeds", () => {
  test("drain runs each feed in order into the same sink", () => {
    const calls: string[] = [];
    const a: PointerFeed = { drain: () => calls.push("a") };
    const b: PointerFeed = { drain: () => calls.push("b") };
    const sink = { move() {}, down() {}, up() {}, cancel() {}, wheel() {} };
    mergePointerFeeds([a, b]).drain(sink);
    expect(calls).toEqual(["a", "b"]);
  });

  test("capture is the first feed that routes it (the physical mouse)", () => {
    const calls: string[] = [];
    const noCapture: PointerFeed = { drain: () => {} };
    const captures: PointerFeed = {
      drain: () => {},
      capture: (id, on) => calls.push(`${id}:${on}`),
    };
    const merged = mergePointerFeeds([noCapture, captures]);
    merged.capture?.(5, true);
    expect(calls).toEqual(["5:true"]);
  });
});

function fakePad(axes: number[], buttons: number[] = []): GamepadLike {
  return {
    id: "p",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes,
    buttons: Array.from({ length: 17 }, (_, i) => ({
      pressed: (buttons[i] ?? 0) > 0,
      touched: false,
      value: buttons[i] ?? 0,
    })),
  };
}

describe("gamepadPointer (sticks -> a synthetic mouse pointer for OrbitControls)", () => {
  // A standard-layout pad with the given axes and buttons (button value 0..1).

  type Rec = { t: string; e: PointerEventInit | WheelEventInit };
  function recorder(): { sink: Parameters<PointerFeed["drain"]>[0]; ev: Rec[] } {
    const ev: Rec[] = [];
    return {
      ev,
      sink: {
        move: (e) => ev.push({ t: "move", e }),
        down: (e) => ev.push({ t: "down", e }),
        up: (e) => ev.push({ t: "up", e }),
        cancel: (e) => ev.push({ t: "cancel", e }),
        wheel: (e) => ev.push({ t: "wheel", e }),
      },
    };
  }

  test("the right stick starts a left-button drag from the canvas center, then moves by deflection", () => {
    let pads: (GamepadLike | null)[] = [fakePad([0, 0, 1, 0])]; // right stick full right
    const feed = gamepadPointer(() => pads, { width: 800, height: 600, rotateSpeed: 10 });
    const { sink, ev } = recorder();
    feed.drain(sink);
    expect(ev[0]).toMatchObject({ t: "down", e: { button: 0, clientX: 400, clientY: 300 } });
    expect(ev[1]).toMatchObject({ t: "move", e: { clientX: 410, clientY: 300 } }); // 400 + 1*10
    ev.length = 0;
    feed.drain(sink); // still held: just a move, no new down
    expect(ev.map((r) => r.t)).toEqual(["move"]);
    expect(ev[0]?.e.clientX).toBe(420);
    ev.length = 0;
    pads = [fakePad([0, 0, 0, 0])]; // recenter: release
    feed.drain(sink);
    expect(ev.map((r) => r.t)).toEqual(["up"]);
  });

  test("switching sticks releases the previous button before pressing the new one", () => {
    let current = fakePad([1, 0, 0, 0]);
    const feed = gamepadPointer(() => [current], { width: 2, height: 2 });
    const { sink, ev } = recorder();
    feed.drain(sink);
    current = fakePad([0, 0, 1, 0]);
    feed.drain(sink);
    expect(ev).toMatchObject([
      { t: "down", e: { button: 2, buttons: 2 } },
      { t: "move", e: { button: -1, buttons: 2 } },
      { t: "up", e: { button: 2, buttons: 0 } },
      { t: "down", e: { button: 0, buttons: 1 } },
      { t: "move", e: { button: -1, buttons: 1 } },
    ]);
  });

  test("the left stick is a right-button drag (pan)", () => {
    const pads = [fakePad([1, 0, 0, 0])]; // left stick full right
    const feed = gamepadPointer(() => pads, { width: 800, height: 600 });
    const { sink, ev } = recorder();
    feed.drain(sink);
    expect(ev[0]).toMatchObject({ t: "down", e: { button: 2 } }); // right button -> pan
  });

  test("the right stick wins when both are deflected (one drag at a time)", () => {
    const pads = [fakePad([1, 0, 1, 0])];
    const feed = gamepadPointer(() => pads, { width: 800, height: 600 });
    const { sink, ev } = recorder();
    feed.drain(sink);
    expect(ev[0]).toMatchObject({ t: "down", e: { button: 0 } }); // rotate, not pan
  });

  test("the right trigger emits a negative wheel deltaY (dolly in)", () => {
    const r2 = Array(17).fill(0);
    r2[7] = 1; // R2 fully pulled
    const pads = [fakePad([0, 0, 0, 0], r2)];
    const feed = gamepadPointer(() => pads, { width: 800, height: 600, zoomSpeed: 10 });
    const { sink, ev } = recorder();
    feed.drain(sink);
    const wheel = ev.find((r) => r.t === "wheel");
    const e = wheel?.e as WheelEventInit | undefined;
    expect(e?.deltaY).toBe(-10);
  });

  test("no pad produces no events, and a disconnect mid-drag releases", () => {
    let pads: (GamepadLike | null)[] = [fakePad([0, 0, 1, 0])];
    const feed = gamepadPointer(() => pads, { width: 800, height: 600 });
    const { sink, ev } = recorder();
    feed.drain(sink); // starts a drag
    ev.length = 0;
    pads = []; // unplugged
    feed.drain(sink);
    expect(ev).toMatchObject([{ t: "up", e: { button: 0, buttons: 0 } }]);
    ev.length = 0;
    feed.drain(sink);
    expect(ev).toEqual([]); // and then nothing
  });
});
