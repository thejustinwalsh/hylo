import { twice } from "./shared.ts";
self.onmessage = ({ data }: MessageEvent) => self.postMessage([twice(data[0]), data[1].size]);
