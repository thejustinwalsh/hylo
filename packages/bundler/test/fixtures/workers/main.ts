// Starts a worker in every way that a page can, and prints one line for each.
// verify-workers.ts compares the lines of Chrome, the app and the dev host.
import Asked from "./module.ts?worker";
import Inline from "./inline.ts?worker&inline";
import { progress } from "./shared.ts";

const blob = (code: string) => URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
const module = () => new Worker(new URL("./module.ts", import.meta.url), { type: "module" });
const nextOf = (target: Worker | MessagePort) =>
  new Promise<MessageEvent>((done) => {
    target.onmessage = done;
  });
const errorOf = (worker: Worker) =>
  new Promise<string>((done) => {
    worker.onerror = (event) => {
      event.preventDefault();
      done(event.message);
    };
  });

/** Send 20 and a map. The worker answers with twice the number and the size. */
async function ask(worker: Worker): Promise<unknown> {
  const answer = nextOf(worker);
  worker.postMessage([20, new Map([[1, 2]])]);
  const { data } = await answer;
  worker.terminate();
  return data;
}
const doubles = `self.onmessage = ({ data }) => self.postMessage([data[0] * 2, data[1].size]);`;

let gpu: Promise<GPUDevice> | undefined;
/** The bytes that a texture gets from an image. Both Chrome and an app have WebGPU for that. */
async function bytesOf(source: ImageBitmap | ImageData): Promise<number[]> {
  // The headless Hermes comparison has no GPU. Check the transferred pixels
  // through a real offscreen surface in that case.
  if (!navigator.gpu) {
    const { width, height } = source;
    const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
    if (source instanceof ImageData) ctx.putImageData(source, 0, 0);
    else ctx.drawImage(source, 0, 0);
    return [...ctx.getImageData(0, 0, width, height).data];
  }
  const device = await (gpu ??= navigator.gpu
    .requestAdapter()
    .then((adapter) => adapter!.requestDevice()));
  const size = [source.width, source.height];
  const texture = device.createTexture({ size, format: "rgba8unorm", usage: 0x17 });
  device.queue.copyExternalImageToTexture({ source }, { texture }, size);
  const buffer = device.createBuffer({ size: 256 * source.height, usage: 9 });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: 256 }, size);
  device.queue.submit([encoder.finish()]);
  await buffer.mapAsync(1);
  const all = new Uint8Array(buffer.getMappedRange());
  return Array.from({ length: source.height }, (_, y) => [
    ...all.subarray(y * 256, y * 256 + source.width * 4),
  ]).flat();
}
/** Two by two: red, green, blue, and white. */
const square = () =>
  new ImageData(
    new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]),
    2,
  );

