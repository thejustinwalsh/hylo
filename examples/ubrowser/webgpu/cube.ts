import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readTexture, encodePng, type IPixelData } from "./binding.ts";
import { install } from "../../../packages/ubrowser/core.ts";
import { createHost } from "./host.ts";
import { reportDirectory } from "./host-paths.ts";

mkdirSync(reportDirectory, { recursive: true });

const countArgument = process.argv.find((arg) => arg.startsWith("--frames="));
const target = countArgument ? Number(countArgument.slice("--frames=".length)) : 120;
assert.ok(Number.isInteger(target) && target >= 12 && target <= 1200, "Choose 12 to 1200 frames");
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
const host = createHost({ title: "Hylo μBrowser · WebGPU", width: 320, height: 240 });
Object.assign(globalThis, host.globals);
const session = install(host.platform, host.optional);
const THREE = await import("three/webgpu");
const renderer = new THREE.WebGPURenderer({
  canvas: host.canvas as unknown as HTMLCanvasElement,
  antialias: false,
  alpha: false,
});
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x102030);
const camera = new THREE.PerspectiveCamera(60, 320 / 240, 0.1, 100);
camera.position.z = 4;
const geometry = new THREE.BoxGeometry(1, 1, 1);
const material = new THREE.MeshBasicMaterial({ color: 0xff2020 });
const cube = new THREE.Mesh(geometry, material);
cube.rotation.set(0.28, 0.45, 0.06);
scene.add(cube);
let captureRequested = true;
let capture: Promise<IPixelData> | undefined;
let staleTexture: ReturnType<typeof host.context.getCurrentTexture> | undefined;
let staleView:
  | ReturnType<ReturnType<typeof host.context.getCurrentTexture>["createView"]>
  | undefined;
const pixels: Array<{ width: number; height: number; centerRgba: number[]; cornerRgba: number[] }> =
  [];
const errors: string[] = [];
let resized = false;
let hiddenSkipped = false;
let shown = false;
let requestedResize = false;
let rendered = 0;
let skipped = 0;
let maxConsecutive = 0;
let consecutive = 0;

