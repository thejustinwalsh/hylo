// A worker for phone-page.ts: it counts with a timer, and is busy for as long as it is told.
declare const self: {
  postMessage(value: unknown): void;
  addEventListener(type: "message", listener: (event: { data: number }) => void): void;
};
let ticks = 0;
setInterval(() => self.postMessage({ ticks: ++ticks }), 100);
self.addEventListener("message", ({ data }) => {
  const from = performance.now();
  while (performance.now() - from < data);
  self.postMessage({ busy: data });
});
export {};
