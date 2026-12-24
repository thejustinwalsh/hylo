// The inside of a large textured sphere, as match-3d's wall: many triangles that
// touch. It draws them with several ways to choose the level of the texture, each with
// 1 and 4 samples, and prints the pixels, to compare one GPU driver with another.
// The KosmicKrisp of the emulator 37.3.10 fails "basic" and "covered" with 4 samples:
// pixels along the triangles take the smallest level.
import { install } from "ubrowser/core";
import { createHost } from "../../../webgpu/host.ts";

const width = 2560;
const height = 1600;
const host = createHost({ title: "Seams", width, height, offscreen: true });
Object.assign(globalThis, host.globals);
install(host.platform, host.optional);
// @ts-ignore three.js has its types in another package.
const THREE = await import("three/webgpu");
// @ts-ignore
const { texture, uv, dFdx, dFdy, fwidth, vec2, vec3, float } = await import("three/tsl");

const renderer = new THREE.WebGPURenderer({ canvas: host.canvas as unknown as HTMLCanvasElement });
await renderer.init();
const errors: string[] = [];
host.device!.onuncapturederror = (event) => errors.push(event.error.message);

// Each level has its own grey, so a wrong level is a wrong grey.
const size = 1024;
const levels: { data: Uint8Array; width: number; height: number }[] = [];
for (let side = size; side >= 1; side >>= 1)
  levels.push({
    data: new Uint8Array(side * side * 4).fill(255 - levels.length * 25),
    width: side,
    height: side,
  });
const map = new THREE.DataTexture(levels[0]!.data, size, size);
map.mipmaps = levels as never;
map.generateMipmaps = false;
map.minFilter = THREE.LinearMipmapLinearFilter;
map.magFilter = THREE.LinearFilter;
map.wrapS = map.wrapT = THREE.RepeatWrapping;
map.repeat.set(2, 1);
map.needsUpdate = true;

const at = uv().mul(8);
const ways: Record<string, unknown> = {
  sample: texture(map, at).rgb,
  level: texture(map, at).level(float(2)).rgb,
  gradient: texture(map, at).grad(dFdx(at), dFdy(at)).rgb,
  twice: texture(map, uv().mul(vec2(2, 1))).rgb,
  once: texture(map, uv()).rgb,
  exact: texture(map, uv().mul(vec2(2, 1))).grad(
    dFdx(uv().mul(vec2(2, 1))),
    dFdy(uv().mul(vec2(2, 1))),
  ).rgb,
  derivative: vec3(fwidth(uv()).mul(200), 0),
  uv: vec3(uv(), 0),
  // As match-3d: the plain material, and the same below a transparent sphere.
  basic: undefined,
  covered: undefined,
};
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
camera.lookAt(0.3, 0.2, -1);
const ball = new THREE.SphereGeometry(60, 48, 24);
const cover = new THREE.Mesh(
  new THREE.SphereGeometry(59.5, 48, 24),
  new THREE.MeshBasicMaterial({
    color: 0,
    opacity: 0.2,
    transparent: true,
    depthWrite: false,
    side: THREE.BackSide,
  }),
);
for (const samples of [1, 4]) {
  const target = new THREE.RenderTarget(width, height, { samples });
  for (const [index, name] of Object.keys(ways).entries()) {
    const material = ways[name]
      ? new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide })
      : new THREE.MeshBasicMaterial({ side: THREE.BackSide, map });
    if (ways[name]) (material as { colorNode?: unknown }).colorNode = ways[name];
    const mesh = new THREE.Mesh(ball, material);
    scene.add(mesh);
    if (name === "covered") scene.add(cover);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    const all = (await renderer.readRenderTargetPixelsAsync(
      target,
      0,
      0,
      width,
      height,
    )) as Uint8Array;
    scene.remove(mesh, cover);
    // Every fourth pixel in each direction.
    const pixels = new Uint8Array((width * height) / 4);
    for (let to = 0; to < pixels.length; to++) {
      const pixel = to >> 2;
      const [x, y] = [(pixel % (width / 4)) * 4, Math.floor(pixel / (width / 4)) * 4];
      pixels[to] = all[(y * width + x) * 4 + (to & 3)]!;
    }
    console.log(`picture ${samples}${index} is ${name} with ${samples} samples`);
    for (let from = 0; from < pixels.length; from += 3072)
      console.log(
        `PIXELS${samples}${index} ` +
          btoa(String.fromCharCode(...pixels.subarray(from, from + 3072))),
      );
  }
}
console.log(errors.length ? "FAILED " + errors.join("\n") : "seams done");
host.close();
