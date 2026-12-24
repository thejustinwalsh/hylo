// A lit, textured cube of three.js, through the host, wgpu-bun and wgpu-native.
// The same file runs in Bun on the Mac and in Hermes. It prints the pixels of an
// off-screen texture, then draws to the window where there is one.
import { install } from "ubrowser/core";
import { createHost } from "../../../webgpu/host.ts";

const testing = globalThis as unknown as {
  testWindow?: boolean;
  drive?: (f: () => number) => void;
};
const host = createHost({ title: "Cube", width: 320, height: 240, offscreen: !testing.testWindow });
Object.assign(globalThis, host.globals);
const session = install(host.platform, host.optional);
// @ts-ignore three.js has its types in another package.
const THREE = await import("three/webgpu");

const renderer = new THREE.WebGPURenderer({
  canvas: host.canvas as unknown as HTMLCanvasElement,
  antialias: true,
});
await renderer.init();
const errors: string[] = [];
host.device!.onuncapturederror = (event) => errors.push(event.error.message);
if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) errors.push("no WebGPU");

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x102030);
const camera = new THREE.PerspectiveCamera(50, 320 / 240, 0.1, 100);
camera.position.z = 3;
const checks = Uint8Array.from({ length: 8 * 8 * 4 }, (_, index) => {
  const [x, y] = [(index >> 2) % 8, index >> 5];
  return index % 4 === 3 ? 255 : (x + y) % 2 ? 230 : [200, 60, 40][index % 4]!;
});
const map = new THREE.DataTexture(checks, 8, 8);
map.colorSpace = THREE.SRGBColorSpace;
map.needsUpdate = true;
const cube = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.MeshStandardMaterial({ map, roughness: 0.4 }),
);
cube.rotation.set(0.5, 0.7, 0.1);
const light = new THREE.DirectionalLight(0xffffff, 3);
light.position.set(2, 3, 4);
scene.add(cube, light, new THREE.AmbientLight(0x8090ff, 0.5));

const target = new THREE.RenderTarget(320, 240, { samples: 4 });
renderer.setRenderTarget(target);
renderer.render(scene, camera);
const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, 320, 240)) as Uint8Array;
renderer.setRenderTarget(null);

let hash = 0x811c9dc5;
for (const byte of pixels) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
console.log(`three.js ${THREE.REVISION}, ${pixels.length} bytes, hash ${hash.toString(16)}`);
let line = "";
for (let at = 0; at < pixels.length; at += 3 * 1024)
  ((line = btoa(String.fromCharCode(...pixels.subarray(at, at + 3 * 1024)))),
    console.log("PIXELS " + line));

let frames = 0;
if (testing.testWindow) {
  // In pixels: with Android's scale of 2.625, points do not give the exact size.
  const { pixelWidth: width, pixelHeight: height } = host.metrics;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  await renderer.setAnimationLoop((time: number) => {
    cube.rotation.y = 0.7 + time / 1000;
    renderer.render(scene, camera);
  });
  const from = performance.now();
  let steps = 0;
  while (frames < 120 && steps++ < 2000) {
    const step = host.step(session, performance.now());
    if (step === "closed") break;
    if (step === "presented") frames++;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  console.log(`${frames} frames in ${Math.round(performance.now() - from)} ms`);
}
console.log(errors.length ? "FAILED " + errors.join("\n") : "cube done");
if (testing.testWindow) await new Promise((resolve) => setTimeout(resolve, 6000));
host.close();
