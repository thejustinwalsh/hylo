// Fast paths for the C that shermes writes. Compile that C with `-include fast.h`.
//
// Nothing here trusts a type. Each path checks what it needs at run time, and
// calls Hermes' own function when a check fails. fast.cpp checks the layouts.
#pragma once
#include <hermes/VM/static_h.h>

// The kinds of heap cells, numbered as in the library. fast.cpp compares them.
enum {
#define CELL_KIND(name) HYLO_KIND_##name,
#include <hermes/VM/CellKinds.def>
};

typedef struct HyloArray {
  SHJSObject base;
  uint32_t begin;
  uint32_t count;
  SHCompressedPointerRawType storage;
} HyloArray;

#ifdef __cplusplus
extern "C" {
#endif
SHLegacyValue hylo_get(SHRuntime *, const SHLegacyValue *, SHSymbolID, SHReadPropertyCacheEntry *);
SHLegacyValue hylo_get_by_value(SHRuntime *, SHLegacyValue *, SHLegacyValue *);
SHLegacyValue hylo_get_float_element(SHRuntime *, SHLegacyValue, uint32_t);
bool hylo_put_float_element(SHRuntime *, SHLegacyValue, uint32_t, SHLegacyValue);
struct HyloSite;
void hylo_look(SHRuntime *, SHLegacyValue *, SHSymbolID, struct HyloSite *, bool write);
uint64_t hylo_fast_generation(SHRuntime *);
#ifdef __cplusplus
}
#endif

static inline uint32_t hylo_kind(const void *cell) {
  return ((const SHGCCell *)cell)->kindAndSize.kind;
}

#ifndef HERMESVM_BOXED_DOUBLES
#define HYLO_VALUES 1

static inline SHLegacyValue *hylo_slot(SHRuntime *shr, SHLegacyValue object, uint32_t slot) {
  SHJSObjectAndDirectProps *cell = (SHJSObjectAndDirectProps *)_sh_ljs_get_pointer(object);
  if (slot < HERMESVM_DIRECT_PROPERTY_SLOTS) return &cell->directProps[slot];
  SHCompressedPointer pointer = {.raw = cell->base.propStorage};
  return &((SHArrayStorageSmall *)_sh_cp_decode_non_null(shr, pointer))
              ->storage[slot - HERMESVM_DIRECT_PROPERTY_SLOTS];
}

/// The place of an element that exists, or null.
static inline SHLegacyValue *hylo_element(SHRuntime *shr, SHLegacyValue array, uint32_t index) {
  if (SH_UNLIKELY(!_sh_ljs_is_object(array))) return 0;
  HyloArray *cell = (HyloArray *)_sh_ljs_get_pointer(array);
  if (SH_UNLIKELY(hylo_kind(cell) != HYLO_KIND_JSArray)) return 0;
  index -= cell->begin;
  // A sparse ArrayImpl has a zero dense count and never decodes as dense storage.
  if (SH_UNLIKELY(index >= cell->count)) return 0;
  SHCompressedPointer pointer = {.raw = cell->storage};
  SHLegacyValue *place = &((SHArrayStorageSmall *)_sh_cp_decode_non_null(shr, pointer))->storage[index];
  return SH_LIKELY(!_sh_ljs_is_empty(*place)) ? place : 0;
}

/// Whether an array's elements can be written: it is not frozen, and has none that
/// are properties, as Object.defineProperty makes them. The wider ClassFlags
/// layout moved frozen. hylo_fast_install checks both masks against the VM.
enum {
  HYLO_INDEX_LIKE = 1 << 2,
  HYLO_FROZEN = 1 << (sizeof(((SHHiddenClass *)0)->flags) == sizeof(uint32_t) ? 6 : 7),
};
static inline bool hylo_plain(SHRuntime *shr, SHLegacyValue array) {
  SHCompressedPointer clazz = {.raw = ((SHJSObject *)_sh_ljs_get_pointer(array))->clazz};
  return !(((SHHiddenClass *)_sh_cp_decode_non_null(shr, clazz))->flags & (HYLO_INDEX_LIKE | HYLO_FROZEN));
}

/// The place of an own data property, for the code that kernels.mjs writes. A
/// site remembers a class until the next collection. Null if it has to look, so
/// that nothing moves while a kernel holds pointers.
typedef struct HyloSite {
  uint32_t symbol; // Its index in the unit.
  uint32_t slot;
  uint64_t generation;
  SHCompressedPointerRawType clazz;
} HyloSite;
static inline SHSymbolID hylo_symbol(SHUnit *unit, uint32_t index) { return unit->symbols[index]; }

