import type { NativeDevice, NativeTexture } from "./wgpu-bun";

export interface IPixelData {
  readonly pixels: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
}

export function readTexture(device: NativeDevice, texture: NativeTexture): Promise<IPixelData>;
export function encodePng(
  pixels: Uint8Array,
  width: number,
  height: number,
  options?: { format?: GPUTextureFormat | "rgba" | "bgra" },
): Uint8Array;
