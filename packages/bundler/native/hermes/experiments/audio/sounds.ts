// All sounds of match-3d, rendered off line. In Bun it uses node-web-audio-api, as
// the desktop does, and in Hermes context.ts. The game's sfx.js does not change.
// @ts-expect-error run.sh names the game's file.
import { renderSfx } from "game-sounds";
import { OfflineAudioContext, silentContext } from "audio-context";

const names = [
  "move",
  "rotate",
  "softdrop",
  "land",
  "match",
  "combo",
  "levelup",
  "gameover",
  "select",
];
for (const name of names) {
  const context = new OfflineAudioContext(2, 48000, 48000);
  // As the game does: a master gain, and an echo as in its music.
  const master = context.createGain() as any;
  master.gain.value = 0.8;
  const echo = context.createDelay(1) as any;
  echo.delayTime.value = 0.21;
  const back = context.createGain() as any;
  back.gain.value = 0.3;
  master.connect(context.destination as any);
  master
    .connect(echo)
    .connect(back)
    .connect(context.destination as any);
  const from = performance.now();
  renderSfx(context, master, name, { combo: 4, at: 0.05, base: { freq: 440, dur: 0.1, vol: 0.4 } });
  const buffer = await context.startRendering();
  const time = performance.now() - from;
  const samples = buffer.getChannelData(0);
  const bytes = new Uint8Array(samples.slice().buffer);
  for (let at = 0; at < bytes.length; at += 3072)
    console.info(`DATA ${name} ` + btoa(String.fromCharCode(...bytes.subarray(at, at + 3072))));
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  console.log(`${name}: peak ${peak.toFixed(4)}, hash ${hash.toString(16)}`);
  console.info(`TIME ${name} ${time.toFixed(1)} ms`);
}
if (silentContext) {
  const live = silentContext();
  const gain = live.createGain() as any;
  gain.connect(live.destination);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { currentTime } = live;
  console.info(`TIME the clock of a silent context after 300 ms: ${currentTime.toFixed(3)} s`);
  live.close();
}
console.log("sounds done");
