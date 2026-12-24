import assert from "node:assert/strict";
import { OfflineAudioContext, AudioBufferSourceNode, GainNode } from "node-web-audio-api";

// This is a numerical DSP regression, not an audible asset. The oracle is Node.
export async function checkOffline() {
  const context = new OfflineAudioContext(1, 128, 48000);
  const source = new AudioBufferSourceNode(context);
  const buffer = context.createBuffer(1, 128, 48000);
  buffer.copyToChannel(new Float32Array(128).fill(0.5), 0);
  source.buffer = buffer;
  const gain = new GainNode(context, { gain: 0.25 });
  source.connect(gain).connect(context.destination);
  source.start();
  const rendered = await context.startRendering();
  const samples = new Float32Array(128);
  rendered.copyFromChannel(samples, 0);
  assert.equal(rendered.length, 128);
  assert.ok(samples.every((value) => value === 0.125));
  return { sampleRate: rendered.sampleRate, samples: samples.length, exactSample: samples[0] };
}

if (import.meta.main) console.log(JSON.stringify(await checkOffline()));
