// Thin bun:ffi wrapper over the hylo_mlir C-ABI shim (native/shader/src): serialize
// spirv-dialect MLIR text to a SPIR-V binary. Same dylib the M1 spike proved out.
import { dlopen, FFIType, ptr, toArrayBuffer, CString, type Pointer } from "bun:ffi";

const DYLIB = process.env.HYLO_MLIR_DYLIB ?? `${import.meta.dir}/../build/libhylo_mlir.dylib`;

const { symbols: S } = dlopen(DYLIB, {
  hylo_mlir_context_create: { args: [], returns: FFIType.ptr },
  hylo_mlir_context_destroy: { args: [FFIType.ptr], returns: FFIType.void },
  hylo_mlir_serialize_spirv_text: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  hylo_mlir_blob_data: { args: [FFIType.ptr], returns: FFIType.ptr },
  hylo_mlir_blob_size: { args: [FFIType.ptr], returns: FFIType.u64 },
  hylo_mlir_blob_free: { args: [FFIType.ptr], returns: FFIType.void },
});

let ctx: Pointer | null = null;
function context(): Pointer {
  if (!ctx) {
    ctx = S.hylo_mlir_context_create();
    if (!ctx) throw new Error("hylo_mlir_context_create failed");
  }
  return ctx;
}

/** Serialize spirv-dialect MLIR text to SPIR-V words (as bytes). Throws on failure. */
export function serializeSpirvText(text: string): Uint8Array {
  const c = context();
  const textBuf = Buffer.from(text + "\0", "utf8");
  const errOut = new BigUint64Array(1);
  const blob = S.hylo_mlir_serialize_spirv_text(c, ptr(textBuf), ptr(errOut));
  if (!blob) {
    const e = Number(errOut[0]);
    const detail = e ? new CString(e as Pointer).toString() : "(no detail)";
    throw new Error(`hylo_mlir_serialize_spirv_text failed: ${detail}`);
  }
  const size = Number(S.hylo_mlir_blob_size(blob as Pointer));
  const dataPtr = S.hylo_mlir_blob_data(blob as Pointer);
  const bytes = new Uint8Array(toArrayBuffer(dataPtr as Pointer, 0, size).slice(0));
  S.hylo_mlir_blob_free(blob as Pointer);
  return bytes;
}
