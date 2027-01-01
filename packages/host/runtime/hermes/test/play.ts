// Runs a built Vite page as an app on a phone, until it is closed or for
// gameSetup.seconds. It says where the buttons are and what the game's board has,
// for play-touch.ts, and which events the page got.
import { openPage } from "../../../blitz-dom/page.ts";
import type { Recording } from "../../../../bundler/src/recordings.ts";
import type { Display } from "../phone/manifest.ts";
import { endApp } from "../native.ts";
import type { PhonePageOptions } from "../phone/page.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";
import { dataFolder } from "../../../blitz-dom/browser-state.ts";

const page = globalThis as unknown as Record<string, any> & {
  gameSetup: {
    html: string;
    drawings: Record<string, string>;
    display: Display;
    safeArea?: boolean;
    precache?: Recording;
    splash?: string;
    seconds?: number;
    /** "muted" plays on the device without a sound, and measures what would be heard. */
    sound?: "device" | "muted";
  };
};
const {
  html,
  drawings,
  display,
  safeArea,
  precache,
  splash: splashPage,
  seconds = 600,
} = page.gameSetup;
provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });

const { run, splash } = openPage({
  stopOnError: true,
  title: "Match-3D",
  html,
  display,
  safeArea,
  precache,
  splash: splashPage,
  baseUrl: "file:///app/index.html",
  storage: dataFolder("play") + "/storage.json",
  seconds,
  drawing(name) {
    const text = drawings[name];
    return text === undefined ? undefined : Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  },
} as PhonePageOptions);
Object.assign(globalThis, { window: globalThis, self: globalThis });
const { document, localStorage } = page;
// The game's sound goes nowhere, unless it asks for the phone's device.
const contexts: any[] = [];
const muted = page.gameSetup.sound === "muted";
let meter: any;
let loudest = 0;
const Sound = page.AudioContext;
page.AudioContext = class extends Sound {
  constructor() {
    super(page.gameSetup.sound ? {} : { sinkId: { type: "none" } });
    contexts.push(this);
    if (muted) {
      const output = super.destination;
      meter = super.createAnalyser();
      const silence = super.createGain();
      silence.gain.value = 0;
      meter.connect(silence).connect(output);
      Object.defineProperty(this, "destination", { value: meter });
    }
    this.addEventListener("statechange", () =>
      console.log(`audio: ${this.state} at ${this.currentTime.toFixed(2)} s`),
    );
  }
};
console.log("starts:", localStorage.getItem("starts"), "hides:", localStorage.getItem("hides"));
localStorage.setItem("starts", Number(localStorage.getItem("starts")) + 1);

let frames = 0;
let hides = 0;
let atHide = 0;
let soundAtHide = 0;
const log = (type: string) =>
  console.log(`event: ${type} ${document.visibilityState} at ${frames} frames`);
for (const type of ["blur", "pagehide", "pageshow", "focus", "resize", "memorypressure"])
  page.addEventListener(type, () => log(type));
document.addEventListener("visibilitychange", () => {
  log("visibilitychange");
  if (document.hidden) {
    atHide = frames;
    soundAtHide = contexts[0]?.currentTime;
    localStorage.setItem("hides", ++hides);
  } else {
    const sound = (contexts[0]?.currentTime - soundAtHide).toFixed(2);
    console.log(`${frames - atHide} frames while hidden, ${sound} s of sound`);
  }
});
let taps = 0;
page.addEventListener("click", (event: PointerEvent) => {
  taps++;
  console.log("click:", event.pointerType, (event.target as Element).className);
});
let touched = 0;
page.addEventListener("pointerdown", (event: PointerEvent) => {
  if (event.pointerType === "touch") touched++;
});
const count = () => {
  frames++;
  page.requestAnimationFrame(count);
};
page.requestAnimationFrame(count);

await splash();
console.log(`the splash page's work took ${Math.round(performance.now())} ms from the start`);
// @ts-expect-error bundle.ts gets the page's script by this name.
await import("game");
console.log("the game's script ran");
const rect = (selector: string) => {
  const element = document.querySelector(selector);
  if (!element) return null;
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x + width / 2, y + height / 2].map(Math.round);
};
let last = { time: performance.now(), frames: 0 };
setInterval(() => {
  const { cols, rows, grid, falling, score, lines, over } = page.__game()?.snapshot() ?? {};
  if (meter) {
    const wave = new Float32Array(meter.fftSize);
    meter.getFloatTimeDomainData(wave);
    for (const value of wave) loudest = Math.max(loudest, Math.abs(value));
  }
  const now = performance.now();
  const fps = Math.round(((frames - last.frames) * 1000) / (now - last.time));
  last = { time: now, frames };
  console.log(
    "STATE " +
      JSON.stringify({
        page: [page.innerWidth, page.innerHeight, page.devicePixelRatio],
        area: document.getElementById("hylo-safe-area")?.textContent,
        start: document.querySelector(".m3d-btn")?.checkVisibility() ? rect(".m3d-btn") : null,
        left: rect(".m3d-touch-moveLeft"),
        right: rect(".m3d-touch-moveRight"),
        rotate: rect(".m3d-touch-rotate"),
        drop: rect(".m3d-touch-hardDrop"),
        sound: contexts[0] && [contexts[0].state, contexts[0].currentTime, loudest],
        ...{ cols, rows, grid, falling, score, lines, over, frames, fps, taps, touched },
      }),
  );
}, 200);
const report = await run([]);
const { target, presented, fps, frameMs, gameMs, errors } = report;
console.log(JSON.stringify({ target, presented, fps, frameMs, gameMs }));
console.log(errors.length ? "FAILED " + errors.join("\n") : "play done");
endApp();
