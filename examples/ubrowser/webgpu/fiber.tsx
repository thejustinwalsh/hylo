import assert from "node:assert/strict";
import type { Mesh } from "three";
import { writeFileSync } from "node:fs";
import { readTexture, encodePng, type IPixelData } from "wgpu-bun/image";
import { install } from "../../../packages/ubrowser/core.ts";
import { createHost } from "./host.ts";

const host = createHost({ title: "Hylo μBrowser · React Three Fiber", width: 320, height: 240 });
Object.assign(globalThis, host.globals);
const session = install(host.platform, host.optional);
const THREE = await import("three/webgpu");
// Imported after μBrowser installs the host's frame scheduler.
const React = await import("react");
// Use the package's declared ESM distribution. The CJS entry resolves three.cjs,
// which duplicates Three's Color class and breaks R3F's numeric color prop handling.
const fiberPackage = (await Bun.file(
  import.meta.dir + "/node_modules/@react-three/fiber/package.json",
).json()) as { version: string; module: string };
assert.equal(fiberPackage.version, "9.8.2");
const fiberEsm = "@react-three/fiber/" + fiberPackage.module.replace(/^\.\//, "");
const { createRoot, advance, extend, useFrame, unmountComponentAtNode } = (await import(
  fiberEsm
)) as typeof import("@react-three/fiber");
extend({
  Mesh: THREE.Mesh,
  BoxGeometry: THREE.BoxGeometry,
  MeshBasicMaterial: THREE.MeshBasicMaterial,
  Color: THREE.Color,
});
const canvas = host.canvas as unknown as HTMLCanvasElement;
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: false });
const root = createRoot(canvas);
let useFrameCalls = 0;
let callback = 0;
let capture: Promise<IPixelData> | undefined;
let captured: IPixelData | undefined;
let mounted = false;
const errors: string[] = [];
const target = 60;

// An ordinary R3F scene component. The host drives the same frame queue that
// its conventional browser renderer uses. No React tree or Three.js internals
// are rewritten for this demo.
function Cube() {
  const mesh = React.useRef<Mesh>(null);
  useFrame(() => {
    useFrameCalls++;
    if (mesh.current) mesh.current.rotation.y = 0.45 + Math.sin(useFrameCalls * 0.02) * 0.1;
  });
  return (
    <mesh ref={mesh} rotation={[0.28, 0.45, 0.06]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshBasicMaterial color={0xff2020} />
    </mesh>
  );
}

try {
  await renderer.init();
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; context?: unknown };
  assert.equal(THREE.REVISION, "184");
  assert.equal(backend.isWebGPUBackend, true);
  const device = host.device;
  assert.ok(device);
  device.onuncapturederror = (event) => errors.push(event.error.message);
  device.lost.then((info) => {
    if (info.reason !== "destroyed") errors.push("device lost: " + info.message);
  });
  assert.equal(backend.context, host.context);
  const { width, height, pixelWidth } = host.metrics;
  await root.configure({
    gl: renderer,
    frameloop: "never",
    // Match the plain Three.js proof's output transfer and no tone mapping.
    flat: true,
    dpr: pixelWidth / width,
    size: { width, height, top: 0, left: 0 },
    camera: { position: [0, 0, 4], fov: 60, near: 0.1, far: 100 },
    onCreated: () => {
      mounted = true;
    },
  });
  const store = root.render(
    <>
      <color attach="background" args={[0x102030]} />
      <Cube />
    </>,
  );
  for (let i = 0; i < 100 && !mounted; i++) await Bun.sleep(10);
  assert.ok(mounted, "React reconciler mounted the scene");
  assert.ok(store.getState().scene.children.some((child) => (child as Mesh).isMesh));
  const frame = (time: number) => {
    advance(time / 1000, false, store.getState());
    if (useFrameCalls === 1) {
      capture = readTexture(device, host.context.getCurrentTexture());
    }
    if (useFrameCalls < target) callback = host.platform.raf.requestAnimationFrame(frame);
  };
  callback = host.platform.raf.requestAnimationFrame(frame);
  let presented = 0;
  let skipped = 0;
  const deadline = performance.now() + 30000;
  for (let i = 0; i < target * 8 && presented < target; i++) {
    assert.ok(performance.now() < deadline);
    const result = host.step(session, performance.now());
    if (result === "closed") throw new Error("Window closed before R3F proof finished");
    if (result === "presented") presented++;
    else skipped++;
    if (capture) {
      captured = await capture;
      capture = undefined;
    }
    assert.deepEqual(errors, []);
    await Bun.sleep(12);
  }
  assert.equal(presented, target);
  assert.equal(useFrameCalls, target);
  assert.ok(captured);
  const rgba = (x: number, y: number) => {
    const bytes = [
      ...captured!.pixels.slice(4 * (y * captured!.width + x), 4 * (y * captured!.width + x) + 4),
    ];
    return captured!.format.startsWith("bgra") ? [bytes[2], bytes[1], bytes[0], bytes[3]] : bytes;
  };
  const centerRgba = rgba(Math.floor(captured.width / 2), Math.floor(captured.height / 2));
  const cornerRgba = rgba(1, 1);
  assert.deepEqual(centerRgba, [255, 32, 32, 255]);
  assert.deepEqual(cornerRgba, [16, 32, 48, 255]);
  assert.ok(host.requests.length > 0 && host.requests.every((request) => request === "webgpu"));
  assert.equal(host.context.resources.acquired, host.context.resources.retired);
  assert.equal(host.context.resources.viewsCreated, host.context.resources.viewsRetired);
  await device.queue.onSubmittedWorkDone();
  assert.deepEqual(errors, []);
  writeFileSync(
    import.meta.dir + "/.reports/fiber.png",
    encodePng(captured.pixels, captured.width, captured.height, { format: captured.format }),
  );
  const result = {
    runtime: Bun.version,
    three: THREE.REVISION,
    react: React.version,
    fiber: fiberPackage.version,
    presented,
    skipped,
    useFrameCalls,
    mounted,
    requestedContexts: host.requests,
    surfaceResources: host.context.resources,
    width: captured.width,
    height: captured.height,
    centerRgba,
    cornerRgba,
    errors,
  };
  writeFileSync(import.meta.dir + "/.reports/fiber.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (callback) host.platform.raf.cancelAnimationFrame(callback);
  try {
    // The caller supplied the renderer. Wait for React to unmount before
    // releasing its renderer, canvas surface and native device.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("R3F unmount deadline")), 5000);
      unmountComponentAtNode(canvas, () => {
        clearTimeout(timer);
        resolve();
      });
    });
    renderer.dispose();
  } finally {
    host.close();
  }
}
