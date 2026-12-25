// The other side of stress.ts.
let flood = 0;
self.onmessage = ({ data }: MessageEvent) => {
  if (data === "spin") {
    postMessage("spinning");
    for (;;);
  } else if (data?.flood !== undefined) flood = data.flood;
  else postMessage(data);
};
// Sends many messages, each with a little work for the page.
setInterval(() => {
  for (let index = 0; index < flood; index++) postMessage({ flood: index });
}, 1);
postMessage("ready");
export {};
