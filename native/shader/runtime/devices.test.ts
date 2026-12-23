// M8: native device adapters bind a resolved artifact via the platform's real API. Tested
// against fake recording devices — the adapter proves the call shape (SPIR-V as words, DXIL
// as a blob, source decoded to a string), the hardware is the integration step.
// Run: bun native/shader/runtime/devices.test.ts
import assert from "node:assert/strict";
import { compositeDevice, dxilModuleDevice, sourceModuleDevice, spirvModuleDevice, spirvWords } from "./devices.ts";

// --- SPIR-V (wgpu/Vulkan): bytes must reach the device as 32-bit words ---
const spv = new Uint8Array([3, 2, 35, 7, 0, 0, 1, 0]); // 2 words; SPIR-V magic in word 0
let seen: { code: Uint32Array; label?: string } | null = null;
const spirvDev = spirvModuleDevice({
  createShaderModule(d) {
    seen = d;
    return { kind: "spirv-module" };
  },
});
const mod = spirvDev.createPrecompiledModule(spv, "vulkan", "frag_grad");
assert.deepEqual(mod, { kind: "spirv-module" });
assert.ok(seen!.code instanceof Uint32Array, "SPIR-V handed to the device as Uint32Array words");
assert.equal(seen!.code.length, 2, "2 bytes-per-word: 8 bytes → 2 words");
assert.equal(seen!.code[0], 0x07230203, "word 0 is the SPIR-V magic (little-endian)");
assert.equal(seen!.label, "frag_grad");
// wrong target must throw, not silently mis-bind
assert.throws(() => spirvDev.createPrecompiledModule(spv, "directx", "x"), /SPIR-V/);

// word reinterpretation handles a non-word-aligned view (copies) without corrupting data
const padded = new Uint8Array(9);
padded.set(spv, 1);
const view = padded.subarray(1); // byteOffset 1 — not word-aligned
const words = spirvWords(view);
assert.equal(words[0], 0x07230203, "unaligned SPIR-V view still reads the right magic (via copy)");

// --- DXIL (D3D12): the blob is handed through verbatim ---
const dxil = new Uint8Array([0x44, 0x58, 0x42, 0x43, 9, 9]); // 'DXBC' container magic
let dxilSeen: Uint8Array | null = null;
const dxilDev = dxilModuleDevice({
  createShaderBytecode(b) {
    dxilSeen = b;
    return { kind: "dxil" };
  },
});
dxilDev.createPrecompiledModule(dxil, "directx", "ps");
assert.deepEqual(dxilSeen, dxil, "DXIL bytecode passed through unchanged");
assert.throws(() => dxilDev.createPrecompiledModule(dxil, "vulkan", "x"), /DXIL/);

// --- source (GL/Metal): bytes decode to the GLSL/MSL string ---
const glsl = "#version 450\nvoid main(){}\n";
let srcSeen: { source: string; target: string } | null = null;
const srcDev = sourceModuleDevice({
  compileSource(source, target) {
    srcSeen = { source, target };
    return { kind: "compiled" };
  },
});
srcDev.createPrecompiledModule(new TextEncoder().encode(glsl), "opengl", "frag");
assert.equal(srcSeen!.source, glsl, "source artifact decoded back to its GLSL text");
assert.equal(srcSeen!.target, "opengl");
assert.throws(() => srcDev.createPrecompiledModule(new Uint8Array(), "vulkan", "x"), /source/);

// --- compositeDevice routes by target; an unregistered target fails loud ---
const composite = compositeDevice({ vulkan: spirvDev, directx: dxilDev, opengl: srcDev });
assert.deepEqual(composite.createPrecompiledModule(spv, "vulkan", "a"), { kind: "spirv-module" });
assert.deepEqual(composite.createPrecompiledModule(dxil, "directx", "b"), { kind: "dxil" });
assert.throws(() => composite.createPrecompiledModule(spv, "metal", "c"), /no device adapter/);

console.log("M8 devices PASS: SPIR-V→words, DXIL→blob, source→string; composite routes by target, unregistered fails loud");
