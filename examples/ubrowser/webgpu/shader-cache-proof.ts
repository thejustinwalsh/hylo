// Checks the precompiled Metal shaders (shaders.m) with a three.js scene.
//
// Without --mode it runs itself several times: once compiling as usual, once
// recording, then with the packed shaders, and with damaged copies of them.
// Every run must give the same pixels, and a damaged artifact must be rejected
// while its shader compiles as usual.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packShaders, type ShaderManifest } from "../../../packages/bundler/src/shaders.ts";
import { reportDirectory } from "./host-paths.ts";
import type { ShaderCounts } from "./shader-cache.ts";

const option = (name: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const mode = option("mode");

if (mode) {
  const { openShaders } = await import("./shader-cache.ts");
  const directory = option("dir")!;
  const shaders = mode === "plain" ? undefined : openShaders(directory, mode === "record");
  if (mode !== "plain") assert.ok(shaders, "Metal can be hooked");
  const { install } = await import("../../../packages/ubrowser/core.ts");
  const { createHost } = await import("./host.ts");
  const host = createHost({
    title: "Hylo shader cache",
    width: 320,
    height: 240,
    offscreen: true,
  });
  Object.assign(globalThis, host.globals);
  install(host.platform, host.optional);
  // A recording also keeps the WGSL, which the Hylo shader compiler reads.
  const saveModules =
    mode === "record"
      ? (await import("../blitz-dom/record-shaders.ts")).recordShaders()
      : undefined;
  const THREE = await import("three/webgpu");
  const renderer = new THREE.WebGPURenderer({
    canvas: host.canvas as unknown as HTMLCanvasElement,
    antialias: false,
  });
  await renderer.init();
  const errors: string[] = [];
  host.device!.onuncapturederror = (event) => errors.push(event.error.message);

  // Nothing here depends on the time, so every run draws the same image.
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x102030);
  const light = new THREE.DirectionalLight(0xffffff, 3);
  light.position.set(1, 2, 3);
  scene.add(light, new THREE.AmbientLight(0x404060));
  const checker = new THREE.DataTexture(
    Uint8Array.from({ length: 8 * 8 * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : ((i >> 2) + (i >> 5)) & 1 ? 230 : 40,
    ),
    8,
    8,
  );
  checker.needsUpdate = true;
  const meshes = [
    new THREE.Mesh(
      new THREE.SphereGeometry(0.7, 24, 16),
      new THREE.MeshPhysicalMaterial({ color: 0xcc3344, roughness: 0.35, clearcoat: 0.6 }),
    ),
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ map: checker })),
    new THREE.Mesh(
      new THREE.TorusGeometry(0.5, 0.2, 12, 32),
      new THREE.MeshStandardMaterial({ color: 0x33aa66, metalness: 0.5, roughness: 0.4 }),
    ),
  ];
  meshes.forEach((mesh, index) => {
    mesh.position.x = (index - 1) * 1.6;
    mesh.rotation.set(0.3, 0.5, 0.1);
    scene.add(mesh);
  });
  const camera = new THREE.PerspectiveCamera(60, 256 / 192, 0.1, 100);
  camera.position.z = 4;
  const target = new THREE.RenderTarget(256, 192);
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 256, 192);
  assert.deepEqual(errors, [], "uncaptured GPU errors");
  writeFileSync(
    option("out")!,
    new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
  );
  if (mode === "record") assert.ok(shaders!.save(), "the recording is saved");
  saveModules?.(directory);
  console.log(JSON.stringify(shaders?.counts() ?? {}));
  process.exit(0);
}

const work = join(reportDirectory, "shader-cache-proof");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

function run(mode: string, directory: string): { pixels: Buffer; counts: ShaderCounts } {
  const out = join(work, "pixels.raw");
  const result = spawnSync(
    process.execPath,
    [import.meta.path, `--mode=${mode}`, `--dir=${directory}`, `--out=${out}`],
    { encoding: "utf8", timeout: 120_000 },
  );
  assert.equal(result.status, 0, `${mode} run failed:\n${result.stderr}`);
  return {
    pixels: readFileSync(out),
    counts: JSON.parse(result.stdout.trim().split("\n").at(-1)!),
  };
}

const plain = run("plain", work).pixels;
assert.ok(new Set(plain).size > 16, "the scene is drawn");
assert.ok(run("plain", work).pixels.equals(plain), "two plain runs draw the same pixels");

const capture = join(work, "capture");
const recorded = run("record", capture);
assert.ok(recorded.pixels.equals(plain), "recording does not change the pixels");
const packed = join(work, "shaders");
const summary = packShaders(capture, packed);
assert.ok(summary.precompiledPipelines >= 3 && summary.libraries >= 3, "pipelines were recorded");
const manifest = JSON.parse(readFileSync(join(packed, "manifest.json"), "utf8")) as ShaderManifest;

