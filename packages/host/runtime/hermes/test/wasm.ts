// WebAssembly as games use it: three.js's Draco and Basis decoders with the JavaScript of
// three.js, and the Rapier physics engine. Every line without "ms" must be the same in Bun.
// wasm.sh runs it.
// @ts-ignore three.js has no types for it.
import Draco from "three/examples/jsm/libs/draco/draco_wasm_wrapper.js";
// @ts-ignore
import Basis from "three/examples/jsm/libs/basis/basis_transcoder.js";
// @ts-ignore
import RAPIER from "@dimforge/rapier3d-compat";

const files = (globalThis as unknown as { testFiles: string }).testFiles;
const load = async (name: string) =>
  new Uint8Array(await (await fetch(`${files}/${name}`)).arrayBuffer());
/** FNV-1a. */
const hash = (bytes: ArrayBufferView) => {
  let h = 0x811c9dc5;
  for (const byte of new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    h = Math.imul(h ^ byte, 0x01000193);
  return (h >>> 0).toString(16);
};
const time = async <T>(name: string, runs: number, work: () => T | Promise<T>): Promise<T> => {
  const times: number[] = [];
  let result!: T;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    result = await work();
    times.push(performance.now() - start);
  }
  const first = times[0]!;
  times.sort((a, b) => a - b);
  const middle = times[runs >> 1]!;
  console.log(`${name}: first ${first.toFixed(2)} ms, median ${middle.toFixed(2)} ms`);
  return result;
};
const part = async (name: string, work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    console.log(`FAILED ${name}: ${(error as Error)?.stack ?? error}`);
  }
};

// (func (export "sum") (param i32) (result i32)): adds i * 31 ^ sum in a loop.
const loop = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 115, 117, 109,
  0, 0, 10, 39, 1, 37, 1, 2, 127, 3, 64, 32, 2, 65, 31, 108, 32, 1, 115, 32, 1, 65, 3, 118, 106, 33,
  2, 32, 1, 65, 1, 106, 34, 1, 32, 0, 73, 13, 0, 11, 32, 2, 11,
]);
await part("loop", async () => {
  const { instance } = await WebAssembly.instantiate(loop);
  const sum = instance.exports.sum as (n: number) => number;
  const js = (n: number) => {
    let i = 0;
    let total = 0;
    do {
      total = (((Math.imul(total, 31) ^ i) | 0) + (i >>> 3)) | 0;
      i = (i + 1) | 0;
    } while (i >>> 0 < n >>> 0);
    return total;
  };
  console.log("loop", await time("loop of 10 million, wasm", 5, () => sum(10_000_000)));
  console.log("loop", await time("loop of 10 million, JavaScript", 5, () => js(10_000_000)));
});

await part("draco", async () => {
  const wasmBinary = await load("draco_decoder.wasm");
  const mesh = await load("mesh.drc");
  const draco = await time("draco start", 1, () => Draco({ wasmBinary: wasmBinary.buffer }));
  const decode = () => {
    const decoder = new draco.Decoder();
    const buffer = new draco.DecoderBuffer();
    buffer.Init(new Int8Array(mesh.buffer), mesh.length);
    const geometry = new draco.Mesh();
    const status = decoder.DecodeBufferToMesh(buffer, geometry);
    if (!status.ok()) throw new Error(status.error_msg());
    const attribute = decoder.GetAttributeByUniqueId(geometry, 0);
    const values = geometry.num_points() * 3;
    const bytes = values * 4;
    const at = draco._malloc(bytes);
    decoder.GetAttributeDataArrayForAllPoints(geometry, attribute, draco.DT_FLOAT32, bytes, at);
    const positions = new Float32Array(draco.HEAPF32.buffer, at, values).slice();
    draco._free(at);
    const faces = geometry.num_faces();
    for (const each of [geometry, buffer, decoder]) draco.destroy(each);
    return { faces, positions };
  };
  const { faces, positions } = await time("draco decode", 15, decode);
  console.log(`draco: ${positions.length / 3} points, ${faces} faces, ${hash(positions)}`);
});

await part("basis", async () => {
  const wasmBinary = await load("basis_transcoder.wasm");
  const basis = await time("basis start", 1, () => Basis({ wasmBinary: wasmBinary.buffer }));
  basis.initializeBasis();
  // The numbers of three.js's KTX2Loader: ASTC 4x4, BC7, ETC2 and RGBA32.
  for (const name of ["2d_etc1s", "2d_uastc"])
    for (const format of [10, 6, 1, 13]) {
      const bytes = await load(`${name}.ktx2`);
      const pixels = await time(`basis ${name} ${format}`, 15, () => {
        const file = new basis.KTX2File(bytes);
        if (!file.isValid() || !file.startTranscoding()) throw new Error("not a KTX2 file");
        const out = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, format));
        if (!file.transcodeImage(out, 0, 0, 0, format, 0, -1, -1)) throw new Error("no image");
        file.close();
        file.delete();
        return out;
      });
      console.log(`basis: ${name} ${format}, ${pixels.length} bytes, ${hash(pixels)}`);
    }
});

await part("rapier", async () => {
  await time("rapier start", 1, () => RAPIER.init());
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.1, 50));
  const bodies = [];
  for (let i = 0; i < 500; i++) {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(
        (i % 5) * 1.05 + (i % 7) * 0.01,
        1 + Math.floor(i / 25) * 1.1,
        (Math.floor(i / 5) % 5) * 1.05,
      ),
    );
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), body);
    bodies.push(body);
  }
  for (const steps of [60, 60, 60]) await time(`rapier step, 500 boxes`, steps, () => world.step());
  const at = new Float32Array(bodies.length * 3);
  bodies.forEach((body, i) => {
    const { x, y, z } = body.translation();
    at.set([x, y, z], i * 3);
  });
  console.log(`rapier: ${hash(at)}, the last box at ${at.slice(-3).join(" ")}`);
});
console.log("wasm done");
