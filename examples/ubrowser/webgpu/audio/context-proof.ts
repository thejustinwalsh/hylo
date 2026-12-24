// Checks that the first AudioContext is cheap after prepareAudio, that it is
// the library's own context, and that a page can build a large graph on it
// straight after construction. It plays almost nothing: every source goes
// through a gain of 0.003.
import assert from "node:assert/strict";
import * as native from "node-web-audio-api";
import { audioPrepared } from "./context.ts";
import { audio } from "./provider.ts";

// The library's types are loose. The proof reads what a page reads.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const Context = audio.AudioContext as unknown as new (options?: object) => Loose;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (test: () => boolean, what: string, ms = 5000) => {
  const end = performance.now() + ms;
  while (!test() && performance.now() < end) await sleep(2);
  assert.ok(test(), `timed out: ${what}`);
};

// No wrapper stands between the page and the library.
assert.equal(audio.AudioContext, native.AudioContext);

// The provider prepared audio when it loaded. The background part takes a moment.
await until(audioPrepared, "audio is prepared");
// The audio server goes on loading the device's properties for a moment after
// that. A context made in that moment is correct, and costs what it did before.
await sleep(400);

// 1. The first context of the process is cheap, and behaves as the library's does.
let start = performance.now();
const context = new Context();
const constructMs = performance.now() - start;
const events: string[] = [];
context.addEventListener("statechange", () => events.push(context.state));
assert.equal(context.sinkId, "");
await context.resume();
await until(() => context.state === "running" && context.currentTime > 0.05, "the context runs");
assert.ok(context.sampleRate >= 8000 && context.destination.maxChannelCount >= 1);
await context.suspend();
assert.equal(context.state, "suspended");
const held = context.currentTime;
await sleep(60);
assert.equal(context.currentTime, held, "time stands still while suspended");
await context.resume();
await until(() => context.currentTime > held, "time moves again");
await context.close();
assert.equal(context.state, "closed");
await sleep(20);
assert.deepEqual(events.slice(-3), ["suspended", "running", "closed"]);

// 2. A page builds a large graph in the same task as the constructor and keeps
// adding to it: 240 sources with automation on each of 20 contexts.
const laterConstructMs: number[] = [];
let nodes = 0;
for (let round = 0; round < 20; round++) {
  start = performance.now();
  const busy = new Context();
  laterConstructMs.push(performance.now() - start);
  const bus = busy.createGain();
  bus.gain.value = 0.003;
  bus.connect(busy.destination);
  const analyser = busy.createAnalyser();
  bus.connect(analyser);
  const add = (count: number) => {
    for (let index = 0; index < count; index++) {
      const now = busy.currentTime;
      const source = index % 3 ? busy.createOscillator() : busy.createConstantSource();
      const gain = busy.createGain();
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1 / 240, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(1e-4, now + 0.08);
      gain.gain.setTargetAtTime(0, now + 0.08, 0.01);
      if (index % 3) source.frequency.setValueAtTime(200 + index * 40, now);
      else source.offset.linearRampToValueAtTime(0.5, now + 0.02);
      source.connect(gain);
      gain.connect(bus);
      source.start(now);
      source.stop(now + 0.12);
      nodes += 2;
    }
  };
  add(120);
  void busy.resume();
  for (let batch = 0; batch < 6; batch++) {
    await sleep(4);
    add(20);
  }
  await until(() => busy.state === "running" && busy.currentTime > 0.1, `context ${round} runs`);
  // The graph was rendered: the bus carried a signal.
  const heard = new Float32Array(analyser.fftSize);
  let peak = 0;
  for (let read = 0; read < 20 && peak === 0; read++) {
    analyser.getFloatTimeDomainData(heard);
    for (const value of heard) peak = Math.max(peak, Math.abs(value));
    if (peak === 0) await sleep(5);
  }
  assert.ok(peak > 0, `context ${round} rendered nothing`);
  assert.ok(peak < 0.01, `context ${round} is too loud: ${peak}`);
  await busy.close();
  assert.equal(busy.state, "closed");
}
assert.ok(nodes >= 20 * 400);

const round = (value: number) => Math.round(value * 100) / 100;
console.log(
  JSON.stringify({
    constructMs: round(constructMs),
    laterConstructMs: [Math.min(...laterConstructMs), Math.max(...laterConstructMs)].map(round),
    contexts: laterConstructMs.length,
    nodes,
  }),
);
// The library's constructor measures 4 to 8 ms after prepareAudio, and 100 to
// 235 ms without it. The limit leaves room for a loaded machine.
assert.ok(constructMs < 40, `the first constructor took ${constructMs} ms`);
console.log("Prepared AudioContext passed.");
process.exit(0);