const used = run("use", packed);
assert.ok(used.pixels.equals(plain), "precompiled shaders draw the same pixels");
assert.deepEqual(
  [used.counts.pipelinesCompiled, used.counts.librariesCompiled, used.counts.rejected],
  [0, 0, 0],
  "nothing compiled the usual way: " + JSON.stringify(used.counts),
);
assert.equal(used.counts.pipelinesFromArchive, recorded.counts.pipelinesCompiled);
assert.equal(used.counts.librariesLoaded, recorded.counts.librariesCompiled);
console.log("precompiled:", JSON.stringify(used.counts));

/** Run with a changed copy of the packed shaders. */
function damaged(name: string, change: (folder: string) => void, note: RegExp) {
  const folder = join(work, name);
  cpSync(packed, folder, { recursive: true });
  change(folder);
  const { pixels, counts } = run("use", folder);
  assert.ok(pixels.equals(plain), `${name}: the pixels are the same`);
  assert.ok(counts.rejected > 0, `${name}: an artifact is rejected`);
  assert.match(counts.note, note, name);
  console.log(
    `${name}: rejected ${counts.rejected}, compiled ${counts.pipelinesCompiled} pipelines`,
  );
  return counts;
}
const rewrite = (folder: string, change: (manifest: ShaderManifest) => void) => {
  const copy = structuredClone(manifest);
  change(copy);
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(copy));
};
const archive = manifest.archives[0]!.file;
const source = manifest.libraries[0]!.msl!.file;
const flip = (file: string) => {
  const bytes = readFileSync(file);
  bytes[bytes.length >> 1]! ^= 0xff;
  writeFileSync(file, bytes);
};

let counts = damaged(
  "corrupt-archive",
  (folder) => flip(join(folder, archive)),
  /does not match its hash/,
);
assert.equal(counts.pipelinesFromArchive, 0);
assert.equal(counts.pipelinesCompiled, recorded.counts.pipelinesCompiled);
assert.equal(counts.librariesCompiled, 0, "the libraries are still prepared");

counts = damaged("missing-archive", (folder) => rmSync(join(folder, archive)), /missing/);
assert.equal(counts.pipelinesFromArchive, 0);

counts = damaged(
  "corrupt-source",
  (folder) => flip(join(folder, source)),
  /does not match its hash/,
);
assert.ok(counts.librariesCompiled > 0, "the damaged source compiles as usual");

damaged("missing-source", (folder) => rmSync(join(folder, source)), /missing/);

// A source that passes its hash but is not the one of its key is not used.
const crypto = await import("node:crypto");
damaged(
  "wrong-source",
  (folder) => {
    const text = readFileSync(join(folder, source), "utf8") + "\n// changed\n";
    writeFileSync(join(folder, source), text);
    rewrite(folder, (copy) => {
      copy.libraries[0]!.msl!.sha256 = crypto.createHash("sha256").update(text).digest("hex");
    });
  },
  /does not match its key/,
);

// An archive that passes its hash but that Metal cannot read.
counts = damaged(
  "invalid-archive",
  (folder) => {
    const bytes = Buffer.from("not a Metal archive");
    writeFileSync(join(folder, archive), bytes);
    rewrite(folder, (copy) => {
      copy.archives[0]!.sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    });
  },
  /metalarchive/,
);
assert.equal(counts.pipelinesFromArchive, 0);

// A .metallib that Metal cannot read gives way to the source of the same entry.
counts = damaged(
  "invalid-metallib",
  (folder) => {
    const bytes = Buffer.from("not a Metal library");
    writeFileSync(join(folder, "bad.metallib"), bytes);
    rewrite(folder, (copy) => {
      copy.libraries[0]!.metallib = {
        file: "bad.metallib",
        sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      };
    });
  },
  /bad\.metallib/,
);
assert.equal(counts.librariesCompiled, 0, "the source of the entry is prepared instead");

counts = damaged(
  "other-system",
  (folder) => rewrite(folder, (copy) => void (copy.os = "0A000")),
  /archive built for/,
);
assert.equal(counts.pipelinesFromArchive, 0);
assert.equal(counts.librariesCompiled, 0, "the libraries are still prepared on another system");

counts = damaged(
  "no-manifest",
  (folder) => rmSync(join(folder, "manifest.json")),
  /manifest.json: missing/,
);
assert.deepEqual([counts.pipelinesFromArchive, counts.librariesLoaded], [0, 0]);

