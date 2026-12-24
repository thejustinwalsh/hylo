import * as binding from "wgpu-bun";
import * as images from "wgpu-bun/image";

// wgpu-bun declares its factory as the standard browser GPU type. This optional
// host uses the additional native methods on the pinned implementation.
export const { create, globals } = binding as unknown as typeof import("./types/wgpu-bun");
export const { readTexture, encodePng } =
  images as unknown as typeof import("./types/wgpu-bun-image");
export type { IPixelData } from "./types/wgpu-bun-image";
