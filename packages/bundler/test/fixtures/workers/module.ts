import { progress, twice } from "./shared.ts";
import data from "./data.bin?url";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
let sent: ImageBitmap[] = [];
/** An image in a file, a part of another that is upside down, and an ImageData. */
async function sendImages(): Promise<void> {
  const bytes = Uint8Array.from(atob(png), (letter) => letter.charCodeAt(0));
  const file = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const data = new ImageData(
    new Uint8ClampedArray(16).map((_, index) => index * 10 + 105),
    2,
  );
  data.data.set([255, 255, 255, 255]);
  for (let alpha = 3; alpha < 16; alpha += 4) data.data[alpha] = 255;
  const part = await createImageBitmap(data, 0, 0, 1, 2, { imageOrientation: "flipY" });
  sent = [file, part];
  self.postMessage({ file, part, list: [file], data }, sent);
}

self.onmessage = ({ data: message }: MessageEvent) => {
  if (message?.canvas instanceof OffscreenCanvas) {
    const { canvas, data } = message;
    const ctx = canvas.getContext("2d");
    ctx.putImageData(data, 0, 0);
    ctx.fillStyle = "#ffaa11";
    ctx.fillRect(0, 0, 1, 1);
    ctx.clearRect(1, 1, 1, 1);
    const image = canvas.transferToImageBitmap();
    const cleared = ctx.getImageData(0, 0, 2, 2).data.every((byte: number) => !byte);
    self.postMessage({ image, cleared, same: canvas === message.same }, [image]);
  } else if (message instanceof MessagePort)
    message.onmessage = (event) => message.postMessage(event.data + " from the worker");
  else if (message instanceof ArrayBuffer) {
    new Uint8Array(message).reverse();
    self.postMessage(message, [message]);
  } else if (message instanceof Map && message.has("echo")) {
    const { bitmap } = message.get("echo");
    self.postMessage(bitmap, [bitmap]);
  } else if (message === "images") void sendImages();
  else if (message === "sizes") self.postMessage(sent.map(({ width }) => width));
  else if (message instanceof Int32Array) {
    Atomics.store(message, 0, 1);
    const woken = Atomics.wait(message, 1, 0, 2000);
    self.postMessage([woken === "timed-out" ? woken : "woken", message[1]]);
  } else if (message === "scope")
    self.postMessage({
      name: self.name,
      file: /^\/(?:.*\/)?module[^/]*$/.test(self.location.pathname),
      scope: self instanceof DedicatedWorkerGlobalScope,
      importScripts: typeof importScripts,
      document: typeof document,
      window: typeof window,
    });
  else if (message === "progress") self.postMessage(progress());
  else if (message === "asset") {
    void fetch(data)
      .then((response) => response.text())
      .then((text) => self.postMessage(text));
  } else if (message === "throw") throw new RangeError("late");
  else if (message === "close") {
    self.postMessage("before");
    self.close();
    self.postMessage("after");
  } else if (message === "spin") {
    self.postMessage("spinning");
    for (;;);
  } else self.postMessage([twice(message[0]), message[1].size]);
};
