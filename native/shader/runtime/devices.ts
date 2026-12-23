// M8 — native device adapters: the concrete `PrecompiledDevice` implementations that turn a
// resolved artifact into a real GPU shader module. This is the "bind to a live device" code;
// the real device object is injected at integration (a native wgpu/Dawn/D3D12 binding), and
// these adapters call its actual API. They are unit-tested against a fake recording device —
// the adapter proves the call shape; the hardware is the integration step.
//
// Three genuine binding cases (matching the fan-out formats that are real binaries or source):
//   • SPIR-V  (target vulkan)  → createShaderModule({ code: Uint32Array }) — wgpu/Dawn/Vulkan.
//                                The portable-binary win: no driver source compile at all.
//   • DXIL    (target directx) → a D3D12 shader bytecode blob — Windows, signed DXIL.
//                                Also a binary win (the HLSL→DXIL compile happened offline).
//   • source  (gl/metal)       → still driver-compiled, but from precompiled GLSL/MSL — the
//                                win is skipping TSL codegen, not the driver compile.
import type { PrecompiledDevice } from "./intercept.ts";
import type { ShaderTarget } from "../fanout.ts";

/** Reinterpret SPIR-V bytes as 32-bit words (copying only if the view isn't word-aligned). */
export function spirvWords(bytes: Uint8Array): Uint32Array {
  if (bytes.byteLength % 4 !== 0) throw new Error(`SPIR-V not 4-byte aligned (${bytes.byteLength} bytes)`);
  if (bytes.byteOffset % 4 === 0) return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const copy = bytes.slice();
  return new Uint32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

/** WebGPU/Vulkan SPIR-V API: the native `createShaderModule` that accepts SPIR-V words. */
export interface SpirvModuleApi {
  createShaderModule(descriptor: { code: Uint32Array; label?: string }): unknown;
}
/** Bind SPIR-V (target `vulkan`) as a GPU shader module — wgpu/Dawn/Vulkan native. */
export function spirvModuleDevice(api: SpirvModuleApi): PrecompiledDevice {
  return {
    createPrecompiledModule(bytes, target, label) {
      if (target !== "vulkan") throw new Error(`spirvModuleDevice binds SPIR-V (target 'vulkan'), got '${target}'`);
      return api.createShaderModule({ code: spirvWords(bytes), label });
    },
  };
}

/** D3D12 API: load a DXIL bytecode blob (the offline-compiled, signed shader). */
export interface DxilModuleApi {
  createShaderBytecode(dxil: Uint8Array, label?: string): unknown;
}
/** Bind DXIL (target `directx`) as D3D12 shader bytecode — Windows leg. */
export function dxilModuleDevice(api: DxilModuleApi): PrecompiledDevice {
  return {
    createPrecompiledModule(bytes, target, label) {
      if (target !== "directx") throw new Error(`dxilModuleDevice binds DXIL (target 'directx'), got '${target}'`);
      return api.createShaderBytecode(bytes, label);
    },
  };
}

/** Source-compiling API (GL/Metal): compile precompiled GLSL/MSL — skips TSL codegen only. */
export interface SourceModuleApi {
  compileSource(source: string, target: ShaderTarget, label?: string): unknown;
}
/** Bind GLSL/MSL source (target `opengl`/`metal`) — still driver-compiled, codegen skipped. */
export function sourceModuleDevice(api: SourceModuleApi): PrecompiledDevice {
  const decoder = new TextDecoder();
  return {
    createPrecompiledModule(bytes, target, label) {
      if (target !== "opengl" && target !== "metal") {
        throw new Error(`sourceModuleDevice binds source (target 'opengl'/'metal'), got '${target}'`);
      }
      return api.compileSource(decoder.decode(bytes), target, label);
    },
  };
}

/**
 * Route each target to the right adapter — the single `PrecompiledDevice` a renderer hands the
 * interceptor. Supply only the adapters for the platforms this build runs on; binding a target
 * with no adapter throws (loud, never a silent wrong bind).
 */
export function compositeDevice(adapters: Partial<Record<ShaderTarget, PrecompiledDevice>>): PrecompiledDevice {
  return {
    createPrecompiledModule(bytes, target, label) {
      const adapter = adapters[target];
      if (!adapter) throw new Error(`no device adapter registered for target '${target}'`);
      return adapter.createPrecompiledModule(bytes, target, label);
    },
  };
}
