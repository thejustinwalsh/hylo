// Narrow prototype boundary for the pinned wgpu-bun 29.1.0 runtime.
// Its exported TypeScript source uses a WebGPU-shaped create() return type,
// although the runtime exposes extra native handle and lifetime methods.
// These declarations check our adapter without compiling the dependency's
// internal source against a newer Bun FFI declaration set.
import type { Pointer } from "bun:ffi";

export interface NativeGpu {
  readonly instance: Pointer;
  requestAdapter(
    options?: GPURequestAdapterOptions & { backendType?: string },
  ): Promise<NativeAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
  processEvents(): void;
  destroy(): void;
}

export interface NativeAdapter {
  readonly info?: { readonly type?: string; readonly description?: string; readonly device?: string };
  requestDevice(descriptor?: GPUDeviceDescriptor): Promise<NativeDevice>;
  release(): void;
}

export interface NativeDevice {
  readonly handle: Pointer;
  readonly queue: { onSubmittedWorkDone(): Promise<void> };
  readonly lost: Promise<{ reason: string; message: string }>;
  onuncapturederror: ((event: { error: { message: string } }) => void) | null;
  destroy(): void;
}

export interface NativeTextureView {
  readonly handle: Pointer;
  release(): void;
}

export interface NativeTexture {
  readonly handle: Pointer;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  createView(descriptor?: GPUTextureViewDescriptor): NativeTextureView;
  release(): void;
  destroy(): void;
}

export function create(options?: string[]): NativeGpu;

export const globals: Record<string, unknown> & {
  readonly GPUAdapter: new (handle: Pointer, gpu: NativeGpu) => NativeAdapter;
  readonly GPUDevice: abstract new (...args: never[]) => NativeDevice;
  readonly GPUTexture: new (handle: Pointer, label?: string) => NativeTexture;
  readonly GPUTextureView: abstract new (...args: never[]) => NativeTextureView;
  readonly GPUTextureUsage: {
    readonly RENDER_ATTACHMENT: number;
    readonly COPY_SRC: number;
    readonly TEXTURE_BINDING: number;
  };
};
