let seed: number = 1;
function random(): number {
  seed = (seed * 48271) % 2147483647;
  return (seed / 2147483647) * 2 - 1;
}
const scene: Object3D = new Object3D();
const objects: Object3D[] = [];
function grow(parent: Object3D, depth: number): void {
  for (let i: number = 0; i < 8; i++) {
    const object: Object3D = new Object3D();
    object.position.set(random() * 4, random() * 4, random() * 4);
    object.rotation.set(random(), random(), random(), "XYZ");
    const scale: number = 1 + random() * 0.1;
    object.scale.set(scale, scale, scale);
    object.parent = parent;
    parent.children.push(object);
    objects.push(object);
    if (depth > 0) grow(object, depth - 1);
  }
}
grow(scene, 3);

function frame(time: number): void {
  for (let i: number = 0; i < objects.length; i++) {
    const rotation: Euler = objects[i].rotation;
    rotation.y = time + i;
    rotation.x += 0.01;
  }
  scene.updateMatrixWorld();
}

const times: any = JSON.parse("[]");
for (let i: number = 0; i < 120; i++) {
  const start: number = performance.now();
  frame(i / 60);
  times.push(performance.now() - start);
}
times.sort(function (a: any, b: any): any {
  return a - b;
});

const floats: any = new Float64Array(16);
const bits: any = new Uint32Array(floats.buffer);
let hash: any = 2166136261;
for (let o: number = 0; o < objects.length; o++) {
  const elements: number[] = objects[o].matrixWorld.elements;
  for (let i: number = 0; i < 16; i++) floats[i] = elements[i];
  for (let i: number = 0; i < 32; i++) hash = Math.imul(hash ^ bits[i], 16777619);
}
print(
  String(objects.length) +
    " objects, update best " +
    times[0].toFixed(2) +
    " ms, median " +
    times[60].toFixed(2) +
    " ms, hash " +
    (hash >>> 0).toString(16),
);
