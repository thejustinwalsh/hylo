// Web Audio without a device: the sounds of match-3d and one scene for each kind of
// node, rendered off line, then wrong uses, events and a live context without a
// device. audio.sh runs it in Bun with node-web-audio-api's own library, and in
// Hermes. DATA lines have samples, which compare-audio.ts compares. The other lines
// must be the same, except for TIME.
import native from "node-web-audio-api";
// @ts-expect-error audio.sh names the game's file.
import { renderSfx } from "game-sounds";

const { OfflineAudioContext, AudioContext, AudioBuffer, GainNode, PeriodicWave } = native as any;
const rate = 48000;
type Context = any;

function samples(name: string, data: Float32Array): void {
  const bytes = new Uint8Array(data.slice().buffer);
  for (let at = 0; at < bytes.length; at += 3072)
    console.log(`DATA ${name} ` + btoa(String.fromCharCode(...bytes.subarray(at, at + 3072))));
}
let slowest = 0;
let slowestName = "";
async function render(
  name: string,
  build: (context: Context) => unknown,
  channels = 2,
  seconds = 0.5,
): Promise<void> {
  const context = new OfflineAudioContext(channels, rate * seconds, rate);
  await build(context);
  const from = performance.now();
  const buffer = await context.startRendering();
  const time = (performance.now() - from) / seconds;
  if (time > slowest) [slowest, slowestName] = [time, name];
  let peak = 0;
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (const sample of data) peak = Math.max(peak, Math.abs(sample));
    samples(`${name}${channel}`, data);
  }
  console.log(`${name}: ${peak > 0.001 ? "sound" : "SILENT"}, ${context.state}`);
}

for (const name of [
  "move",
  "rotate",
  "softdrop",
  "land",
  "match",
  "combo",
  "levelup",
  "gameover",
  "select",
])
  await render(
    name,
    (context) => {
      // As the game's AudioManager.js, with the echo of its music.
      const master = context.createGain();
      master.gain.value = 0.8;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.002;
      compressor.release.value = 0.18;
      const echo = context.createDelay(1);
      echo.delayTime.value = 0.21;
      const back = context.createGain();
      back.gain.value = 0.3;
      master.connect(compressor);
      compressor.connect(context.destination);
      master.connect(echo).connect(back).connect(context.destination);
      const base = { freq: 440, dur: 0.1, vol: 0.4 };
      renderSfx(context, master, name, { combo: 4, at: 0.05, base });
    },
    2,
    1,
  );

/** The same noise every time. */
function noise(context: Context, channels = 1, seconds = 0.5): Context {
  const buffer = context.createBuffer(channels, rate * seconds, rate);
  let seed = 1;
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 48271) >>> 0) % 0x7fffffff;
      data[i] = seed / 0x3fffffff - 1;
    }
  }
  return buffer;
}
function source(context: Context, channels = 1): Context {
  const node = context.createBufferSource();
  node.buffer = noise(context, channels);
  node.start();
  return node;
}
function tone(context: Context, type = "sawtooth", frequency = 330): Context {
  const node = context.createOscillator();
  node.type = type;
  node.frequency.value = frequency;
  node.start();
  return node;
}