static inline SHLegacyValue *hylo_own(SHRuntime *shr, SHUnit *unit, SHLegacyValue object, HyloSite *site, bool write) {
  if (SH_UNLIKELY(!_sh_ljs_is_object(object))) return 0;
  if (SH_LIKELY(site->clazz == ((SHJSObject *)_sh_ljs_get_pointer(object))->clazz) &&
      SH_LIKELY(site->generation != 0 && site->generation == hylo_fast_generation(shr)))
    return hylo_slot(shr, object, site->slot);
  hylo_look(shr, &object, hylo_symbol(unit, site->symbol), site, write);
  return 0;
}

/// Replaces a value that is neither a pointer nor a symbol with another. The
/// collector tracks only those, so it needs no write barrier.
static inline bool hylo_untracked(SHLegacyValue value) {
  return !_sh_ljs_is_pointer(value) && !_sh_ljs_is_symbol(value);
}
static inline bool hylo_replace(SHLegacyValue *place, SHLegacyValue value) {
  if (!hylo_untracked(*place) || !hylo_untracked(value)) return false;
  *place = value;
  return true;
}
#endif

#ifdef HYLO_VALUES
/// The place of an element that can take a number, or null.
static inline SHLegacyValue *hylo_writable_element(SHRuntime *shr, SHLegacyValue array, uint32_t index) {
  SHLegacyValue *place = hylo_element(shr, array, index);
  return place && hylo_untracked(*place) && hylo_plain(shr, array) ? place : 0;
}

static inline bool hylo_float_array(SHLegacyValue object) {
  if (!_sh_ljs_is_object(object)) return false;
  const uint32_t kind = hylo_kind(_sh_ljs_get_pointer(object));
  return kind == HYLO_KIND_Float32Array || kind == HYLO_KIND_Float64Array;
}

#endif

static inline SHLegacyValue hylo_get_inline(
    SHRuntime *shr, const SHLegacyValue *source, SHSymbolID name, SHReadPropertyCacheEntry *entry) {
  if (SH_LIKELY(entry && _sh_ljs_is_object(*source)) &&
      SH_LIKELY(entry->clazz == ((SHJSObject *)_sh_ljs_get_pointer(*source))->clazz))
    return _sh_prload_inline(shr, *source, entry->_slot16);
  return hylo_get(shr, source, name, entry);
}

/// The global object keeps its properties in a dictionary. Hermes' cache works for it.
static inline SHLegacyValue hylo_try_get(
    SHRuntime *shr, const SHLegacyValue *source, SHSymbolID name, SHReadPropertyCacheEntry *entry) {
  if (SH_LIKELY(entry && _sh_ljs_is_object(*source)) &&
      SH_LIKELY(entry->clazz == ((SHJSObject *)_sh_ljs_get_pointer(*source))->clazz))
    return _sh_prload_inline(shr, *source, entry->_slot16);
  return _sh_ljs_try_get_by_id_rjs(shr, source, name, entry);
}

static inline void hylo_put(
    SHRuntime *shr, SHUnit *unit, SHLegacyValue *target, SHSymbolID name, SHLegacyValue *value,
    SHWritePropertyCacheEntry *entry) {
#ifdef HYLO_VALUES
  if (SH_LIKELY(entry && _sh_ljs_is_object(*target)) &&
      SH_LIKELY(entry->clazz == ((SHJSObject *)_sh_ljs_get_pointer(*target))->clazz) &&
      SH_LIKELY(hylo_replace(hylo_slot(shr, *target, entry->slotAndAddCacheIndex & 0xff), *value)))
    return;
#endif
  _sh_ljs_put_by_id_strict_rjs(shr, unit, target, name, value, entry);
}

static inline SHLegacyValue hylo_get_index(SHRuntime *shr, SHLegacyValue *source, uint32_t index) {
#ifdef HYLO_VALUES
  SHLegacyValue *place = hylo_element(shr, *source, index);
  if (SH_LIKELY(place)) return *place;
  if (hylo_float_array(*source)) {
    const SHLegacyValue value = hylo_get_float_element(shr, *source, index);
    if (!_sh_ljs_is_empty(value)) return value;
  }
#endif
  return _sh_ljs_get_by_index_rjs(shr, source, index);
}

