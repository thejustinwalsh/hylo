// A page that logs what a finger does, for the phone app of touch.ts and for
// Chrome (touch-run.ts). The steps are in points of the page.
export const html = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<meta name="theme-color" content="#203040">
<style>
body { margin: 0; background: #405060; }
#screen { position: fixed; left: 0; top: 0; width: 100%; height: 100%; touch-action: none; }
div { position: absolute; }
#tap { left: 20px; top: 100px; width: 100px; height: 60px; background: #e04040; }
#inner { left: 10px; top: 10px; width: 60px; height: 40px; background: #f0a0a0; }
#drag { left: 20px; top: 200px; width: 150px; height: 100px; background: #40c040; touch-action: none; }
#list { left: 200px; top: 100px; width: 150px; height: 200px; overflow-y: scroll; background: #4040e0; }
#long { left: 0; top: 0; width: 100px; height: 1000px; background: linear-gradient(#fff, #000); }
#quiet { left: 20px; top: 350px; width: 100px; height: 60px; background: #e0e040; }
#claimed { left: 200px; top: 350px; width: 100px; height: 60px; background: #40e0e0; }
#free { left: 20px; top: 450px; width: 100px; height: 60px; background: #e040e0; touch-action: none; }
#other { left: 200px; top: 450px; width: 100px; height: 60px; background: #a0a0a0; touch-action: none; }
#pan { left: 240px; top: 530px; width: 100px; height: 60px; background: #a06020; touch-action: pan-y; }
#slider { position: absolute; left: 20px; top: 540px; width: 200px; height: 20px; margin: 0; }
</style></head><body><canvas id="screen"></canvas><input id="slider" type="range">
<select id="choice" style="position:absolute;left:20px;top:600px;font-size:18px"><option>Easy<option>Hard<option disabled>Never
${Array.from({ length: 30 }, (_, i) => `<option>Level ${i + 1}`).join("")}</select>
<div id="tap"><div id="inner"></div></div><div id="drag"></div><div id="list"><div id="long"></div></div>
<div id="quiet"></div><div id="claimed"></div><div id="free"></div><div id="other"></div><div id="pan"></div>
</body></html>`;

/** What the fingers do at once: finger, "down", "move", "up" or "cancel", x and y. */
type Step = [number, "down" | "move" | "up" | "cancel", number, number][];
const tap = (x: number, y: number): Step[] => [[[0, "down", x, y]], [[0, "up", x, y]]];
export const cases: Record<string, Step[]> = {
  tap: tap(50, 130),
  "pointerdown is prevented": tap(70, 380),
  "touchstart is prevented": tap(250, 380),
  "a drag that leaves its element": [
    [[0, "down", 60, 250]],
    [[0, "move", 100, 250]],
    [[0, "move", 140, 330]],
    [[0, "move", 260, 330]],
    [[0, "up", 260, 330]],
  ],
  "no capture": [
    [[0, "down", 70, 480]],
    [[0, "move", 110, 480]],
    [[0, "move", 230, 480]],
    [[0, "up", 230, 480]],
  ],
  "two fingers": [
    [[0, "down", 60, 230]],
    [[1, "down", 70, 480]],
    [[0, "move", 100, 270]],
    [[1, "move", 110, 490]],
    [[0, "up", 100, 270]],
    [[1, "up", 110, 490]],
  ],
  "a drag that scrolls": [
    [[0, "down", 250, 280]],
    [[0, "move", 250, 240]],
    [[0, "move", 250, 200]],
    [[0, "move", 250, 160]],
    [[0, "up", 250, 160]],
  ],
  "a drag of a slider's thumb": [
    [[0, "down", 120, 550]],
    [[0, "move", 145, 551]],
    [[0, "move", 180, 552]],
    [[0, "up", 180, 552]],
  ],
  "a drag beside a slider's thumb": [
    [[0, "down", 180, 550]],
    [[0, "move", 160, 550]],
    [[0, "move", 60, 550]],
    [[0, "up", 60, 550]],
  ],
  "a tap on a slider": tap(70, 550),
  "a drag up from a slider": [
    [[0, "down", 120, 550]],
    [[0, "move", 121, 520]],
    [[0, "move", 122, 490]],
    [[0, "up", 122, 490]],
  ],
  "a drag up beside a slider's thumb": [
    [[0, "down", 180, 550]],
    [[0, "move", 181, 520]],
    [[0, "move", 182, 490]],
    [[0, "up", 182, 490]],
  ],
  // Nothing scrolls here, and #tap has no touch-action. #drag has "none".
  "a sideways drag that the browser can take": [
    [[0, "down", 50, 130]],
    [[0, "move", 90, 131]],
    [[0, "move", 130, 132]],
    [[0, "move", 170, 133]],
    [[0, "up", 170, 133]],
  ],
  "a drag down that the browser can take": [
    [[0, "down", 100, 110]],
    [[0, "move", 101, 140]],
    [[0, "move", 102, 170]],
    [[0, "up", 102, 170]],
  ],
  "a drag with touch-action: none": [
    [[0, "down", 60, 220]],
    [[0, "move", 61, 250]],
    [[0, "move", 62, 280]],
    [[0, "up", 62, 280]],
  ],
  "a drag with only pan-y": [
    [[0, "down", 260, 560]],
    [[0, "move", 290, 561]],
    [[0, "move", 320, 562]],
    [[0, "up", 320, 562]],
  ],
  "two fingers that the browser can take": [
    [[0, "down", 40, 120]],
    [[1, "down", 110, 115]],
    [[0, "move", 40, 150]],
    [[1, "move", 110, 145]],
    [[0, "up", 40, 150]],
    [[1, "up", 110, 145]],
  ],
  "two fingers at the same time": [
    [
      [0, "down", 60, 230],
      [1, "down", 70, 480],
    ],
    [
      [0, "move", 100, 270],
      [1, "move", 110, 490],
    ],
    [
      [0, "up", 100, 270],
      [1, "up", 110, 490],
    ],
  ],
  "two fingers at the same time that the browser can take": [
    [
      [0, "down", 110, 115],
      [1, "down", 70, 360],
    ],
    [
      [0, "move", 110, 145],
      [1, "move", 70, 390],
    ],
    [
      [0, "up", 110, 145],
      [1, "up", 70, 390],
    ],
  ],
  "two fingers at the same time, one with only pan-y": [
    [
      [0, "down", 110, 115],
      [1, "down", 290, 550],
    ],
    [
      [0, "move", 110, 145],
      [1, "move", 290, 580],
    ],
    [
      [0, "up", 110, 145],
      [1, "up", 290, 580],
    ],
  ],
  "the system takes the finger": [
    [[0, "down", 60, 250]],
    [[0, "move", 100, 250]],
    [[0, "cancel", 100, 250]],
  ],
};

/** Fingers at the edges of a page of this size, where the system also looks for them.
 *  A swipe from the top or the bottom is the system's, and bars.sh does one. */
export const edgeCases = (width: number, height: number): Record<string, Step[]> => ({
  "a tap at the left edge": tap(1, 330),
  "a tap at the right edge": tap(width - 2, 330),
  "a tap at the top edge": tap(150, 1),
  "a tap at the bottom edge": tap(150, height - 2),
  "a drag from the left edge": [
    [[0, "down", 2, 230]],
    [[0, "move", 60, 230]],
    [[0, "move", 120, 230]],
    [[0, "up", 120, 230]],
  ],
});

/** Log every event of the page. `caseLog` takes the lines since the last call. */
export function start(): void {
  const $ = (id: string) => document.getElementById(id)!;
  let lines: string[] = [];
  let ids: number[] = [];
  // Only the order of the pointers' numbers is the same everywhere.
  const order = (id: number) => {
    if (!ids.includes(id)) ids.push(id);
    return ids.indexOf(id);
  };
  let cancelled = false;
  const log = (event: Event) => {
    const { type } = event;
    const { id, localName } = event.target as Element;
    let text = `${type} ${id || localName}`;
    if (/^(input|change|focusin|focusout)$/.test(type)) {
      text += ` value ${(event.target as HTMLInputElement).value}`;
    } else if ("changedTouches" in event) {
      const { touches, targetTouches, changedTouches } = event as TouchEvent;
      const at = changedTouches[0]!;
      text +=
        changedTouches.length > 1
          ? ` fingers ${changedTouches.length}`
          : ` finger ${at.identifier} at ${Math.round(at.clientX)} ${Math.round(at.clientY)}`;
      text += ` of ${touches.length} here ${targetTouches.length}`;
    } else {
      const { clientX, clientY, button, buttons, detail } = event as MouseEvent;
      if (type === "pointercancel" || type === "pointerdown") cancelled = type === "pointercancel";
      // Chrome gives 0 and 0 when it takes the finger to scroll. The phone gives the place.
      if (!cancelled) text += ` at ${Math.round(clientX)} ${Math.round(clientY)}`;
      text += ` button ${button} buttons ${buttons} detail ${detail}`;
      const { pointerId, pointerType, isPrimary } = event as PointerEvent;
      if (pointerType)
        text += ` ${pointerType} ${order(pointerId)}${isPrimary && type !== "click" ? " primary" : ""}`;
      if (type.endsWith("down") || type === "click")
        text += ` offset ${Math.round((event as MouseEvent).offsetX)}`;
    }
    lines.push(text);
  };
  const types =
    "pointerover pointerout pointerdown pointermove pointerup pointercancel gotpointercapture " +
    "lostpointercapture touchstart touchmove touchend touchcancel mousemove mousedown mouseup click dblclick " +
    "input change focusin focusout";
  for (const type of types.split(" ")) window.addEventListener(type, log);
  for (const id of ["tap", "drag", "list", "quiet", "claimed", "free", "other", "pan"])
    for (const type of ["pointerenter", "pointerleave"]) $(id).addEventListener(type, log);
  // Decide who hears a non-bubbling event at dispatch, not when the finger hit.
  const inner = $("inner");
  $("tap").addEventListener("pointerenter", () => {
    inner.addEventListener("pointerenter", log, { once: true });
  });
  inner.onpointerleave = log;
  inner.addEventListener("touchstart", (event) => {
    const lists = [event.touches, event.targetTouches, event.changedTouches];
    lines.push("positions " + lists.map((list) => Math.round(list[0]!.clientX)).join(" "));
  });
  $("quiet").addEventListener("pointerdown", (event) => event.preventDefault());
  $("claimed").addEventListener("touchstart", (event) => event.preventDefault(), {
    passive: false,
  });
  $("free").addEventListener("pointerdown", (event) => {
    const { pointerId } = event;
    if ($("free").hasPointerCapture(pointerId)) $("free").releasePointerCapture(pointerId);
  });
  Object.assign(globalThis, {
    caseLog: () => {
      const text = lines.join("\n") + `\nscrolled ${$("list").scrollTop > 0}`;
      lines = [];
      ids = [];
      cancelled = false;
      $("list").scrollTop = 0;
      ($("slider") as HTMLInputElement).value = "50";
      $("slider").blur();
      lines = [];
      return text;
    },
  });
}