await render("params", (context) => {
  const gain = context.createGain();
  gain.gain.setValueAtTime(0, 0);
  gain.gain.linearRampToValueAtTime(0.8, 0.05);
  gain.gain.exponentialRampToValueAtTime(0.1, 0.15);
  gain.gain.setTargetAtTime(0.7, 0.2, 0.03);
  gain.gain.cancelAndHoldAtTime(0.3);
  gain.gain.setValueCurveAtTime(new Float32Array([0.2, 0.9, 0.1, 0.5]), 0.32, 0.1);
  const vibrato = tone(context, "sine", 6);
  const depth = context.createGain();
  depth.gain.value = 40;
  const voice = tone(context, "square");
  vibrato.connect(depth).connect(voice.frequency);
  voice.connect(gain).connect(context.destination);
});
await render("wave", (context) => {
  const wave = context.createPeriodicWave([0, 0.5, 0, 0.2], new Float32Array([0, 0.3, 0.4, 0]));
  const node = context.createOscillator();
  node.setPeriodicWave(wave);
  node.detune.value = 250;
  node.connect(context.destination);
  node.start(0.1);
  node.stop(0.4);
  console.log("wave type", node.type);
});
await render("buffer", (context) => {
  const node = context.createBufferSource();
  node.buffer = noise(context, 2, 0.1);
  node.loop = true;
  node.loopStart = 0.02;
  node.loopEnd = 0.05;
  node.playbackRate.value = 0.75;
  node.connect(context.destination);
  node.start(0.05, 0.01, 0.3);
});
for (const type of [
  "lowpass",
  "highpass",
  "bandpass",
  "lowshelf",
  "highshelf",
  "peaking",
  "notch",
  "allpass",
])
  await render(type, (context) => {
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = 900;
    filter.Q.value = 3;
    filter.gain.value = 9;
    source(context).connect(filter).connect(context.destination);
    const size = new Float32Array(4);
    const phase = new Float32Array(4);
    filter.getFrequencyResponse(new Float32Array([100, 900, 2000, 9000]), size, phase);
    console.log(type, filter.type, [...size, ...phase].map((v) => v.toFixed(4)).join(" "));
  });
await render("iir", (context) => {
  const filter = context.createIIRFilter([0.1, 0.2, 0.1], [1, -0.8, 0.3]);
  source(context).connect(filter).connect(context.destination);
});
await render("compressor", (context) => {
  const compressor = context.createDynamicsCompressor();
  source(context).connect(compressor).connect(context.destination);
});
await render("convolver", (context) => {
  const convolver = context.createConvolver();
  convolver.buffer = noise(context, 2, 0.1);
  source(context).connect(convolver).connect(context.destination);
  console.log("convolver", convolver.normalize, convolver.buffer.length);
});
for (const oversample of ["none", "2x", "4x"])
  await render("shaper" + oversample, (context) => {
    const shaper = context.createWaveShaper();
    shaper.curve = new Float32Array(33).map((_, i) => Math.tanh((i - 16) / 4));
    shaper.oversample = oversample;
    tone(context, "sine").connect(shaper).connect(context.destination);
    console.log("shaper", shaper.oversample, shaper.curve.length);
  });
await render("stereo", (context) => {
  const pan = context.createStereoPanner();
  pan.pan.setValueAtTime(-1, 0);
  pan.pan.linearRampToValueAtTime(1, 0.5);
  source(context).connect(pan).connect(context.destination);
});
for (const model of ["equalpower", "HRTF"])
  for (const distance of ["linear", "inverse", "exponential"])
    await render(`panner-${model}-${distance}`, (context) => {
      const panner = context.createPanner();
      panner.panningModel = model;
      panner.distanceModel = distance;
      panner.refDistance = 2;
      panner.rolloffFactor = 0.7;
      panner.coneInnerAngle = 40;
      panner.coneOuterAngle = 200;
      panner.coneOuterGain = 0.4;
      panner.positionX.value = 3;
      panner.setPosition(3, 1, -2);
      panner.setOrientation(0, 1, 1);
      context.listener.setPosition(0, 0.5, 1);
      context.listener.setOrientation(0, 0, -1, 0, 1, 0);
      source(context).connect(panner).connect(context.destination);
      console.log(panner.panningModel, panner.distanceModel, panner.coneOuterGain.toFixed(3));
    });
