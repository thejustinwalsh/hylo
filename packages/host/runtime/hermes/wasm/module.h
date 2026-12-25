// Between the C file that wasm-build.ts writes for a WebAssembly module, and wasm.cpp.
#pragma once
#include "wasm-rt.h"
#ifdef __cplusplus
extern "C" {
#endif

// The first field of an instance, and of all that is passed in the place of one.
// wasm.cpp sets it before a call. A deeper stack than that is a trap.
#define HYLO_STACK char *hylo_stack
#define HYLO_CHECK_STACK \
  if (UNLIKELY((char *)__builtin_frame_address(0) < instance->hylo_stack)) TRAP(EXHAUSTION);

typedef union {
  uint32_t i;
  uint64_t j;
  float f;
  double d;
} HyloValue;

enum { HYLO_WASM_VALUES = 128 }; // Of parameters, and of results. wasm-build.ts checks it.

typedef struct {
  const char *types; // Such as "ijf>d".
  int parameters, results;
  // Calls a C function of this type.
  void (*call)(wasm_rt_function_ptr_t function, void *instance, const HyloValue *, HyloValue *);
  // A C function of this type that calls JavaScript. Its instance is a slot of hylo_wasm_slot.
  wasm_rt_function_ptr_t script;
  wasm_rt_func_type_t id; // 32 bytes, the same for the same type in every module.
} HyloSignature;

typedef struct {
  char kind;     // f(unction), m(emory), t(able), g(lobal), e(xception tag)
  int signature; // of a function
  wasm_rt_function_ptr_t get; // The function, or one that returns the address.
} HyloExport;

typedef struct HyloWasmModule {
  const char *hash;  // FNV-1a, 64 bits, of the module's bytes
  size_t length;     // and their number
  const char *about; // JSON: the imports and exports, see apis/wasm.ts
  size_t instance_size;
  HyloSignature *signatures;
  int signature_count;
  const int *import_signatures; // For each import, or -1 when it is no function.
  int import_count;
  const HyloExport *exports;
  void (*prepare)(void); // Sets each signature's id.
  void (*instantiate)(void *instance, void *imports);
  void (*free)(void *instance);
  struct HyloWasmModule *next;
} HyloWasmModule;

void hylo_wasm_add(HyloWasmModule *module);
void *hylo_wasm_slot(void *imports, int index);    // of an imported function
void *hylo_wasm_address(void *imports, int index); // of an imported memory, table or global
void hylo_wasm_script(void *slot, const HyloValue *arguments, HyloValue *results);

#ifdef __cplusplus
}
#endif