const cases: Record<string, () => Promise<unknown>> = {
  "new URL": () => ask(module()),
  "?worker": () => ask(new Asked()),
  "?worker&inline": () => ask(new Inline()),
  classic: () => ask(new Worker(new URL("./classic.js", import.meta.url))),
  "a public file": () => ask(new Worker("/public.js")),
  nested: () => ask(new Worker(new URL("./nested.ts", import.meta.url), { type: "module" })),
  "a Blob": () => ask(new Worker(blob(doubles))),
  "a Blob as a module": () =>
    ask(new Worker(blob(`const own = 1;\n${doubles}`), { type: "module" })),
  "a data URL": () => ask(new Worker("data:text/javascript," + encodeURIComponent(doubles))),
  importScripts: () => {
    const script = blob("var factor = 2;");
    return ask(
      new Worker(
        blob(`importScripts(${JSON.stringify(script)});
self.onmessage = ({ data }) => self.postMessage([data[0] * factor, data[1].size]);`),
      ),
    );
  },
  scope: async () => {
    const worker = new Asked({ name: "a name" });
    const answer = nextOf(worker);
    worker.postMessage("scope");
    return (await answer).data;
  },
  // three.js's FileLoader makes these, in the page and in workers.
  "progress events": async () => {
    const worker = module();
    const answer = nextOf(worker);
    worker.postMessage("progress");
    return [progress(), (await answer).data];
  },
  "an asset": async () => {
    const worker = module();
    const answer = nextOf(worker);
    worker.postMessage("asset");
    return (await answer).data;
  },
  "a transferred buffer": async () => {
    const worker = module();
    const answer = nextOf(worker);
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    worker.postMessage(buffer, [buffer]);
    return [buffer.byteLength, ...new Uint8Array((await answer).data)];
  },
  "a transferred port": async () => {
    const worker = module();
    const { port1, port2 } = new MessageChannel();
    worker.postMessage(port2, [port2]);
    const answer = nextOf(port1);
    port1.postMessage("hello");
    const { data } = await answer;
    port1.close();
    return data;
  },
  "OffscreenCanvas in a worker": async () => {
    const worker = module();
    const first = new OffscreenCanvas(2, 2);
    const canvas = structuredClone(first, { transfer: [first] });
    const answer = nextOf(worker);
    worker.postMessage({ canvas, same: canvas, data: square() }, [canvas]);
    const {
      data: { image, cleared, same },
    } = await answer;
    worker.terminate();
    const target = new OffscreenCanvas(2, 2);
    const presenter = target.getContext("bitmaprenderer")!;
    presenter.transferFromImageBitmap(image);
    const output = target.transferToImageBitmap();
    const copy = new OffscreenCanvas(2, 2);
    const ctx = copy.getContext("2d")!;
    ctx.drawImage(output, 0, 0);
    const snapshot = await createImageBitmap(copy, { imageOrientation: "flipY" });
    copy.width = 2;
    ctx.drawImage(snapshot, 0, 0);
    return [
      first.width,
      canvas.width,
      same,
      cleared,
      image.width,
      output.width,
      target.getContext("2d") === null,
      ...ctx.getImageData(0, 0, 2, 2).data,
    ];
  },
  "OffscreenCanvas transfer errors": async () => {
    const taken = new OffscreenCanvas(1, 1);
    const moved = structuredClone(taken, { transfer: [taken] });
    const good = new OffscreenCanvas(2, 2);
    moved.getContext("2d");
    const errors = [];
    for (const transfer of [[], [good, good], [taken], [moved]]) {
      try {
        structuredClone(transfer[0] ?? good, { transfer });
      } catch (error) {
        errors.push((error as Error).name, good.width);
      }
    }
    return errors;
  },
  "images from a worker": async () => {
    const worker = module();
    const answer = nextOf(worker);
    worker.postMessage("images");
    const { data } = await answer;
    const { file, part, list } = data;
    const after = nextOf(worker);
    worker.postMessage("sizes");
    return [
      [file, part, list[0]].map((image) => image instanceof ImageBitmap),
      file === list[0],
      await bytesOf(file),
      await bytesOf(part),
      data.data instanceof ImageData,
      await bytesOf(data.data),
      (await after).data,
    ];
  },
  "an ImageBitmap there and back": async () => {
    const worker = module();
    const bitmap = await createImageBitmap(square());
    const same = await createImageBitmap(bitmap);
    const sizes = [];
    for (const transfer of [[], [bitmap]]) {
      const answer = nextOf(worker);
      worker.postMessage(new Map([["echo", { bitmap }]]), transfer);
      const { data } = await answer;
      sizes.push([bitmap.width, data.width, ...(await bytesOf(data))]);
    }
    return [sizes, same.width, await bytesOf(same)];
  },
  "an ImageBitmap through a port, and cloned": async () => {
    const { port1, port2 } = new MessageChannel();
    const first = await createImageBitmap(square());
    const answer = nextOf(port2);
    port1.postMessage([first], [first]);
    const [got] = (await answer).data;
    port1.close();
    const copy = structuredClone({ got });
    const moved = structuredClone(got, { transfer: [got] });
    return [first.width, got.width, await bytesOf(copy.got), await bytesOf(moved)];
  },
  "an ImageBitmap that is closed": async () => {
    const bitmap = await createImageBitmap(square());
    bitmap.close();
    const buffer = new ArrayBuffer(8);
    const results = [];
    for (const transfer of [[buffer], [buffer, bitmap]])
      try {
        module().postMessage(bitmap, transfer);
      } catch (error) {
        results.push((error as Error).name, buffer.byteLength);
      }
    return results;
  },
  "shared memory": async () => {
    const worker = module();
    const words = new Int32Array(new SharedArrayBuffer(8));
    const answer = nextOf(worker);
    worker.postMessage(words);
    while (Atomics.load(words, 0) === 0) await new Promise((next) => setTimeout(next, 1));
    Atomics.store(words, 1, 7);
    Atomics.notify(words, 1);
    return (await answer).data;
  },
  "an error, and life after it": async () => {
    const worker = module();
    const error = errorOf(worker);
    worker.postMessage("throw");
    return [await error, await ask(worker)];
  },
  "an error as it starts": () =>
    errorOf(new Worker(new URL("./fails.ts", import.meta.url), { type: "module" })),
  "a value that cannot be cloned": async () => {
    try {
      module().postMessage(() => {});
    } catch (error) {
      return [(error as Error).name, error instanceof DOMException];
    }
  },
  close: async () => {
    const worker = module();
    const got: unknown[] = [];
    worker.onmessage = ({ data }) => got.push(data);
    worker.postMessage("close");
    worker.postMessage("too late");
    await new Promise((next) => setTimeout(next, 200));
    return got;
  },
  "terminate an endless loop": async () => {
    const worker = module();
    const answer = nextOf(worker);
    worker.postMessage("spin");
    const { data } = await answer;
    worker.terminate();
    return data;
  },
};

for (const [name, run] of Object.entries(cases)) {
  const timeout = new Promise((done) => setTimeout(done, 3000, "no answer"));
  const result = await Promise.race([run(), timeout]).catch((error) => String(error));
  console.log(`worker: ${name}: ${JSON.stringify(result)}`);
}
console.log("worker: end");
