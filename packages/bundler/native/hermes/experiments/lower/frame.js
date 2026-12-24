// A whole three.js frame on the CPU: a moving scene of 4,680 objects goes through
// WebGPURenderer.render() to a GPU that accepts every call and draws nothing.
// The same bundle runs in every engine and prints times and checksums.
import "./gpu.js";
import * as THREE from "three/webgpu";

const { print } = globalThis;
let seed = 1;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;

const scene = new THREE.Scene();
scene.add(new THREE.AmbientLight(0xffffff, 1));
const light = new THREE.DirectionalLight(0xffffff, 2);
light.position.set(3, 5, 4);
scene.add(light);
const geometry = new THREE.BoxGeometry();
const materials = [0xff0000, 0x00ff00, 0x0000ff].map(
  (color) => new THREE.MeshStandardMaterial({ color }),
);
const objects = [];
function grow(parent, depth) {
  for (let i = 0; i < 8; i++) {
    const object = depth ? new THREE.Group() : new THREE.Mesh(geometry, materials[i % 3]);
    object.position.set(random() * 4, random() * 4, random() * 4);
    object.rotation.set(random(), random(), random());
    object.scale.setScalar(1 + random() * 0.1);
    parent.add(object);
    objects.push(object);
    if (depth) grow(object, depth - 1);
  }
}
grow(scene, 3); // 8 + 64 + 512 + 4096 objects

const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
camera.position.set(3, 4, 20);
camera.lookAt(0, 0, 0);

const { canvas, counts, written } = globalThis.fakeGpu;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
renderer.setSize(1280, 720, false);

function move(time) {
  for (let i = 0; i < objects.length; i++) {
    const { rotation } = objects[i];
    rotation.y = time + i;
    rotation.x += 0.01;
  }
}
const now = () => performance.now();
const summary = (times) => {
  times.sort((a, b) => a - b);
  return `${times[0].toFixed(2)} (median ${times[times.length >> 1].toFixed(2)})`;
};
function hash(Float) {
  const floats = new Float(16);
  const bits = new Uint32Array(floats.buffer);
  let value = 2166136261;
  for (const object of objects) {
    floats.set(object.matrixWorld.elements);
    for (let i = 0; i < bits.length; i++) value = Math.imul(value ^ bits[i], 16777619);
  }
  return (value >>> 0).toString(16);
}

async function main() {
  await renderer.init();
  const frames = globalThis.frames ?? 40;
  const [moves, updates, renders] = [[], [], []];
  // The first frames build the shaders and the pipelines.
  for (let i = -3; i < frames; i++) {
    if (i === 0) globalThis.__start?.(); // coverage.mjs
    const t0 = now();
    move(i / 60);
    const t1 = now();
    scene.updateMatrixWorld();
    const t2 = now();
    scene.matrixWorldAutoUpdate = false;
    renderer.render(scene, camera);
    scene.matrixWorldAutoUpdate = true;
    const t3 = now();
    if (i < 0) continue;
    moves.push(t1 - t0);
    updates.push(t2 - t1);
    renders.push(t3 - t2);
  }
  print(
    `move ${summary(moves)}, update ${summary(updates)}, render ${summary(renders)} ms; ` +
      `${counts.draws / (frames + 3)} draws a frame, hash ${hash(Float64Array)} ${hash(Float32Array)}, ` +
      `sent to the GPU ${(written.hash >>> 0).toString(16)}`,
  );
}
main()
  .then(() => globalThis.__report?.())
  .catch((error) => print("FAILED " + error + "\n" + error.stack));
