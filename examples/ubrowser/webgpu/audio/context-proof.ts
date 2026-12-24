// Checks that the deferred AudioContext keeps Web Audio's rules and stays off the frame.
import assert from "node:assert/strict";
import * as native from "node-web-audio-api";
import { audio } from "./provider.ts";

const Context = audio.AudioContext as unknown as new (options?: object) => any;
const Plain = native.AudioContext as unknown as new (options?: object) => any;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (test: () => boolean, ms = 3000) => {
  const end = performance.now() + ms;
  while (!test() && performance.now() < end) await sleep(2);
  assert.ok(test(), "timed out");
};

// The provider prepared audio when it loaded. Give the server connection time to finish.
await sleep(400);

// 1. The constructor returns at once, suspended at time zero, then runs by itself.
let start = performance.now();
const context = new Context();
const constructMs = performance.now() - start;
const events: string[] = [];
context.addEventListener("statechange", () => events.push(`listener:${context.state}`));
context.onstatechange = () => events.push(`handler:${context.state}`);
context.addEventListener("sinkchange", () => events.push("sinkchange"));
assert.equal(context.state, "suspended");
assert.equal(context.currentTime, 0);
assert.equal(context.sinkId, "");
assert.ok(context instanceof Context && context instanceof Plain);
// A game resumes a suspended context straight away. The promise settles when it runs.
start = performance.now();
const resumed = context.resume();
const resumeCallMs = performance.now() - start;
await resumed;
const openMs = performance.now() - start;
assert.equal(context.state, "running");
assert.equal(context.sinkId, "");
assert.ok(context.currentTime < 0.05, `time ran while opening: ${context.currentTime}`);
await until(() => context.currentTime > 0.05);
await sleep(20);
// Only the change the page can see was reported, and nothing about the sink.
assert.ok(events.length > 0 && events.every((event) => event.endsWith(":running")), events.join());
assert.equal(typeof context.onstatechange, "function");
assert.ok(events.includes("listener:running") && events.includes("handler:running"));

// 2. It matches a context the library opens itself.
const plain = new Plain();
await until(() => plain.state === "running");
assert.equal(context.sampleRate, plain.sampleRate);
assert.equal(context.destination.maxChannelCount, plain.destination.maxChannelCount);
assert.equal(context.destination.channelCount, plain.destination.channelCount);
assert.equal(context.baseLatency, plain.baseLatency);
await plain.close();

// 3. Suspend, resume and close keep their rules after opening.
events.length = 0;
await context.suspend();
assert.equal(context.state, "suspended");
const frozen = context.currentTime;
await sleep(40);
assert.equal(context.currentTime, frozen);
await context.resume();
assert.equal(context.state, "running");
await until(() => context.currentTime > frozen);
await context.close();
assert.equal(context.state, "closed");

// 4. suspend() during opening wins: the context opens and stays suspended.
const held = new Context();
const heldEvents: string[] = [];
held.addEventListener("statechange", () => heldEvents.push(held.state));
await held.suspend();
assert.equal(held.state, "suspended");
await sleep(60);
assert.equal(held.currentTime, 0);
assert.deepEqual(heldEvents, []);
await held.resume();
assert.equal(held.state, "running");
await held.close();

// 5. The last call during opening wins, and close() during opening closes.
const flipped = new Context();
void flipped.suspend();
await flipped.resume();
assert.equal(flipped.state, "running");
await flipped.close();
const closing = new Context();
await closing.close();
assert.equal(closing.state, "closed");

// 6. A sound scheduled before the device is open is rendered, not dropped.
const sounding = new Context();
const analyser = sounding.createAnalyser();
const source = sounding.createConstantSource();
source.connect(analyser);
source.start(sounding.currentTime);
source.stop(sounding.currentTime + 0.02);
const heard = new Float32Array(analyser.fftSize);
let peak = 0;
let ended = false;
source.onended = () => (ended = true);
await sounding.resume();
const stopAt = performance.now() + 1000;
while (!ended && performance.now() < stopAt) {
  analyser.getFloatTimeDomainData(heard);
  for (const value of heard) peak = Math.max(peak, value);
  await sleep(1);
}
assert.ok(ended, "the scheduled source never ended");
assert.ok(peak > 0.9, `the scheduled source was not rendered: peak ${peak}`);
await sounding.close();

// 7. A named sink, and wrong options, behave as the library does.
const silent = new Context({ sinkId: { type: "none" } });
assert.deepEqual(silent.sinkId, { type: "none" });
await silent.close();
assert.throws(() => new Context("loud"), TypeError);
assert.throws(() => new Context({ sinkId: { type: "loud" } }), TypeError);

// 8. The frame cost. The limit is loose because the test machine may be busy.
const times: number[] = [];
for (let i = 0; i < 5; i++) {
  start = performance.now();
  const timed = new Context();
  void timed.resume();
  times.push(performance.now() - start);
  await timed.close();
}
assert.ok(constructMs < 16, `the first constructor took ${constructMs.toFixed(1)} ms`);
console.log(
  JSON.stringify({
    constructMs: +constructMs.toFixed(2),
    resumeCallMs: +resumeCallMs.toFixed(2),
    deviceOpenMs: +openMs.toFixed(1),
    laterConstructMs: times.map((ms) => +ms.toFixed(2)),
    events,
  }),
);
console.log("Deferred AudioContext passed.");
process.exit(0);