await render(
  "channels",
  (context) => {
    const splitter = context.createChannelSplitter(2);
    const merger = context.createChannelMerger(4);
    source(context, 2).connect(splitter);
    splitter.connect(merger, 0, 3);
    splitter.connect(merger, 1, 0);
    splitter.connect(merger, 1, 2);
    splitter.disconnect(merger, 1, 2);
    const constant = context.createConstantSource();
    constant.offset.value = 0.25;
    constant.connect(merger, 0, 1);
    constant.start();
    merger.connect(context.destination);
    console.log(merger.numberOfInputs, splitter.numberOfOutputs, merger.channelCountMode);
  },
  4,
);
// node-web-audio-api renders silence for this one off line, because its script comes
// too late. The preset waits for the script, as a browser does.
if ("hyloHermes" in globalThis) {
  const context = new OfflineAudioContext(2, rate / 2, rate);
  const script = context.createScriptProcessor(1024, 1, 2);
  script.onaudioprocess = ({ inputBuffer, outputBuffer }: any) => {
    const from = inputBuffer.getChannelData(0);
    outputBuffer.getChannelData(0).set(from);
    outputBuffer.getChannelData(1).set(from.map((v: number) => -v / 2));
  };
  const input = tone(context);
  input.connect(script).connect(context.destination);
  const from = performance.now();
  const buffer = await context.startRendering();
  const [left, right] = [buffer.getChannelData(0), buffer.getChannelData(1)];
  const plain = new OfflineAudioContext(1, rate / 2, rate);
  tone(plain).connect(plain.destination);
  const wanted = (await plain.startRendering()).getChannelData(0);
  const start = left.findIndex((v: number) => v !== 0) - wanted.findIndex((v: number) => v !== 0);
  let wrong = 0;
  for (let i = start; i < left.length; i++)
    if (left[i] !== wanted[i - start] || right[i] !== -left[i] / 2) wrong++;
  const time = (performance.now() - from).toFixed(1);
  console.log(`TIME script: ${wrong} wrong samples, ${start} samples late, ${time} ms`);
  if (wrong || start !== 2048) throw new Error("ScriptProcessorNode is wrong");
}
await render("suspended", (context) => {
  const gain = context.createGain();
  tone(context).connect(gain).connect(context.destination);
  void context.suspend(0.2).then(() => {
    console.log("suspended at", context.currentTime.toFixed(4), context.state);
    gain.gain.value = 0.2;
    return context.resume();
  });
});
await render("analyser", (context) => {
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.5;
  tone(context).connect(analyser).connect(context.destination);
  void context.suspend(0.3).then(() => {
    const floats = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(floats);
    samples("frequencies", floats);
    const wave = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(wave);
    samples("analysed", wave);
    const bytes = new Uint8Array(8);
    analyser.getByteFrequencyData(bytes);
    const line = [...bytes];
    analyser.getByteTimeDomainData(bytes);
    console.log("analyser", analyser.frequencyBinCount, line.join(), [...bytes].join());
    return context.resume();
  });
});

// A file: 16-bit WAV at another rate, so that the decoder converts it too.
function wav(seconds: number, fileRate: number): ArrayBuffer {
  const count = Math.floor(seconds * fileRate);
  const file = new DataView(new ArrayBuffer(44 + count * 2));
  const word = (at: number, text: string) =>
    [...text].forEach((c, i) => file.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  file.setUint32(4, 36 + count * 2, true);
  word(8, "WAVEfmt ");
  file.setUint32(16, 16, true);
  file.setUint16(20, 1, true);
  file.setUint16(22, 1, true);
  file.setUint32(24, fileRate, true);
  file.setUint32(28, fileRate * 2, true);
  file.setUint16(32, 2, true);
  file.setUint16(34, 16, true);
  word(36, "data");
  file.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++)
    file.setInt16(44 + i * 2, Math.sin((i / fileRate) * 2765) * 20000, true);
  return file.buffer as ArrayBuffer;
}
const events: string[] = [];
await render("decoded", async (context) => {
  const buffer = await context.decodeAudioData(wav(0.25, 22050));
  console.log("decoded", buffer.length, buffer.sampleRate, buffer.numberOfChannels);
  const node = context.createBufferSource();
  node.buffer = buffer;
  node.onended = (event: Event) => events.push(event.type);
  node.addEventListener("ended", () => events.push("listener"));
  context.onstatechange = (event: Event) => events.push(event.type);
  context.oncomplete = (event: any) => events.push(event.type, event.renderedBuffer.length);
  node.connect(context.destination);
  node.start();
});
await new Promise((resolve) => setTimeout(resolve, 20));
// The events of a context and of a node come from two threads.
console.log("events", events.sort().join(" "));

