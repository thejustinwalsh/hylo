// Shadows, skinning, morph targets, instances, points, transparent objects and mostly still things.
import "GPU";
import * as THREE from "three/webgpu";
const { print } = globalThis;
let seed = 7; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const scene = new THREE.Scene(); scene.fog = new THREE.Fog(0x202020, 10, 80);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1));
const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(5, 10, 5); sun.castShadow = true; scene.add(sun);
for (let i = 0; i < 3; i++) { const p = new THREE.PointLight(0xffaa88, 5, 20); p.position.set(i * 4 - 4, 3, 2); scene.add(p); }
const geometries = [new THREE.BoxGeometry(), new THREE.SphereGeometry(0.5, 8, 6), new THREE.TorusGeometry(0.4, 0.1, 6, 12)];
const still = [];
for (let i = 0; i < 600; i++) {
  const material = i % 40 === 0 ? new THREE.MeshPhysicalMaterial({ color: random() * 0xffffff, roughness: random() }) : i % 5 === 0 ? new THREE.MeshLambertMaterial({ color: random() * 0xffffff, transparent: i % 2 === 0, opacity: 0.5 }) : new THREE.MeshStandardMaterial({ color: random() * 0xffffff, roughness: random() });
  const mesh = new THREE.Mesh(geometries[i % 3], material);
  mesh.position.set(random() * 30 - 15, random() * 6, random() * 30 - 15); mesh.castShadow = mesh.receiveShadow = i % 3 === 0; scene.add(mesh); still.push(mesh);
}
const geometry = new THREE.CylinderGeometry(0.3, 0.3, 4, 8, 8); const n = geometry.attributes.position.count;
const si = [], sw = []; for (let i = 0; i < n; i++) { const y = geometry.attributes.position.getY(i) + 2; const k = Math.min(3, Math.floor(y)); si.push(k, k + 1, 0, 0); sw.push(1 - (y - k), y - k, 0, 0); }
geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4)); geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
const skinned = [], mixers = [];
for (let s = 0; s < 20; s++) {
  const bones = [new THREE.Bone()]; bones[0].name = "b0"; for (let i = 1; i < 5; i++) { const b = new THREE.Bone(); b.name = "b" + i; b.position.y = 1; bones[i - 1].add(b); bones.push(b); }
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x88aaff })); mesh.add(bones[0]); mesh.bind(new THREE.Skeleton(bones)); mesh.position.set(s - 10, 0, 0); mesh.castShadow = true; scene.add(mesh); skinned.push(mesh);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.5);
  const clip = new THREE.AnimationClip("wave", 2, bones.map((b) => new THREE.QuaternionKeyframeTrack(b.name + ".quaternion", [0, 1, 2], [0, 0, 0, 1, q.x, q.y, q.z, q.w, 0, 0, 0, 1])));
  const mixer = new THREE.AnimationMixer(mesh); mixer.clipAction(clip).play(); mixer.update(s * 0.1); mixers.push(mixer);
}
const instanced = new THREE.InstancedMesh(geometries[0], new THREE.MeshStandardMaterial(), 500); const dummy = new THREE.Object3D(); scene.add(instanced);
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
const { canvas, counts, written } = globalThis.fakeGpu;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false }); renderer.shadowMap.enabled = true; renderer.setSize(1280, 720, false);
const raycaster = new THREE.Raycaster();
async function main() {
  await renderer.init(); const frames = globalThis.frames ?? 40, updates = [], renders = []; let hits = 0;
  for (let i = -3; i < frames; i++) {
    if (i === 0) globalThis.__start?.();
    const t0 = performance.now();
    camera.position.set(Math.sin(i / 60) * 20, 8, Math.cos(i / 60) * 20); camera.lookAt(0, 0, 0);
    for (const mixer of mixers) mixer.update(1 / 60);
    for (let k = 0; k < 500; k++) { dummy.position.set((k % 25) - 12, Math.sin(i / 20 + k), ((k / 25) | 0) - 10); dummy.rotation.y = i / 30 + k; dummy.updateMatrix(); instanced.setMatrixAt(k, dummy.matrix); } instanced.instanceMatrix.needsUpdate = true;
    for (let k = 0; k < 30; k++) still[k].rotation.y += 0.02;
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera); hits += raycaster.intersectObjects(still, false).length;
    const t1 = performance.now(); renderer.render(scene, camera); const t2 = performance.now();
    if (i >= 0) { updates.push(t1 - t0); renders.push(t2 - t1); }
  }
  const s = (t) => { t.sort((a, b) => a - b); return `${t[0].toFixed(2)} (median ${t[t.length >> 1].toFixed(2)})`; };
  print(`update ${s(updates)}, render ${s(renders)} ms; ${counts.draws / (frames + 3)} draws, hits ${hits}, hash - sent to the GPU ${(written.hash >>> 0).toString(16)}`);
}
main().then(() => globalThis.__report?.()).catch((e) => print("FAILED " + e + "\n" + e.stack));
