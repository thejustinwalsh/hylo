// First use of materials: three.js builds their node graphs and shaders. It draws one
// box with 300 materials that are all new to it, and prints how long each took,
// without the driver's time to compile the shaders.
import { install } from "ubrowser/core";
import { createHost } from "../../../webgpu/host.ts";

const host = createHost({ title: "Materials", width: 64, height: 64, offscreen: true });
Object.assign(globalThis, host.globals);
install(host.platform, host.optional);
// @ts-ignore three.js has its types in another package.
const THREE = await import("three/webgpu");
const renderer = new THREE.WebGPURenderer({ canvas: host.canvas as unknown as HTMLCanvasElement });
await renderer.init();
const errors: string[] = [];
host.device!.onuncapturederror = (event) => errors.push(event.error.message);
const target = new THREE.RenderTarget(64, 64);
renderer.setRenderTarget(target);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
camera.position.z = 3;
const box = new THREE.BoxGeometry(1, 1, 1);
const light = new THREE.DirectionalLight(0xffffff, 3);
const times: number[] = [];
let driver = 0;
const device = host.device as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const name of ["createRenderPipeline", "createShaderModule"]) {
  const create = device[name]!;
  device[name] = function (...args) {
    const from = performance.now();
    const made = create.apply(this, args);
    driver += performance.now() - from;
    return made;
  };
}
for (let number = 1; number <= 300; number++) {
  const scene = new THREE.Scene();
  const material = new THREE.MeshPhysicalMaterial({ color: 0x4080ff, roughness: 0.4 });
  // three.js keeps what it built by this key. One bit for each feature.
  material.customProgramCacheKey = () => String(number);
  if (number & 1) material.clearcoat = 1;
  if (number & 2) material.sheen = 1;
  if (number & 4) material.iridescence = 1;
  if (number & 8) material.flatShading = true;
  if (number & 16) material.anisotropy = 0.5;
  scene.add(new THREE.Mesh(box, material), light);
  driver = 0;
  const from = performance.now();
  renderer.render(scene, camera);
  times.push(+(performance.now() - from - driver).toFixed(1));
}
console.log("MATERIALS " + JSON.stringify(times));
const sorted = times.toSorted((a, b) => a - b);
console.log(`median ${sorted[150]} ms, in all ${Math.round(times.reduce((a, b) => a + b))} ms`);
console.log(errors.length ? "FAILED " + errors.join("\n") : "materials done");
host.close();