const context: Context = new OfflineAudioContext(1, 128, rate);
const wrong: Record<string, () => unknown> = {
  "no context": () => new GainNode(),
  rate: () => new OfflineAudioContext(1, 128, 1),
  length: () => new OfflineAudioContext(1, 0, rate),
  channels: () => new AudioBuffer({ length: 1, numberOfChannels: 99, sampleRate: rate }),
  "channel data": () => context.createBuffer(1, 4, rate).getChannelData(3),
  "copy from": () => context.createBuffer(1, 4, rate).copyFromChannel(new Float32Array(2), 7),
  "a value": () => (context.createGain().gain.value = "loud"),
  "negative time": () => context.createGain().gain.setValueAtTime(1, -1),
  "ramp to 0": () => context.createGain().gain.exponentialRampToValueAtTime(0, 1),
  curve: () => context.createGain().gain.setValueCurveAtTime(new Float32Array(1), 0, 1),
  "start twice": () => {
    const node = tone(context);
    node.start();
  },
  "stop first": () => context.createOscillator().stop(),
  "buffer twice": () => {
    const node = source(context);
    node.buffer = context.createBuffer(1, 1, rate);
  },
  "wave type": () => (context.createOscillator().type = "custom"),
  fft: () => (context.createAnalyser().fftSize = 1000),
  delay: () => context.createDelay(500),
  iir: () => context.createIIRFilter([0], [1]),
  "convolver rate": () => (context.createConvolver().buffer = context.createBuffer(1, 9, 8000)),
  "stereo count": () => (context.createStereoPanner().channelCount = 5),
  "compressor mode": () => (context.createDynamicsCompressor().channelCountMode = "max"),
  "merger count": () => (context.createChannelMerger(2).channelCount = 2),
  output: () => context.createGain().connect(context.destination, 3),
  disconnect: () => context.createGain().disconnect(context.destination),
  cone: () => (context.createPanner().coneOuterGain = 7),
  "other context": () =>
    context.createGain().connect(new OfflineAudioContext(1, 128, rate).destination),
  waves: () => new PeriodicWave(context, { real: [0, 1], imag: [0] }),
  decode: () => context.decodeAudioData(new ArrayBuffer(64)),
  empty: () => context.decodeAudioData(new ArrayBuffer(0)),
  "render twice": async () => {
    await context.startRendering();
    await context.startRendering();
  },
};
for (const [name, call] of Object.entries(wrong))
  try {
    await call();
    console.log(`wrong: ${name}: no error`);
  } catch (error) {
    const { name: kind, message } = error as Error;
    // The package loses the text of an error on another thread.
    const text = name === "render twice" ? "" : message.split("\n")[0];
    console.log(`wrong: ${name}: ${kind} ${text}`);
  }

// A live context, with a clock and no device.
const live: Context = new AudioContext({ sinkId: { type: "none" }, sampleRate: rate });
const seen: string[] = [];
// As a game does that finds a new context suspended.
await live.resume();
await new Promise((resolve) => setTimeout(resolve, 150));
live.addEventListener("statechange", () => seen.push(live.state));
console.log("live", live.state, live.sampleRate, live.currentTime > 0.05);
const short = tone(live);
short.connect(live.destination);
const ended = new Promise((resolve) => (short.onended = resolve));
short.stop(live.currentTime + 0.05);
console.log("ended", ((await ended) as Event).type);
await live.suspend();
const at = live.currentTime;
await new Promise((resolve) => setTimeout(resolve, 60));
console.log("suspend", live.state, live.currentTime === at);
await live.resume();
await new Promise((resolve) => setTimeout(resolve, 60));
console.log("resume", live.state, live.currentTime > at);
await live.close();
await new Promise((resolve) => setTimeout(resolve, 20));
console.log("close", live.state, seen.join(" "));
console.log(`TIME a second of sound takes ${slowest.toFixed(1)} ms at most, in ${slowestName}`);
console.log("audio done");
