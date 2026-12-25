// What the C and C++ files of the Hermes runtime preset share.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <hermes/VM/static_h.h>
#ifdef __cplusplus
extern "C" {
#endif

// An address or a u64 is a JavaScript number here, as in bun:ffi. Every address
// that iOS and Android give a process fits, once hylo_start turns Android's
// heap tags off. externs.ts checks the number before it gets here. 2^64 stands
// for a u64 with every bit set, which WebGPU uses for "the whole size".
static inline uint64_t hylo_u64(double value) {
  return value >= 0x1p64 ? UINT64_MAX : (uint64_t)value;
}
static inline void *hylo_word(double value) { return (void *)(uintptr_t)value; }
static inline double hylo_number(void *word) { return (double)(uintptr_t)word; }

/** A program, or a part of one, that Static Hermes compiled. */
typedef SHUnit *(*HyloUnit)(void);

/**
 * Runs the units in order in one Hermes, then calls the program's frames and
 * timers until it has none left. `script` is an optional file of Hermes
 * bytecode or JavaScript that runs after the units. `files` is the folder that
 * fetch reads. `install` may be NULL. It gets Hermes' vm::Runtime before the first
 * unit runs, for the fast paths of static code. Returns the exit code.
 */
/** Whether the page asked to start again: call hylo_start once more. */
int hylo_restarts(void);
int hylo_start(const HyloUnit *units, int count, const char *script, const char *files,
               void (*install)(void *vmRuntime));

// vm.cpp. It uses the VM's own headers, native.cpp uses only JSI.
void hylo_install_vm(void *vmRuntime);
// wasm.cpp
void *hylo_install_wasm(void *vmRuntime);
/** Frees what hylo_install_wasm made, after its runtime ended. */
void hylo_end_wasm(void *state);
// image.c
uint8_t *hylo_image_decode(const uint8_t *bytes, int length, int *width, int *height);
void hylo_image_free(uint8_t *pixels, size_t length);
const char *hylo_image_error(void);

#ifdef __cplusplus
}
#endif
