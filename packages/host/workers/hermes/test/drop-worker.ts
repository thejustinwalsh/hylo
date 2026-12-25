self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => postMessage(data.byteLength);
postMessage("ready");
export {};
