// A scene with objects that it does not show at first: hidden, out of view and added later.
import * as THREE from "three/webgpu";

const renderer = new THREE.WebGPURenderer();
await renderer.init();
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 6;
const scene = new THREE.Scene();
scene.add(new THREE.DirectionalLight(0xffffff, 3), new THREE.AmbientLight(0xffffff, 0.3));
scene.add(
  new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: "orange" })),
);

const hidden = new THREE.Group();
hidden.visible = false;
hidden.position.x = -2;
const torus = new THREE.MeshPhysicalMaterial({ clearcoat: 1, sheen: 1 });
hidden.add(new THREE.Mesh(new THREE.TorusGeometry(), torus));
const away = new THREE.Mesh(
  new THREE.SphereGeometry(),
  new THREE.MeshToonMaterial({ color: "teal", transparent: true }),
);
away.position.x = 90;
const later = new THREE.Group();
later.visible = false;
scene.add(hidden, away, later);

window.__add = () =>
  later.add(
    new THREE.LineSegments(
      new THREE.BoxGeometry(3, 3, 3),
      new THREE.LineBasicMaterial({ color: "white" }),
    ),
  );
window.__reveal = () => {
  hidden.visible = later.visible = true;
  away.position.x = 2;
};
renderer.setAnimationLoop(() => renderer.render(scene, camera));
