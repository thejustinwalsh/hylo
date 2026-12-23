// hylo_mlir — C-ABI shim over MLIR for the Hylo TSL→SPIR-V shader lane.
//
// M1 spike scope: prove the bun:ffi → C-ABI → MLIR C API + thin C++ serialize
// bridge path end to end. The shim builds an MLIRContext with all dialects
// registered (C API), parses a SPIR-V dialect module (C API), and serializes the
// first spirv.module it finds to a SPIR-V binary via mlir::spirv::serialize (C++;
// not exposed by the C API). The C interface uses a
// hylo_mlir_ prefix, noexcept boundary (no C++ unwinding escapes), opaque handles,
// (ptr,size) borrowed views, explicit free.
#ifndef HYLO_MLIR_H
#define HYLO_MLIR_H

#ifdef __cplusplus
#include <cstddef>
#include <cstdint>
#define HYLO_MLIR_API extern "C"
#define HYLO_MLIR_NOEXCEPT noexcept
#else
#include <stddef.h>
#include <stdint.h>
#define HYLO_MLIR_API
#define HYLO_MLIR_NOEXCEPT
#endif

// Opaque context: owns an MLIRContext with all dialects registered and loaded.
// The one retained root; everything else is a value handle or copied out.
typedef struct HyloMlirContext HyloMlirContext;

// Opaque serialized blob: owns a heap buffer of SPIR-V bytes. data()/size are a
// borrowed view valid until hylo_mlir_blob_free.
typedef struct HyloMlirBlob HyloMlirBlob;

HYLO_MLIR_API HyloMlirContext* hylo_mlir_context_create(void) HYLO_MLIR_NOEXCEPT;
HYLO_MLIR_API void hylo_mlir_context_destroy(HyloMlirContext* ctx) HYLO_MLIR_NOEXCEPT;

// Parse a NUL-terminated MLIR module containing one or more spirv.module ops and
// serialize the first spirv.module to a SPIR-V binary. Returns a blob handle, or
// NULL on failure. On failure, if err_out != NULL it receives a borrowed C string
// describing the error (valid until the next call on ctx or context destroy).
HYLO_MLIR_API HyloMlirBlob* hylo_mlir_serialize_spirv_text(
    HyloMlirContext* ctx, const char* mlir_text, const char** err_out) HYLO_MLIR_NOEXCEPT;

// Borrowed view into the blob bytes (a stream of little-endian 32-bit SPIR-V words,
// exposed as raw bytes for the FFI). Valid until hylo_mlir_blob_free.
HYLO_MLIR_API const uint8_t* hylo_mlir_blob_data(const HyloMlirBlob* blob) HYLO_MLIR_NOEXCEPT;
HYLO_MLIR_API size_t hylo_mlir_blob_size(const HyloMlirBlob* blob) HYLO_MLIR_NOEXCEPT;
HYLO_MLIR_API void hylo_mlir_blob_free(HyloMlirBlob* blob) HYLO_MLIR_NOEXCEPT;

#endif // HYLO_MLIR_H
