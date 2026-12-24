// A small interactive three.js scene. It uses the parts of three.js that an
// app leans on every frame: the scene graph, vectors, matrices, quaternions,
// colours, bounding volumes, ray casting, curves, animation and instancing.
//
// The scene is a ring of boxes and spheres around a pivot. A click picks the
// object under the pointer. Keys orbit the camera, spin the pivot, add and
// remove objects and start an animation clip. `window.__state()` reports the
// whole scene as plain numbers, so two builds can be compared.
import * as THREE from "three";

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 4 / 3, 0.1, 100);
const pivot = new THREE.Group();
scene.add(pivot);
scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.2));

const geometries = [
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.SphereGeometry(0.6, 12, 8),
  new THREE.TorusGeometry(0.5, 0.2, 8, 16),
  new THREE.ConeGeometry(0.5, 1, 10),
];
const palette = [0xff5566, 0x55ccff, 0xffcc44, 0x88ee66, 0xcc88ff];
const raycaster = new THREE.Raycaster();
const clock = { time: 0, frame: 0 };
const orbit = { azimuth: 0.6, polar: 1.1, distance: 9 };
const state = { selected: null, picks: 0, misses: 0, spin: 0.4, created: 0, removed: 0 };
const objects = [];

function addObject() {
  const index = state.created++;
  const mesh = new THREE.Mesh(
    geometries[index % geometries.length],
    new THREE.MeshStandardMaterial({ color: palette[index % palette.length], roughness: 0.5 }),
  );
  mesh.name = `object-${index}`;
  mesh.userData.speed = 0.5 + Math.random();
  mesh.userData.phase = Math.random() * Math.PI * 2;
  objects.push(mesh);
  pivot.add(mesh);
  layout();
}

function removeObject() {
  const mesh = objects.pop();
  if (!mesh) return;
  if (state.selected === mesh.name) state.selected = null;
  pivot.remove(mesh);
  mesh.material.dispose();
  state.removed++;
  layout();
}

function layout() {
  const radius = 2 + objects.length * 0.25;
  objects.forEach((mesh, index) => {
    const angle = (index / objects.length) * Math.PI * 2;
    mesh.position.set(
      Math.cos(angle) * radius,
      Math.sin(angle * 2) * 0.5,
      Math.sin(angle) * radius,
    );
  });
}

// A point cloud and an instanced mesh, updated every frame.
const cloud = new THREE.BufferGeometry();
const cloudPositions = new Float32Array(300);
for (let index = 0; index < cloudPositions.length; index++) {
  cloudPositions[index] = (Math.random() - 0.5) * 12;
}
cloud.setAttribute("position", new THREE.BufferAttribute(cloudPositions, 3));
scene.add(new THREE.Points(cloud, new THREE.PointsMaterial({ size: 0.05 })));
const instanced = new THREE.InstancedMesh(geometries[0], new THREE.MeshBasicMaterial(), 16);
scene.add(instanced);

// A keyframed clip on the pivot, and a curve the camera target follows.
const mixer = new THREE.AnimationMixer(pivot);
const clip = new THREE.AnimationClip("bounce", 2, [
  new THREE.VectorKeyframeTrack(".position", [0, 1, 2], [0, 0, 0, 0, 1.5, 0, 0, 0, 0]),
  new THREE.QuaternionKeyframeTrack(
    ".quaternion",
    [0, 1, 2],
    [0, 0, 0, 1, 0, 0.7071, 0, 0.7071, 0, 0, 0, 1],
  ),
]);
const action = mixer.clipAction(clip);
action.setLoop(THREE.LoopOnce, 1);
const path = new THREE.CatmullRomCurve3(
  [
    new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 1, 1),
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, -1, -1),
  ],
  true,
);
const target = new THREE.Vector3();
const dummy = new THREE.Object3D();
const tint = new THREE.Color();

for (let count = 0; count < 6; count++) addObject();

let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  document.body.appendChild(renderer.domElement);
  window.__rendering = "WebGL";
} catch {
  // No graphics context: the scene still updates, and that is what is compared.
  document.getElementById("hud").textContent = "no WebGL context: logic only";
}

