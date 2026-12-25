const inner = new Worker(new URL("./module.ts", import.meta.url), { type: "module" });
inner.onmessage = ({ data }) => self.postMessage(data);
self.onmessage = ({ data }: MessageEvent) => inner.postMessage(data);
