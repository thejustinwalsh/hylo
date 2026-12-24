// A scene graph of three.js, updated without a renderer. The same bundle runs
// in every engine and prints the time of a frame and a checksum of the result.
import * as THREE from "three/webgpu";
import "./intrinsics.js";

const { print } = globalThis;
let seed = 1;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;

const scene = new THREE.Scene();
const geometry = new THREE.BoxGeometry();
const material = new THREE.MeshStandardNodeMaterial();
const objects = [];
function grow(parent, depth) {
  for (let i = 0; i < 8; i++) {
    const object = depth ? new THREE.Group() : new THREE.Mesh(geometry, material);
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
camera.updateMatrixWorld();
const frustum = new THREE.Frustum();
const projection = new THREE.Matrix4();

function frame(time) {
  for (let i = 0; i < objects.length; i++) {
    const { rotation } = objects[i];
    rotation.y = time + i;
    rotation.x += 0.01;
  }
  scene.updateMatrixWorld();
}
function cull() {
  projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(projection);
  let visible = 0;
  scene.traverseVisible((object) => {
    if (object.isMesh && frustum.intersectsObject(object)) visible++;
  });
  return visible;
}

function measure(count, run) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    run(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return `best ${times[0].toFixed(2)} ms, median ${times[count >> 1].toFixed(2)} ms`;
}

const FRAMES = 120;
const update = measure(FRAMES, (i) => frame(i / 60));
let visible = 0;
const culling = measure(FRAMES, () => (visible = cull()));

// Every bit of every world matrix, so a rounding difference shows. Engines
// differ in the last bits of Math.sin, so the second hash has 32-bit floats.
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
print(
  `${objects.length} objects, update ${update}, cull ${culling}, ` +
    `visible ${visible}, hash ${hash(Float64Array)} ${hash(Float32Array)}`,
);