function update(dt) {
  clock.time += dt;
  clock.frame++;
  pivot.rotation.y += state.spin * dt;
  for (const mesh of objects) {
    const wobble = Math.sin(clock.time * mesh.userData.speed + mesh.userData.phase);
    mesh.rotation.set(wobble, clock.time * mesh.userData.speed, wobble * 0.5);
    mesh.scale.setScalar(mesh.name === state.selected ? 1.4 : 1 + wobble * 0.1);
    tint.setHSL((clock.time * 0.1 + mesh.userData.phase) % 1, 0.6, 0.5);
    mesh.material.emissive.copy(tint).multiplyScalar(mesh.name === state.selected ? 0.5 : 0.05);
  }
  mixer.update(dt);
  path.getPointAt((clock.time * 0.05) % 1, target);
  camera.position.setFromSphericalCoords(orbit.distance, orbit.polar, orbit.azimuth).add(target);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  for (let index = 0; index < instanced.count; index++) {
    dummy.position.set(Math.cos(index + clock.time) * 5, -3, Math.sin(index + clock.time) * 5);
    dummy.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, index * 0.3 + clock.time);
    dummy.scale.setScalar(0.2 + (index % 4) * 0.05);
    dummy.updateMatrix();
    instanced.setMatrixAt(index, dummy.matrix);
  }
  instanced.instanceMatrix.needsUpdate = true;
  const positions = cloud.attributes.position;
  for (let index = 0; index < positions.count; index++) {
    positions.setY(index, positions.getY(index) + Math.sin(clock.time + index) * 0.002);
  }
  positions.needsUpdate = true;
  cloud.computeBoundingSphere();
  scene.updateMatrixWorld(true);
}

let last = performance.now();
function frame(time) {
  const dt = Math.min((time - last) / 1000, 0.05);
  last = time;
  update(dt);
  renderer?.render(scene, camera);
  requestAnimationFrame(frame);
}

window.addEventListener("pointerdown", (event) => {
  const pointer = new THREE.Vector2(
    (event.clientX / window.innerWidth) * 2 - 1,
    -(event.clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(objects, false);
  if (hits.length > 0) {
    state.selected = hits[0].object.name;
    state.picks++;
  } else {
    state.selected = null;
    state.misses++;
  }
});

window.addEventListener("keydown", (event) => {
  switch (event.code) {
    case "ArrowLeft":
      orbit.azimuth -= 0.2;
      break;
    case "ArrowRight":
      orbit.azimuth += 0.2;
      break;
    case "ArrowUp":
      orbit.polar = THREE.MathUtils.clamp(orbit.polar - 0.15, 0.2, 2.9);
      break;
    case "ArrowDown":
      orbit.polar = THREE.MathUtils.clamp(orbit.polar + 0.15, 0.2, 2.9);
      break;
    case "Equal":
      orbit.distance = THREE.MathUtils.clamp(orbit.distance - 1, 3, 20);
      break;
    case "Minus":
      orbit.distance = THREE.MathUtils.clamp(orbit.distance + 1, 3, 20);
      break;
    case "KeyA":
      if (objects.length < 14) addObject();
      break;
    case "KeyD":
      removeObject();
      break;
    case "KeyS":
      state.spin = -state.spin;
      break;
    case "Space":
      action.reset().play();
      break;
    default:
      break;
  }
});

const round = (value) => Math.round(value * 1e6) / 1e6;
const box = new THREE.Box3();
const sphere = new THREE.Sphere();
const frustum = new THREE.Frustum();
const projection = new THREE.Matrix4();

/** The scene as plain numbers. Two builds that agree here did the same work. */
window.__state = () => {
  box.setFromObject(pivot);
  box.getBoundingSphere(sphere);
  projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(projection);
  return {
    frame: clock.frame,
    selected: state.selected,
    picks: state.picks,
    misses: state.misses,
    created: state.created,
    removed: state.removed,
    spin: state.spin,
    orbit: [orbit.azimuth, orbit.polar, orbit.distance].map(round),
    camera: camera.matrixWorld.elements.map(round),
    pivot: pivot.matrixWorld.elements.map(round),
    objects: objects.map((mesh) => ({
      name: mesh.name,
      world: mesh.matrixWorld.elements.map(round),
      quaternion: mesh.quaternion.toArray().map(round),
      emissive: mesh.material.emissive.getHex(),
      visible: frustum.intersectsObject(mesh),
    })),
    bounds: [...box.min.toArray(), ...box.max.toArray(), sphere.radius].map(round),
    cloud: round(cloud.boundingSphere?.radius ?? 0),
    instance: Array.from(instanced.instanceMatrix.array.slice(0, 32)).map(round),
    animation: [action.time, action.isRunning() ? 1 : 0].map(round),
  };
};
window.__ready = true;
requestAnimationFrame(frame);
