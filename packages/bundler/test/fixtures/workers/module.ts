import { progress, twice } from "./shared.ts";
import data from "./data.bin?url";

self.onmessage = ({ data: message }: MessageEvent) => {
  if (message instanceof MessagePort)
    message.onmessage = (event) => message.postMessage(event.data + " from the worker");
  else if (message instanceof ArrayBuffer) {
    new Uint8Array(message).reverse();
    self.postMessage(message, [message]);
  } else if (message instanceof Int32Array) {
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
