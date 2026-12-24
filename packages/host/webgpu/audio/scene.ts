import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install } from "../../../../packages/ubrowser/core.ts";
import { createHost } from "../host.ts";
import { reportDirectory } from "../host-paths.ts";
import { readTexture, encodePng, type IPixelData } from "../binding.ts";
import { audio } from "./provider.ts";
import { checkOffline } from "./offline.ts";

const target = Number(process.argv.find((arg) => arg.startsWith("--frames="))?.slice(9) ?? 180);
assert.ok(Number.isInteger(target) && target >= 60 && target <= 3600);
const offline = await checkOffline();
const host = createHost({ title: "Hylo μBrowser · Three.js + WebAudio", width: 640, height: 480 });
Object.assign(globalThis, host.globals);
const session = install(host.platform, { ...host.optional, audio });
assert.equal(globalThis.AudioContext, audio.AudioContext);
assert.equal(window.AudioContext, audio.AudioContext);
assert.equal(window.OfflineAudioContext, audio.constructors?.OfflineAudioContext);
const THREE = await import("three/webgpu");
const renderer = new THREE.WebGPURenderer({
  canvas: host.canvas as unknown as HTMLCanvasElement,
  antialias: false,
  alpha: false,
});
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x102030);
const camera = new THREE.PerspectiveCamera(50, 640 / 480, 0.1, 100);
camera.position.set(0, 2.4, 7);
camera.lookAt(0, 0, 0);
const group = new THREE.Group();
scene.add(group);
const geometry = new THREE.TorusKnotGeometry(0.85, 0.28, 128, 24);
const material = new THREE.MeshNormalMaterial();
const knot = new THREE.Mesh(geometry, material);
group.add(knot);
const satelliteGeometry = new THREE.BoxGeometry(0.32, 0.32, 0.32);
const colors = [0x27d9b0, 0xffaf38, 0xbb77ff, 0x52b9ff];
const satellites = colors.map((color, index) => {
  const mesh = new THREE.Mesh(satelliteGeometry, new THREE.MeshBasicMaterial({ color }));
  const angle = (index * Math.PI) / 2;
  mesh.position.set(Math.cos(angle) * 2.05, 0, Math.sin(angle) * 2.05);
  group.add(mesh);
  return mesh;
});

// The listener and positional source are ordinary Three.js audio objects. The
// source uses a zero-filled buffer to exercise the live device without emitting sound.
const listener = new THREE.AudioListener();
camera.add(listener);
const context = listener.context;
assert.ok(context instanceof audio.AudioContext);
const source = new THREE.PositionalAudio(listener);
source.setBuffer(context.createBuffer(1, 256, context.sampleRate));
source.setLoop(true);
knot.add(source);
const errors: string[] = [];
let presented = 0;
let capture: Promise<IPixelData> | undefined;
try {
  await context.resume();
  source.play();
  const start = context.currentTime;
  await renderer.init();
  assert.equal((renderer.backend as unknown as { isWebGPUBackend: boolean }).isWebGPUBackend, true);
  const device = host.device;
  assert.ok(device);
  device.onuncapturederror = (event) => errors.push(event.error.message);
  const { width, height, pixelWidth } = host.metrics;
  renderer.setPixelRatio(pixelWidth / width);
  renderer.setSize(width, height, false);
  assert.equal((renderer.backend as unknown as { context: unknown }).context, host.context);
  await renderer.setAnimationLoop(() => {
    knot.rotation.x = presented * 0.013;
    knot.rotation.y = presented * 0.02;
    group.rotation.y = presented * 0.009;
    for (const mesh of satellites) mesh.rotation.set(presented * 0.018, presented * 0.025, 0);
    renderer.render(scene, camera);
    if (presented === 30) capture = readTexture(device, host.context.getCurrentTexture());
  });
  const deadline = performance.now() + target * 35 + 15_000;
  for (let attempts = 0; attempts < target * 6 + 120 && presented < target; attempts++) {
    assert.ok(performance.now() < deadline, "scene deadline exceeded");
    assert.deepEqual(errors, []);
    const status = host.step(session, performance.now());
    if (status === "closed") break;
    if (status === "presented") presented++;
    if (capture) {
      const image = await capture;
      capture = undefined;
      mkdirSync(reportDirectory, { recursive: true });
      writeFileSync(
        join(reportDirectory, "audio-scene.png"),
        encodePng(image.pixels, image.width, image.height, { format: image.format }),
      );
    }
    await Bun.sleep(12);
  }
  assert.equal(presented, target);
  assert.equal(context.state, "running");
  assert.ok(context.currentTime > start);
  assert.equal(source.isPlaying, true);
  assert.equal(host.context.resources.liveFrames, 0);
  await device.queue.onSubmittedWorkDone();
  assert.deepEqual(errors, []);
  const result = {
    standalone: Bun.isStandaloneExecutable,
    runtime: Bun.version,
    three: THREE.REVISION,
    presented,
    audio: {
      state: context.state,
      sampleRate: context.sampleRate,
      elapsedSeconds: context.currentTime - start,
      sourcePlaying: source.isPlaying,
      offline,
    },
    resources: host.context.resources,
    errors,
  };
  mkdirSync(reportDirectory, { recursive: true });
  writeFileSync(join(reportDirectory, "audio-scene.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  try {
    if (source.isPlaying) source.stop();
    source.disconnect();
    await context.close();
    await renderer.setAnimationLoop(null);
    geometry.dispose();
    material.dispose();
    satelliteGeometry.dispose();
    for (const mesh of satellites) mesh.material.dispose();
    renderer.dispose();
  } finally {
    host.close();
  }
}
