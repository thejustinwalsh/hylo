// A small three.js WebGPU game for the end-to-end test: a spinning cube in
// front of a plain backdrop. Space changes the backdrop's color and adds a point.
import * as THREE from "three/webgpu";
import { online } from "./online.js";

// Some libraries discover Web Crypto by holding a reference to the browser window.
const windows = [window, self, document.defaultView];
for (const browserWindow of windows) {
  const bytes = new Uint8Array(16);
  if (
    browserWindow.crypto !== globalThis.crypto ||
    browserWindow.crypto.getRandomValues(bytes) !== bytes
  )
    throw new Error("The browser window did not expose the engine's Web Crypto object");
}

const colors = [0x33aa66, 0xaa3366];
const renderer = new THREE.WebGPURenderer({ antialias: false });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.getElementById("app").appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 5;
const backdrop = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.MeshBasicMaterial({ color: colors[0] }),
);
backdrop.position.z = -5;
const cube = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.MeshStandardMaterial({ color: 0xffcc33, roughness: 0.4 }),
);
const light = new THREE.DirectionalLight(0xffffff, 3);
light.position.set(2, 3, 4);
scene.add(backdrop, cube, light, new THREE.AmbientLight(0xffffff, 0.5));

// The test reads one pixel of the backdrop from a small copy of the frame.
const probe = new THREE.RenderTarget(32, 32);
const game = { score: 0, frames: 0, pixel: null, color: colors[0], online: checkOnline };
globalThis.__game = game;

addEventListener("keydown", (event) => {
  if (event.code !== "Space" || event.repeat) return;
  game.score++;
  game.color = colors[game.score % colors.length];
  backdrop.material.color.setHex(game.color);
  document.getElementById("score").textContent = String(game.score);
});
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

let reading = false;
await renderer.init();
renderer.setAnimationLoop(async (time) => {
  cube.rotation.set(time / 1000, time / 700, 0);
  renderer.render(scene, camera);
  game.frames++;
  if (reading || game.frames % 10) return;
  reading = true;
  try {
    renderer.setRenderTarget(probe);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    // The corner, which the cube never covers.
    const pixel = await renderer.readRenderTargetPixelsAsync(probe, 1, 1, 1, 1);
    game.pixel = [pixel[0], pixel[1], pixel[2]];
  } finally {
    reading = false;
  }
});

/** For the play script, which runs it only in the app. */
async function checkOnline() {
  const worker = new Worker(new URL("./online-worker.js", import.meta.url), { type: "module" });
  const answered = new Promise((done) => {
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = ({ message }) => done(message);
  });
  const image = new Image();
  const loaded = new Promise((done) => {
    image.onload = () => done(image.naturalWidth);
    image.onerror = () => done(0);
  });
  image.src = "/api/image.png";
  document.body.append(image);
  const result = { page: await online(), worker: await answered, image: await loaded };
  worker.terminate();
  image.remove();
  return result;
}