damaged(
  "bad-manifest",
  (folder) => writeFileSync(join(folder, "manifest.json"), "{"),
  /not a version 1/,
);

console.log("shader cache proof passed");

// The Hylo shader compiler's libraries in place of naga's. Each one was
// compared with naga's on the GPU first, and only those that match are written.
const { verifyCapture, writeReplacements } = await import("../../../native/shader/wgsl/verify.ts");
const verdicts = verifyCapture(capture);
const replaced = join(work, "hylo");
cpSync(packed, replaced, { recursive: true });
const libraries = writeReplacements(verdicts, replaced);
assert.ok(libraries >= 2, `the compiler handles this scene: ${libraries} libraries`);
const hylo = run("use", replaced);
assert.ok(hylo.pixels.equals(plain), "the Hylo compiler's shaders draw the same pixels");
assert.equal(hylo.counts.librariesHylo, libraries, JSON.stringify(hylo.counts));
assert.equal(hylo.counts.rejected, 0, hylo.counts.note);
console.log(
  `hylo: ${libraries} of ${verdicts.length} fragment libraries, ${hylo.counts.pipelinesCompiled} pipelines compiled`,
);
for (const verdict of verdicts)
  if (!verdict.passed)
    console.log(
      `  kept on naga: ${verdict.pipelines[0]}: ${
        verdict.refused ??
        verdict.error ??
        `${verdict.differingValues} values differ, by at most ${verdict.worstDifference}`
      }`,
    );

// Recording again with those libraries puts their pipelines in the archive.
const second = join(work, "capture-hylo");
mkdirSync(second);
writeReplacements(verdicts, second);
const rerecorded = run("record", second);
assert.ok(rerecorded.pixels.equals(plain), "recording with Hylo libraries draws the same pixels");
assert.equal(rerecorded.counts.librariesHylo > 0, true, JSON.stringify(rerecorded.counts));
const repacked = join(work, "shaders-hylo");
packShaders(second, repacked);
writeReplacements(verdicts, repacked);
const final = run("use", repacked);
assert.ok(final.pixels.equals(plain), "archived Hylo pipelines draw the same pixels");
assert.deepEqual(
  [final.counts.pipelinesCompiled, final.counts.librariesCompiled, final.counts.rejected],
  [0, 0, 0],
  "nothing compiled the usual way: " + JSON.stringify(final.counts),
);
assert.equal(final.counts.librariesHylo, libraries);
console.log("hylo, archived:", JSON.stringify(final.counts));

/** Run with a changed copy of the Hylo libraries. Each must fall back to naga's source. */
function damagedHylo(name: string, change: (folder: string) => void, note: RegExp) {
  const folder = join(work, name);
  cpSync(repacked, folder, { recursive: true });
  change(folder);
  const result = run("use", folder);
  assert.ok(result.pixels.equals(plain), `${name}: the pixels are the same`);
  assert.ok(result.counts.rejected > 0, `${name}: a library is rejected`);
  assert.match(result.counts.note, note, name);
  assert.ok(result.counts.librariesHylo < libraries, `${name}: the library is not used`);
  console.log(`${name}: rejected ${result.counts.rejected}, hylo ${result.counts.librariesHylo}`);
}
interface Replacements {
  libraries: { key: string; entry: string; file: string; sha256: string }[];
}
const listed = JSON.parse(readFileSync(join(repacked, "hylo.json"), "utf8")) as Replacements;
const relist = (folder: string, change: (list: Replacements) => void) => {
  const copy = structuredClone(listed);
  change(copy);
  writeFileSync(join(folder, "hylo.json"), JSON.stringify({ version: 1, ...copy }));
};
const first = listed.libraries[0]!;
damagedHylo("hylo-corrupt", (folder) => flip(join(folder, first.file)), /does not match its hash/);
damagedHylo("hylo-missing", (folder) => rmSync(join(folder, first.file)), /missing/);
// A source that passes its hash but does not compile, or has another entry point.
damagedHylo(
  "hylo-invalid",
  (folder) => {
    const text = "this is not Metal";
    writeFileSync(join(folder, first.file), text);
    relist(folder, (list) => {
      list.libraries[0]!.sha256 = crypto.createHash("sha256").update(text).digest("hex");
    });
  },
  /did not compile/,
);
damagedHylo(
  "hylo-wrong-entry",
  (folder) => relist(folder, (list) => void (list.libraries[0]!.entry = "other")),
  /did not compile/,
);
damagedHylo(
  "hylo-bad-list",
  (folder) => writeFileSync(join(folder, "hylo.json"), JSON.stringify({ version: 2 })),
  /not a version 1 list/,
);
rmSync(work, { recursive: true, force: true });
console.log("Hylo shader compiler libraries passed.");
