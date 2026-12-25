// What the C code of wabt's wasm2c needs. The names and the layouts are those of
// wabt's wasm2c/wasm-rt.h (Apache-2.0, see NOTICES.md). The implementation is
// ../wasm.cpp: memories are real ArrayBuffers, and a trap is a JavaScript error.
#pragma once
#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef __cplusplus
extern "C" {
#endif

#define UNLIKELY(x) __builtin_expect(!!(x), 0)
#define LIKELY(x) __builtin_expect(!!(x), 1)
#define wasm_rt_memcpy __builtin_memcpy
#define wasm_rt_unreachable __builtin_unreachable

// With guard pages, a load or a store has no check: the address space behind the
// memory is reserved, and touching it is a signal, which becomes a trap. iOS gives
// an app too little address space for that, so there each access is checked.
#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif
#ifndef HYLO_WASM_CHECKS
#if defined(__APPLE__) && !TARGET_OS_OSX
#define HYLO_WASM_CHECKS 1
#else
#define HYLO_WASM_CHECKS 0
#endif
#endif
#define WASM_RT_MEMCHECK_GUARD_PAGES (!HYLO_WASM_CHECKS)
#define WASM_RT_MEMCHECK_BOUNDS_CHECK HYLO_WASM_CHECKS
#define WASM_RT_SANITY_CHECKS 0
#define WASM_RT_USE_SEGUE 0
// Every function compares the stack pointer with a limit in its instance (HYLO_STACK).
#define WASM_RT_STACK_DEPTH_COUNT 1
#define WASM_RT_THREAD_LOCAL __thread
#define WASM_RT_NO_RETURN __attribute__((noreturn))
#define WASM_DEFAULT_PAGE_SIZE 65536

typedef enum {
  WASM_RT_TRAP_NONE,
  WASM_RT_TRAP_OOB,
  WASM_RT_TRAP_INT_OVERFLOW,
  WASM_RT_TRAP_DIV_BY_ZERO,
  WASM_RT_TRAP_INVALID_CONVERSION,
  WASM_RT_TRAP_UNREACHABLE,
  WASM_RT_TRAP_CALL_INDIRECT,
  WASM_RT_TRAP_NULL_REF,
  WASM_RT_TRAP_UNCAUGHT_EXCEPTION,
  WASM_RT_TRAP_UNALIGNED,
  WASM_RT_TRAP_EXHAUSTION,
  HYLO_TRAP_JAVASCRIPT, // An import threw. The runtime has the value.
} wasm_rt_trap_t;

typedef enum {
  WASM_RT_I32,
  WASM_RT_I64,
  WASM_RT_F32,
  WASM_RT_F64,
  WASM_RT_V128,
  WASM_RT_FUNCREF,
  WASM_RT_EXTERNREF,
  WASM_RT_EXNREF,
} wasm_rt_type_t;

typedef void (*wasm_rt_function_ptr_t)(void);
typedef struct wasm_rt_tailcallee_t {
  void (*fn)(void **instance_ptr, void *tail_call_stack, struct wasm_rt_tailcallee_t *next);
} wasm_rt_tailcallee_t;
typedef const char *wasm_rt_func_type_t;
typedef struct {
  wasm_rt_func_type_t func_type;
  wasm_rt_function_ptr_t func;
  wasm_rt_tailcallee_t func_tailcallee;
  void *module_instance;
} wasm_rt_funcref_t;
#define wasm_rt_funcref_null_value ((wasm_rt_funcref_t){NULL, NULL, {NULL}, NULL})
typedef void *wasm_rt_externref_t;
#define wasm_rt_externref_null_value ((wasm_rt_externref_t){NULL})

typedef struct {
  uint8_t *data;
  uint8_t *data_end;
  uint32_t page_size;
  uint64_t pages;
  uint64_t max_pages;
  uint64_t size;
  bool is64;
  void *info; // Ours: the JavaScript side of it.
} wasm_rt_memory_t;
typedef struct {
  wasm_rt_funcref_t *data;
  uint32_t max_size;
  uint32_t size;
} wasm_rt_funcref_table_t;
typedef struct {
  wasm_rt_externref_t *data;
  uint32_t max_size;
  uint32_t size;
} wasm_rt_externref_table_t;

static inline bool wasm_rt_is_initialized(void) { return true; }
WASM_RT_NO_RETURN void wasm_rt_trap(wasm_rt_trap_t);
void wasm_rt_allocate_memory(wasm_rt_memory_t *, uint64_t initial_pages, uint64_t max_pages,
                             bool is64, uint32_t page_size);
uint64_t wasm_rt_grow_memory(wasm_rt_memory_t *, uint64_t pages);
void wasm_rt_free_memory(wasm_rt_memory_t *);
void wasm_rt_allocate_funcref_table(wasm_rt_funcref_table_t *, uint32_t elements,
                                    uint32_t max_elements);
void wasm_rt_free_funcref_table(wasm_rt_funcref_table_t *);
uint32_t wasm_rt_grow_funcref_table(wasm_rt_funcref_table_t *, uint32_t delta,
                                    wasm_rt_funcref_t init);

// Exceptions. The signal mask does not change, so there is nothing to save.
typedef struct {
  bool initialized;
  jmp_buf buffer;
} wasm_rt_jmp_buf;
#define wasm_rt_try(target) ((target).initialized = true, _setjmp((target).buffer))

#ifdef __cplusplus
}
#endif
