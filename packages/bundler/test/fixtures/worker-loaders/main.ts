// three.js's loaders, which make their workers from text. verify-workers.ts adds the files.
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";

const sum = ({ buffer, byteOffset, byteLength }: ArrayBufferView) => {
  let hash = 0;
  for (const byte of new Uint8Array(buffer, byteOffset, byteLength))
    hash = (Math.imul(hash, 31) + byte) | 0;
  return hash;
};
const answer = <T>(work: Promise<T>) =>
  Promise.race([
    work,
    new Promise<never>((_, fail) => setTimeout(fail, 15_000, new Error("no answer"))),
  ]);
async function draco(type: string) {
  const loader = new DRACOLoader().setDecoderPath("/draco/").setDecoderConfig({ type });
  const { attributes, index } = await answer(loader.loadAsync("shape.drc"));
  loader.dispose();
  return [attributes.position!.count, index!.count, sum(attributes.position!.array)];
}
async function ktx2() {
  const loader = new KTX2Loader().setTranscoderPath("basis/");
  // What a desktop's GPU has. This page draws nothing.
  Object.assign(loader, { workerConfig: { dxtSupported: true, bptcSupported: true } });
  const { format, mipmaps } = await answer(loader.loadAsync("texture.ktx2"));
  loader.dispose();
  return [format, mipmaps!.length, sum(mipmaps![0]!.data as Uint8Array)];
}
const cases = {
  "Draco, WebAssembly": () => draco("wasm"),
  "Draco, JavaScript": () => draco("js"),
  ...((await fetch("texture.ktx2")).ok && { KTX2: ktx2 }),
};
for (const [name, run] of Object.entries(cases))
  console.log(`worker: ${name}: ${JSON.stringify(await run().catch(String))}`);
console.log("worker: end");
