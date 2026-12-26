// Runs a built Vite page through blitz-dom/page.ts, unchanged, without audio.
// The clock moves 1/60 s for each drawn frame and the random
// numbers are seeded, so Bun and Hermes must draw the same pixels.
import { readTexture } from "../../../webgpu/binding.ts";
import type { Recording } from "../../../../bundler/src/recordings.ts";
import type { NativeDevice, NativeTexture } from "../../../webgpu/types/wgpu-bun";
import { openPage } from "../../../blitz-dom/page.ts";
import { makeShadersCold } from "./cold-shaders.ts";
import { logPipelines } from "./pipeline-log.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";

interface Setup {
  precache?: Recording;
  splash?: string;
  /** Compile the shaders as after a new installation, also when a cache has them. */
  cold?: boolean;
  /** Print the pipelines that the page makes, and which of them are in this recording. */
  log?: boolean;
  recorded?: Recording;
  html: string;
  /** The folder's files, by name. */
  drawings: Record<string, string>;
  /** Use the real clock and report the frame times, in the window or off screen.
   *  "fixed" keeps the seeds and the false clock, plays for 900 frames and prints
   *  how long each took, so that two builds do the same work in each frame. */
  live?: "window" | "offscreen" | "fixed";
  /** Print every pixel of the pictures, and not only one of 16. */
  full?: boolean;
}
const page = globalThis as unknown as Record<string, any> & { gameSetup: Setup };
const { html, drawings, live } = page.gameSetup;

provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
const realNow = performance.now.bind(performance);
const fixed = live === "fixed";
let clock = 1000;
let startMs = 0;
if (!live || fixed) {
  performance.now = () => clock;
  let seed = 1;
  Math.random = () => {
    seed = (Math.imul(seed, 48271) >>> 0) % 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const press = (code: string) => {
  for (const type of ["keydown", "keyup"])
    page.dispatchEvent(Object.assign(new Event(type), { code, key: code, repeat: false }));
};
/** What the player does, by the frame. */
const play: Record<number, () => void> = {
  30: () => page.document.querySelector(".m3d-btn").click(),
  60: () => press("ArrowLeft"),
  75: () => press("ArrowUp"),
  90: () => press("Space"),
  150: () => press("ArrowRight"),
  165: () => press("Space"),
  225: () => press("Space"),
};
if (fixed)
  for (let at = 240, step = 0; at < 890; at += 15, step++)
    play[at] = () =>
      press(["ArrowLeft", "Space", "ArrowUp", "ArrowRight", "ArrowRight", "Space"][step % 6]!);
const kept = new Set([10, 100, 300]);
let frame = 0;
// The slowest calls of the game's own frame function, for a real-time run.
const times: number[] = [];
const slowest: { frame: number; from: number; ms: number }[] = [];
/** What the HUD says. The document closes at the end of the run. */
let hud: string | undefined;
let reading: Promise<void> | undefined;
/** Prints the checksums and the pictures. It runs after the last frame, so that this
 *  work and its garbage are in no frame's time. */
const checks: (() => void)[] = [];

if (page.gameSetup.cold) makeShadersCold();
const { run, splash } = openPage({
  stopOnError: true,
  // The other runs have no window for it, and count their frames.
  ...(live === "window" && { precache: page.gameSetup.precache, splash: page.gameSetup.splash }),
  title: "Match-3D",
  html,
  baseUrl: "file:///app/index.html",
  drawing(name) {
    const text = drawings[name];
    return text === undefined ? undefined : Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  },
  offscreen: live !== "window",
  seconds: fixed ? 900 / 60 : live ? 12 : 310 / 60,
  createRecorder: () =>
    ({
      capture(device: NativeDevice, texture: NativeTexture) {
        clock += 1000 / 60;
        frame++;
        page.hyloFrame?.(frame); // For profile/sampler.cpp.
        // Milliseconds from the program's start to the first drawn frame.
        if (frame === 1) startMs = Math.round(realNow());
        play[frame]?.();
        if (frame === 300) hud = page.document.querySelector(".m3d-hud")?.textContent;
        if ((!live || fixed) && kept.has(frame)) {
          const at = frame;
          reading = readTexture(device, texture).then(({ pixels, width, height }) => {
            const format = String(texture.format);
            checks.push(() => {
              const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >> 2);
              let hash = 0x811c9dc5;
              // An index, because Hermes makes an object for each step of for...of here.
              for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i]!, 0x01000193);
              hash >>>= 0;
              console.log(`frame ${at}: ${width}x${height} ${hash.toString(16)}`);
              if (fixed) return;
              const less = page.gameSetup.full ? 0 : 2;
              // Without `full`, a quarter of the pixels in each direction, for a comparison. Android's
              // surfaces are RGBA and Apple's are BGRA.
              const order = format.startsWith("bgra") ? [2, 1, 0, 3] : [0, 1, 2, 3];
              const small = new Uint8Array((width >> less) * (height >> less) * 4);
              for (let y = 0, to = 0; y < height >> less; y++)
                for (let x = 0; x < width >> less; x++, to += 4)
                  for (let i = 0; i < 4; i++)
                    small[to + i] = pixels[((y << less) * width + (x << less)) * 4 + order[i]!]!;
              for (let from = 0; from < small.length; from += 3072)
                console.log(
                  `PIXELS${at} ` + btoa(String.fromCharCode(...small.subarray(from, from + 3072))),
                );
            });
          });
        }
      },
      settle: async () => void (await reading),
      finish: async () => {},
    }) as never,
});
if (live) {
  const request = page.requestAnimationFrame;
  page.requestAnimationFrame = (call: FrameRequestCallback) =>
    request((time: number) => {
      const from = realNow();
      call(time);
      const ms = realNow() - from;
      times[frame] = +((times[frame] ?? 0) + ms).toFixed(2);
      slowest.push({ frame, from: Math.round(from), ms });
    });
}
Object.assign(globalThis, { window: globalThis, self: globalThis });
// `play` presses keys. With an answer for a finger, the game would not listen to them.
const { matchMedia } = page;
page.matchMedia = (media: string) =>
  media.includes("coarse")
    ? { media, matches: false, addEventListener() {}, removeEventListener() {} }
    : matchMedia(media);
delete page.AudioContext;
delete page.webkitAudioContext;
await splash();
if (live) console.log(`the splash page's work was done after ${Math.round(realNow())} ms`);
if (page.gameSetup.log) logPipelines(() => frame, page.gameSetup.recorded);
// @ts-expect-error bundle.ts gets the page's script by this name.
await import("game");
console.log("the game's script ran");
const report = await run([]);
const snapshot = page.__game()?.snapshot();
console.log("game:", JSON.stringify(snapshot));
console.log("text:", hud);
const { target, presented, fps, frameMs, gameMs, errors, splash: loading } = report;
if (loading) console.log("splash:", JSON.stringify(loading));
if (live) console.log(JSON.stringify({ target, presented, fps, frameMs, gameMs, startMs }));
if (live) console.log("TIMES " + JSON.stringify(times));
slowest.sort((a, b) => b.ms - a.ms);
for (const { frame, from, ms } of slowest.slice(0, 12))
  console.log(`slow: frame ${frame} at ${from} ms took ${ms.toFixed(1)} ms`);
for (const check of checks) check();
console.log(errors.length ? "FAILED " + errors.join("\n") : "game done");
