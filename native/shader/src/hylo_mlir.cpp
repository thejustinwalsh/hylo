// hylo_mlir — C-ABI shim implementation. See include/hylo_mlir.h.
//
// Compiled -fno-exceptions (matching llvm-config --cxxflags and LLVM's own build).
// No C++ exception may unwind across the extern "C" boundary; MLIR reports failure
// through null handles and LogicalResult, not throws, so the noexcept contract holds
// without try/catch.
#include "hylo_mlir.h"

#include <cstring>
#include <string>
#include <vector>

// MLIR C API: context, dialect registration, parsing.
#include "mlir-c/IR.h"
#include "mlir-c/RegisterEverything.h"
#include "mlir-c/Support.h"

// C++ bridge: unwrap C handles to C++ ops and call the serializer (no C API).
#include "mlir/CAPI/IR.h"
#include "mlir/Dialect/SPIRV/IR/SPIRVOps.h"
#include "mlir/IR/BuiltinOps.h"
#include "mlir/IR/Visitors.h"
#include "mlir/Target/SPIRV/Serialization.h"
#include "llvm/ADT/SmallVector.h"

struct HyloMlirContext {
  MlirContext ctx;
  std::string lastError;
};

struct HyloMlirBlob {
  std::vector<uint8_t> bytes;
};

HyloMlirContext* hylo_mlir_context_create(void) noexcept {
  MlirContext ctx = mlirContextCreate();
  if (mlirContextIsNull(ctx))
    return nullptr;
  // Register and load every upstream dialect (covers spirv, builtin, func, ...).
  MlirDialectRegistry registry = mlirDialectRegistryCreate();
  mlirRegisterAllDialects(registry);
  mlirContextAppendDialectRegistry(ctx, registry);
  mlirDialectRegistryDestroy(registry);
  mlirContextLoadAllAvailableDialects(ctx);

  auto* self = new (std::nothrow) HyloMlirContext{ctx, std::string()};
  if (!self) {
    mlirContextDestroy(ctx);
    return nullptr;
  }
  return self;
}

void hylo_mlir_context_destroy(HyloMlirContext* ctx) noexcept {
  if (!ctx)
    return;
  mlirContextDestroy(ctx->ctx);
  delete ctx;
}

HyloMlirBlob* hylo_mlir_serialize_spirv_text(HyloMlirContext* ctx,
                                             const char* mlir_text,
                                             const char** err_out) noexcept {
  auto fail = [&](const char* msg) -> HyloMlirBlob* {
    if (ctx)
      ctx->lastError = msg;
    if (err_out)
      *err_out = ctx ? ctx->lastError.c_str() : msg;
    return nullptr;
  };
  if (!ctx || !mlir_text)
    return fail("null context or text");

  MlirStringRef textRef = mlirStringRefCreate(mlir_text, std::strlen(mlir_text));
  MlirModule module = mlirModuleCreateParse(ctx->ctx, textRef);
  if (mlirModuleIsNull(module))
    return fail("failed to parse MLIR module (see diagnostics on stderr)");

  // Unwrap to the C++ ModuleOp and walk to the first spirv.module.
  mlir::ModuleOp moduleOp = unwrap(module);
  mlir::spirv::ModuleOp spvModule;
  moduleOp.walk([&](mlir::spirv::ModuleOp m) {
    spvModule = m;
    return mlir::WalkResult::interrupt();
  });
  if (!spvModule) {
    mlirModuleDestroy(module);
    return fail("no spirv.module op found in the parsed module");
  }

  llvm::SmallVector<uint32_t, 0> words;
  if (mlir::failed(mlir::spirv::serialize(spvModule, words))) {
    mlirModuleDestroy(module);
    return fail("mlir::spirv::serialize failed");
  }

  auto* blob = new (std::nothrow) HyloMlirBlob{};
  if (!blob) {
    mlirModuleDestroy(module);
    return fail("out of memory");
  }
  blob->bytes.resize(words.size() * sizeof(uint32_t));
  std::memcpy(blob->bytes.data(), words.data(), blob->bytes.size());

  mlirModuleDestroy(module);
  if (err_out)
    *err_out = nullptr;
  return blob;
}

const uint8_t* hylo_mlir_blob_data(const HyloMlirBlob* blob) noexcept {
  return blob ? blob->bytes.data() : nullptr;
}

size_t hylo_mlir_blob_size(const HyloMlirBlob* blob) noexcept {
  return blob ? blob->bytes.size() : 0;
}

void hylo_mlir_blob_free(HyloMlirBlob* blob) noexcept { delete blob; }