function sizeRenderer() {
  const { width, height, pixelWidth } = host.metrics;
  renderer.setPixelRatio(pixelWidth / width);
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function rgbaAt(image: IPixelData, x: number, y: number) {
  const pixel = [...image.pixels.slice(4 * (y * image.width + x), 4 * (y * image.width + x) + 4)];
  return image.format.startsWith("bgra") ? [pixel[2]!, pixel[1]!, pixel[0]!, pixel[3]!] : pixel;
}

try {
  await renderer.init();
  assert.equal(THREE.REVISION, "184");
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; context?: unknown };
  assert.equal(backend.isWebGPUBackend, true, "Three.js must use the WebGPU backend");
  // three.js turns multisampling off on an adapter without the core features.
  assert.equal((backend as { compatibilityMode?: boolean }).compatibilityMode, false);
  const device = host.device;
  assert.ok(device, "Three.js requested the surface-compatible native device");
  device.onuncapturederror = (event) => errors.push(event.error.message);
  device.lost.then((info) => {
    if (info.reason !== "destroyed") errors.push("device lost: " + info.message);
  });
  sizeRenderer();
  host.platform.window.addEventListener("resize", sizeRenderer);
  // Force Three's lazy canvas configuration before entering the visible loop.
  // The renderer still obtains its own adapter and device through navigator.gpu.
  assert.equal(backend.context, host.context);
  await renderer.setAnimationLoop(() => {
    renderer.render(scene, camera);
    if (captureRequested) {
      captureRequested = false;
      const texture = host.context.getCurrentTexture();
      const { pixelWidth, pixelHeight } = host.metrics;
      assert.equal(texture.width, pixelWidth);
      assert.equal(texture.height, pixelHeight);
      staleTexture = texture;
      assert.equal(host.context.getCurrentTexture(), texture);
      staleView = texture.createView();
      // readTexture submits the texture-to-buffer copy before its first await.
      // Session.update presents after this callback returns.
      capture = readTexture(device, texture);
    }
  });

  const deadline = performance.now() + 45_000;
  for (let attempts = 0; attempts < target * 8 + 240 && rendered < target; attempts++) {
    assert.ok(performance.now() < deadline, "visible frame deadline exceeded");
    assert.deepEqual(errors, [], "uncaptured GPU errors");
    const step = host.step(session, performance.now());
    if (step === "closed") throw new Error("Window closed before completing the proof");
    if (step === "presented") {
      rendered++;
      consecutive++;
      maxConsecutive = Math.max(maxConsecutive, consecutive);
    } else {
      skipped++;
      consecutive = 0;
    }
    if (capture) {
      const image = await capture;
      capture = undefined;
      assert.throws(() => staleTexture!.createView(), /expired/);
      assert.throws(() => staleView!.handle, /expired/);
      const centerRgba = rgbaAt(image, Math.floor(image.width / 2), Math.floor(image.height / 2));
      const cornerRgba = rgbaAt(image, 1, 1);
      assert.deepEqual(centerRgba, [255, 32, 32, 255], "red cube at the center");
      assert.deepEqual(cornerRgba, [16, 32, 48, 255], "blue background at the corner");
      pixels.push({ width: image.width, height: image.height, centerRgba, cornerRgba });
      writeFileSync(
        reportDirectory + "/" + (pixels.length === 1 ? "initial.png" : "resized.png"),
        encodePng(image.pixels, image.width, image.height, { format: image.format }),
      );
    }
    if (!requestedResize && rendered >= Math.floor(target / 3)) {
      requestedResize = true;
      host.resize(400, 300);
    }
    if (requestedResize && !resized && host.metrics.width === 400 && host.metrics.height === 300) {
      resized = true;
      captureRequested = true;
    }
    if (resized && !shown && rendered >= Math.floor((target * 2) / 3)) {
      host.setVisible(false);
      await Bun.sleep(40);
      hiddenSkipped = host.step(session, performance.now()) === "skipped";
      assert.ok(hiddenSkipped, "hidden windows must skip rendering");
      host.setVisible(true);
      shown = true;
      consecutive = 0;
    }
    await Bun.sleep(12);
  }

  assert.equal(rendered, target);
  assert.equal(host.context.presented, target);
  if (target >= 360) assert.ok(maxConsecutive >= 120, "120 consecutive visible presentations");
  assert.ok(
    resized && hiddenSkipped && shown,
    "exercise resize, hidden-frame skip and resumed presentation",
  );
  assert.equal(pixels.length, 2);
  assert.notEqual(pixels[0]!.width, pixels[1]!.width);
  assert.ok(
    host.requests.length > 0 && host.requests.every((request) => request === "webgpu"),
    "all renderer context requests use WebGPU",
  );
  assert.equal(host.context.resources.acquired, host.context.resources.retired);
  assert.equal(host.context.resources.viewsCreated, host.context.resources.viewsRetired);
  assert.equal(host.context.resources.liveFrames, 0);
  await device.queue.onSubmittedWorkDone();
  assert.deepEqual(errors, []);
  const result = {
    runtime: Bun.version,
    standalone: Bun.isStandaloneExecutable,
    three: THREE.REVISION,
    backend: "Metal",
    requestedContexts: host.requests,
    format: host.gpu.getPreferredCanvasFormat(),
    presented: rendered,
    skipped,
    maxConsecutive,
    acquisitions: host.context.acquisitions,
    surfaceResources: host.context.resources,
    resized,
    hiddenSkipped,
    resumed: shown,
    pixels,
    errors,
  };
  writeFileSync(reportDirectory + "/result.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  try {
    await renderer.setAnimationLoop(null);
    geometry.dispose();
    material.dispose();
    renderer.dispose();
  } finally {
    host.close();
    host.close();
  }
}