static inline SHLegacyValue hylo_get_value(SHRuntime *shr, SHLegacyValue *source, SHLegacyValue *key) {
#ifdef HYLO_VALUES
  uint32_t index;
  if (_sh_ljs_is_double(*key) && sh_tryfast_f64_to_u32(key->f64, index)) {
    SHLegacyValue *place = hylo_element(shr, *source, index);
    if (SH_LIKELY(place)) return *place;
    if (hylo_float_array(*source)) {
      const SHLegacyValue value = hylo_get_float_element(shr, *source, index);
      if (!_sh_ljs_is_empty(value)) return value;
    }
    return _sh_ljs_get_by_val_rjs(shr, source, key);
  }
#endif
  return hylo_get_by_value(shr, source, key);
}

static inline bool hylo_put_element(SHRuntime *shr, SHLegacyValue *target, uint32_t index, SHLegacyValue *value) {
#ifdef HYLO_VALUES
  SHLegacyValue *place = hylo_element(shr, *target, index);
  if (SH_UNLIKELY(!place))
    return _sh_ljs_is_double(*value) && hylo_float_array(*target) &&
        hylo_put_float_element(shr, *target, index, *value);
  return hylo_plain(shr, *target) && hylo_replace(place, *value);
#else
  return false;
#endif
}

static inline void hylo_put_index(SHRuntime *shr, SHLegacyValue *target, uint32_t index, SHLegacyValue *value) {
  if (SH_LIKELY(hylo_put_element(shr, target, index, value))) return;
  _sh_ljs_put_by_index_strict_rjs(shr, target, index, value);
}

static inline void hylo_put_value(SHRuntime *shr, SHLegacyValue *target, SHLegacyValue *key, SHLegacyValue *value) {
  uint32_t index;
  if (_sh_ljs_is_double(*key) && sh_tryfast_f64_to_u32(key->f64, index) &&
      SH_LIKELY(hylo_put_element(shr, target, index, value)))
    return;
  _sh_ljs_put_by_val_strict_rjs(shr, target, key, value);
}

static inline void hylo_put_numeric(SHRuntime *shr, SHLegacyValue *target, SHLegacyValue key, SHLegacyValue *value) {
  uint32_t index;
  if (SH_LIKELY(sh_tryfast_f64_to_u32(key.f64, index)) &&
      SH_LIKELY(hylo_put_element(shr, target, index, value)))
    return;
  _sh_ljs_put_by_val_numeric_strict_rjs(shr, target, key, value);
}

/// Calls a compiled function without the dispatch. Others go the usual way.
static inline SHLegacyValue hylo_call(SHRuntime *shr, SHLegacyValue *frame, uint32_t count) {
  SHLegacyValue *next = shr->stackPointer;
  SHLegacyValue callee = *_sh_stackframe_CalleeClosureOrCB_ptr(next);
  if (SH_LIKELY(_sh_ljs_is_object(callee))) {
    SHNativeJSFunction *function = (SHNativeJSFunction *)_sh_ljs_get_pointer(callee);
    if (SH_LIKELY(hylo_kind(function) == HYLO_KIND_NativeJSFunction)) {
      *_sh_stackframe_PreviousFrame_ptr(next) = _sh_ljs_native_pointer(frame);
      *_sh_stackframe_SavedIP_ptr(next) = _sh_ljs_native_pointer(0);
      *_sh_stackframe_SavedCodeBlock_ptr(next) = _sh_ljs_native_pointer(0);
      *_sh_stackframe_SHLocals_ptr(next) = _sh_ljs_native_pointer(0);
      *_sh_stackframe_ArgCount_ptr(next) = _sh_ljs_native_uint32(count);
      return function->functionPtr(shr);
    }
  }
  return _sh_ljs_call(shr, frame, count);
}

#ifndef HYLO_FAST_IMPLEMENTATION
#define _sh_ljs_get_by_id_rjs_inline hylo_get_inline
#define _sh_ljs_get_by_id_rjs hylo_get
#define _sh_ljs_try_get_by_id_rjs hylo_try_get
#define _sh_ljs_put_by_id_strict_rjs hylo_put
#define _sh_ljs_get_by_index_rjs hylo_get_index
#define _sh_ljs_get_by_val_rjs hylo_get_value
#define _sh_ljs_put_by_index_strict_rjs hylo_put_index
#define _sh_ljs_put_by_val_strict_rjs hylo_put_value
#define _sh_ljs_put_by_val_numeric_strict_rjs hylo_put_numeric
#define _sh_ljs_call hylo_call
#endif
