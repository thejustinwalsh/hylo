// The out-of-line part of fast.h: a cache for the property reads that Hermes'
// inline cache cannot hold. Those are getters, prototypes beyond the first,
// properties that do not exist, and places that see several classes of object.
//
// An entry is for one hidden class and one name. The class also knows the object's
// parent, and whether it is a proxy, a host object or a lazy object, which are never
// cached. An entry stays true while no object in the prototype chain changed its class
// or its parent. Hermes counts those changes in an epoch, for objects that are marked.
//
// The entries hold cells weakly. Every collection tells which ones died or moved. An
// entry goes when its class did, because its place depends on the class' address, and
// an entry follows its holder. A name is a number that Hermes can use again when no
// class and no compiled unit has it. So "no such property" is only cached for names
// that a compiled unit keeps.
//
// An object with more than 64 properties has a class of its own, a dictionary,
// which gains properties without a change of class. (three.js puts 3,400 methods
// on Node.prototype.) The first deletion or change of a property still makes a
// new class, and an addition raises the number of properties. So an entry also
// keeps those numbers, for the object and for one dictionary among its parents.
// A dictionary that has already seen a deletion is not cached.
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArray.h>
#include <hermes/VM/JSObject.h>
#include <hermes/VM/JSTypedArray.h>
#include <hermes/VM/Operations.h>
#include <hermes/VM/PropertyAccessor.h>
#include <hermes/VM/StaticHUtils.h>
#include <hermes/VM/StringPrimitive.h>

#define HYLO_FAST_IMPLEMENTATION
#include "fast.h"
#include "float-kernels.h"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <memory>

using namespace hermes::vm;

static_assert(HYLO_KIND_JSArray == static_cast<int>(CellKind::JSArrayKind));
static_assert(HYLO_KIND_Float32Array == static_cast<int>(CellKind::Float32ArrayKind));
static_assert(HYLO_KIND_Float64Array == static_cast<int>(CellKind::Float64ArrayKind));
static_assert(HYLO_KIND_NativeJSFunction == static_cast<int>(CellKind::NativeJSFunctionKind));
static_assert(WritePropertyCacheEntry::kMaxSlot == 0xff);
static_assert(sizeof(HyloArray) <= sizeof(JSArray));

#ifdef HYLO_STATS
#include <map>
#include <mutex>
#include <string>
static std::map<std::string, long> stats;
static std::mutex statsMutex;
static struct Report { ~Report() { for (auto &[k, v] : stats) if (v > 2000 || k[0] == 'c') fprintf(stderr, "%9ld %s\n", v, k.c_str()); } } report;
#define COUNT(text) do { const std::lock_guard<std::mutex> lock(statsMutex); ++stats[text]; } while (false)
#else
#define COUNT(text)
#endif

namespace {
enum class Kind : uint32_t { Own, Parent, Data, Getter, Undefined };

// Two entries fit in one 64-byte line. Keep the complete class
// pointer, name and epoch. Wide objects outside the packed range go to the VM.
constexpr unsigned kIndexBits = 14;
constexpr unsigned kIndexLimit = 1u << kIndexBits;
struct Entry {
  const HiddenClass *clazz;
  uint32_t name;
  uint32_t count : kIndexBits;
  uint32_t slot : kIndexBits;
  Kind kind : 3;
  uint32_t hasDictionary : 1;
  uint64_t epoch; // 0 is empty. Hermes starts at 1.
  JSObject *holder;
};
static_assert(sizeof(Entry) <= 32);

// Only a dictionary on the prototype chain needs another class and count.
// The corresponding entry owns this weak guard. Copy both on eviction.
struct DictionaryGuard {
  const HiddenClass *clazz;
  uint32_t count;
};

constexpr uint32_t kSize = 4096;

/// Opens a protected function of the library.
struct Strings : StringPrimitive {
  static constexpr auto name = &Strings::getUniqueID;
};

struct Cache {
  Runtime &runtime;
  uint64_t generation;
  bool enabled = true;
  alignas(64) Entry entries[kSize]{};
  DictionaryGuard dictionaries[kSize]{};

  DictionaryGuard &dictionary(const Entry &entry) {
    return dictionaries[&entry - entries];
  }
};

// A running VM is serialized with its own shutdown. Other VMs can only inspect
// the owner and use another slot. The GC hooks, rather than the table, own the
// cache. A full probe window leaves the VM on ordinary Hermes operations.
struct CacheSlot {
  std::atomic<Runtime *> owner{nullptr};
  std::atomic<Cache *> live{nullptr};
};
#ifdef HYLO_TEST_FAST_CACHE_COLLISION
constexpr size_t kCacheSlots = 2;
constexpr size_t kCacheProbes = 2;
#else
constexpr size_t kCacheSlots = 64;
constexpr size_t kCacheProbes = 4;
#endif
static_assert((kCacheSlots & (kCacheSlots - 1)) == 0 && kCacheProbes <= kCacheSlots);
CacheSlot installed[kCacheSlots];
std::atomic<uint64_t> generation{1};

inline size_t cacheBucket(Runtime &runtime) {
#ifdef HYLO_TEST_FAST_CACHE_COLLISION
  (void)runtime;
  return 0;
#else
  const uintptr_t address = reinterpret_cast<uintptr_t>(&runtime);
  return ((address >> 4) ^ (address >> 16)) & (kCacheSlots - 1);
#endif
}

CacheSlot *slotFor(Runtime &runtime) {
  const size_t bucket = cacheBucket(runtime);
  for (size_t probe = 0; probe < kCacheProbes; ++probe) {
    auto &slot = installed[(bucket + probe) & (kCacheSlots - 1)];
    if (slot.owner.load(std::memory_order_acquire) == &runtime) return &slot;
  }
  return nullptr;
}

Cache *cacheFor(Runtime &runtime) {
  CacheSlot *slot = slotFor(runtime);
  return slot ? slot->live.load(std::memory_order_acquire) : nullptr;
}

CacheSlot *reserveSlot(Runtime &runtime) {
  const size_t bucket = cacheBucket(runtime);
  for (size_t probe = 0; probe < kCacheProbes; ++probe) {
    auto &slot = installed[(bucket + probe) & (kCacheSlots - 1)];
    Runtime *empty = nullptr;
    if (slot.owner.compare_exchange_strong(empty, &runtime,
            std::memory_order_acq_rel, std::memory_order_acquire))
      return &slot;
    if (empty == &runtime) return nullptr;
  }
  return nullptr;
}

// Android benefits from independently hashed banks. Elsewhere keep the
// adjacent pair in one cache line and select the way without a branch.
#ifdef __ANDROID__
constexpr bool kSkewedCache = true;
#else
constexpr bool kSkewedCache = false;
#endif

inline Entry &primary(Cache &cache, const void *clazz, uint32_t name) {
#ifdef HYLO_TEST_FAST_CACHE_COLLISION
  // Exercise eviction as well as collisions in the VM table.
  return cache.entries[0];
#else
  // Mix the aligned class address and symbol into a bucket. A hit still
  // requires the full class pointer and name, even across heap segments.
  const uint32_t key = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(clazz) >> 3) ^ name;
  const uint32_t bits = key * 0x9e3779b9u;
  return cache.entries[(bits >> 21) * (kSkewedCache ? 1 : 2)];
#endif
}
static_assert(kSize == 2 << (32 - 21));

/// An eviction moves to an independently indexed second way. Unrelated
/// properties that share a first slot need not evict one another again.
inline Entry &alternate(Cache &cache, const void *clazz, uint32_t name) {
#ifdef HYLO_TEST_FAST_CACHE_COLLISION
  return cache.entries[kSize / 2];
#else
  const uint32_t key = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(clazz) >> 3) + (name << 12);
  const uint32_t bits = key * 0x85ebca6bu;
  return cache.entries[(bits >> 21) + kSize / 2];
#endif
}

/// Follows a cell through a collection. Null if it died.
template <typename T>
T *follow(Runtime &runtime, WeakRootAcceptor &acceptor, T *cell) {
  using Cell = std::remove_const_t<T>;
  WeakRoot<Cell> root{const_cast<Cell *>(cell), runtime};
  acceptor.acceptWeak(root);
  return root.getNoBarrierUnsafe(runtime);
}
void collected(Cache &cache, WeakRootAcceptor &acceptor) {
  if (!cache.enabled) return;
  Runtime &runtime = cache.runtime;
  uint64_t epoch = runtime.getFullParentCacheEpoch();
  for (Entry &entry : cache.entries) {
    if (!entry.epoch) continue;
    // A compiled unit can go away and release the ID of a missing property.
    bool stays = entry.kind != Kind::Undefined && entry.epoch == epoch &&
        follow(runtime, acceptor, entry.clazz) == entry.clazz;
    if (stays && entry.holder) stays = (entry.holder = follow(runtime, acceptor, entry.holder));
    if (stays && entry.hasDictionary) {
      auto &clazz = cache.dictionary(entry).clazz;
      clazz = follow(runtime, acceptor, clazz);
      stays = clazz != nullptr;
    }
    if (!stays) {
      if (entry.hasDictionary) cache.dictionary(entry) = {};
      entry = {};
    }
  }
}

/// Whether the object's class tells which properties it has.
inline bool described(Runtime &runtime, JSObject *object) {
  auto flags = object->getClass(runtime)->getFlags();
  return !flags.proxyObject && !flags.hostObject && !flags.lazyObject && !flags.dictionaryNoCacheMode;
}

// Newer Hermes versions give all canonical numeric strings special lookup
// rules on typed-array prototype chains. Older versions only expose array indices.
template <typename Table>
auto indexedName(const Table &table, SymbolID name, int)
    -> decltype(table.symbolIsNumericString(name)) {
  return table.symbolIsNumericString(name);
}

template <typename Table>
bool indexedName(const Table &table, SymbolID name, long) {
  return !!table.symbolToArrayIndex(name);
}

/// Looks the property up, and fills an entry if the answer can be kept. `kept` says
/// that the name is a compiled unit's.
bool fill(Cache &cache, Handle<JSObject> self, SymbolID name, bool kept) {
  Runtime &runtime = cache.runtime;
#ifdef HYLO_STATS
  {
    Entry &old = primary(cache, self->getClass(runtime), name.unsafeGetRaw());
    COUNT(!old.epoch ? "place empty" : old.epoch != runtime.getFullParentCacheEpoch() ? "epoch changed" : "place taken");
    const std::string text = runtime.getIdentifierTable().convertSymbolToUTF8(name);
    if (described(runtime, *self)) COUNT(std::string("shared .") + text);
    if (!described(runtime, *self))
      COUNT((self->getClass(runtime)->isDictionary() ? "dictionary ." : "special .") + text);
  }
#endif
  // Indexed and exotic computed properties have their own lookup rules.
  if (!described(runtime, *self) || indexedName(runtime.getIdentifierTable(), name, 0)) return false;
  NamedPropertyDescriptor desc{};
  JSObject *holder = JSObject::getNamedDescriptorUnsafe(self, runtime, name, desc);
  if (!holder && !kept) return false;
  if (holder && (desc.flags.proxyObject || desc.flags.hostObject)) return false;
  if (!described(runtime, *self)) return false;
  // Every object from the first parent to the holder must be described by its
  // class, or to the end of the chain when there is no holder.
  const HiddenClass *dictionary = nullptr;
  if (holder != *self) {
    for (JSObject *object = self->getParent(runtime); object; object = object->getParent(runtime)) {
      if (!described(runtime, object)) return false;
      if (auto *clazz = object->getClass(runtime); clazz->isDictionary()) {
        if (dictionary) return false;
        dictionary = clazz;
      }
      if (object == holder) break;
    }
    struct : Locals { PinnedValue<JSObject> object, holder; } lv;
    LocalsRAII locals{runtime, &lv};
    lv.holder = holder;
    // A dictionary can change its prototype without changing its class
    // or property count. Track the receiver as well as the chain so that
    // setPrototypeOf invalidates inherited and absent entries.
    if (self->getClass(runtime)->isDictionary()) JSObject::setCachedUsingEpoch(self, runtime);
    for (lv.object = self->getParent(runtime); lv.object.get(); lv.object = lv.object->getParent(runtime)) {
      JSObject::setCachedUsingEpoch(lv.object, runtime);
      if (lv.object.get() == lv.holder.get()) break;
    }
    holder = lv.holder.get();
    // The marks can have given the dictionary a new class.
    if (dictionary)
      for (JSObject *object = self->getParent(runtime); object; object = object->getParent(runtime))
        if (object->getClass(runtime)->isDictionary()) {
          dictionary = object->getClass(runtime);
          break;
        }
  }
  const HiddenClass *clazz = self->getClass(runtime);
  uint64_t epoch = runtime.getFullParentCacheEpoch();
  Entry *pair = &primary(cache, clazz, name.unsafeGetRaw());
  if (clazz->getNumProperties() >= kIndexLimit || (holder && desc.slot >= kIndexLimit)) return false;
  if (pair[0].epoch == epoch) {
    if constexpr (kSkewedCache) {
      Entry &victim = alternate(cache, pair[0].clazz, pair[0].name);
      victim = pair[0];
      if (victim.hasDictionary) cache.dictionary(victim) = cache.dictionary(pair[0]);
    } else {
      pair[1] = pair[0];
      if (pair[0].hasDictionary) cache.dictionary(pair[1]) = cache.dictionary(pair[0]);
    }
  }
  // An own property is in the object at hand, not in the one that filled the entry.
  JSObject *other = holder == *self ? nullptr : holder;
  const Kind kind = !holder ? Kind::Undefined
      : desc.flags.accessor ? Kind::Getter
      : holder == *self ? Kind::Own
      : holder == self->getParent(runtime) ? Kind::Parent
      : Kind::Data;
  pair[0] = {clazz, name.unsafeGetRaw(), clazz->getNumProperties(), holder ? desc.slot : 0, kind,
             dictionary != nullptr, epoch, other};
  if (dictionary) cache.dictionary(pair[0]) = {dictionary, dictionary->getNumProperties()};
  return true;
}

SHLegacyValue call(Runtime &runtime, Callable *getter, const SHLegacyValue *receiver) {
  // A getter can throw. Use Hermes' managed call so the frame and pinned
  // locals are restored before the Static Hermes exception jump below.
  CallResult<PseudoHandle<>> result{ExecutionStatus::EXCEPTION};
  {
    struct : Locals { PinnedValue<Callable> getter; } lv;
    LocalsRAII locals{runtime, &lv};
    lv.getter = getter;
    result = Callable::executeCall0(lv.getter, runtime, Handle<>(toPHV(receiver)));
  }
  if (LLVM_UNLIKELY(result == ExecutionStatus::EXCEPTION)) _sh_throw_current(getSHRuntime(runtime));
  return result->getHermesValue();
}

/// Answers from the cache. False if it has no answer.
LLVM_ATTRIBUTE_ALWAYS_INLINE inline bool find(
    Cache &cache, const SHLegacyValue *source, uint32_t name, SHReadPropertyCacheEntry *site,
    SHLegacyValue &value) {
  Runtime &runtime = cache.runtime;
  auto *object = static_cast<JSObject *>(toPHV(source)->getObject());
  const HiddenClass *clazz = object->getClass(runtime);
  Entry *selected = &primary(cache, clazz, name);
  if constexpr (kSkewedCache) {
    if (LLVM_UNLIKELY(selected->clazz != clazz || selected->name != name)) {
      selected = &alternate(cache, clazz, name);
      if (selected->clazz != clazz || selected->name != name) return false;
    }
  } else {
    selected += unsigned(selected->clazz != clazz) | unsigned(selected->name != name);
    if (selected->clazz != clazz || selected->name != name) return false;
  }
  Entry &entry = *selected;
  if (entry.epoch != runtime.getFullParentCacheEpoch() || entry.count != clazz->getNumProperties())
    return false;
  if (entry.hasDictionary) {
    const auto &guard = cache.dictionary(entry);
    if (guard.clazz->getNumProperties() != guard.count) return false;
  }
  JSObject *holder = object;
  switch (entry.kind) {
    case Kind::Undefined:
      value = _sh_ljs_undefined();
      return true;
    case Kind::Getter: {
      if (entry.holder) holder = entry.holder;
      auto *accessor = vmcast<PropertyAccessor>(
          JSObject::getNamedSlotValueUnsafe(holder, runtime, entry.slot).getPointer(runtime));
      auto *getter = accessor->getter.get(runtime);
      value = getter ? call(runtime, getter, source) : _sh_ljs_undefined();
      return true;
    }
    case Kind::Own:
      if (site && entry.slot <= ReadPropertyCacheEntry::kMaxSlot) {
        // The next object of this class takes the inline path.
        site->clazz = reinterpret_cast<SHJSObject *>(object)->clazz;
        site->negMatchClazz = 0;
        site->_slot16 = entry.slot;
      }
      break;
    case Kind::Parent:
      holder = entry.holder;
      if (site && entry.slot <= ReadPropertyCacheEntry::kMaxSlot &&
          !clazz->isDictionary() && !holder->getClass(runtime)->isDictionaryNoCache()) {
        // Match Hermes' immediate-prototype cache. A dictionary receiver
        // could gain a shadowing own property or change its prototype in place.
        site->negMatchClazz = reinterpret_cast<const SHJSObject *>(object)->clazz;
        site->clazz = reinterpret_cast<const SHJSObject *>(holder)->clazz;
        site->_slot16 = entry.slot;
      }
      break;
    case Kind::Data:
      holder = entry.holder;
      break;
  }
  value = JSObject::getNamedSlotValueUnsafe(holder, runtime, entry.slot).unboxToHV(runtime);
  return true;
}

// Callers have checked both the indexed key and the concrete float-array kind.
// The pinned VM has fixed ArrayBuffers only. Leave external storage to Hermes.
JSTypedArrayBase *floatArray(Runtime &runtime, SHLegacyValue object, uint32_t index) {
  auto *array = vmcast<JSTypedArrayBase>(*toPHV(&object));
  if (index >= array->getLength() || !array->attached(runtime) || array->getBuffer(runtime)->external())
    return nullptr;
  return array;
}
} // namespace

extern "C" SHLegacyValue hylo_get_float_element(SHRuntime *shr, SHLegacyValue object, uint32_t index) {
  Runtime &runtime = getRuntime(shr);
  auto *array = floatArray(runtime, object, index);
  if (!array) return _sh_ljs_empty();
  const double value = array->getKind() == CellKind::Float32ArrayKind
      ? vmcast<Float32Array>(array)->monoAt(runtime, index)
      : vmcast<Float64Array>(array)->monoAt(runtime, index);
  return std::isnan(value) ? _sh_ljs_empty() : _sh_ljs_double(value);
}

extern "C" bool hylo_put_float_element(
    SHRuntime *shr, SHLegacyValue object, uint32_t index, SHLegacyValue value) {
  const double number = _sh_ljs_get_double(value);
  if (std::isnan(number)) return false;
  Runtime &runtime = getRuntime(shr);
  auto *array = floatArray(runtime, object, index);
  if (!array) return false;
  if (array->getKind() == CellKind::Float32ArrayKind)
    vmcast<Float32Array>(array)->monoAt(runtime, index) = Float32Array::toDestType(*toPHV(&value));
  else
    vmcast<Float64Array>(array)->monoAt(runtime, index) = number;
  return true;
}

// Keep cache misses out of the common path. Filling may traverse the
// prototype chain and change its classes, so recheck the entry afterwards.
static LLVM_ATTRIBUTE_NOINLINE SHLegacyValue getMiss(
    SHRuntime *shr, const SHLegacyValue *source, SHSymbolID name, SHReadPropertyCacheEntry *site, Cache &cache) {
  SHLegacyValue value;
  if (fill(cache, Handle<JSObject>::vmcast(toPHV(source)), SymbolID::unsafeCreate(name), true) &&
      find(cache, source, name, site, value))
    return value;
  return _sh_ljs_get_by_id_rjs(shr, source, name, site);
}

extern "C" SHLegacyValue hylo_get(
    SHRuntime *shr, const SHLegacyValue *source, SHSymbolID name, SHReadPropertyCacheEntry *site) {
  if (LLVM_LIKELY(_sh_ljs_is_object(*source))) {
    Runtime &runtime = getRuntime(shr);
    if (site && site->negMatchClazz == reinterpret_cast<const SHJSObject *>(_sh_ljs_get_pointer(*source))->clazz) {
      // The receiver has no such own property. Recheck its current immediate
      // parent and parent class before using the cached data slot.
      auto *object = vmcast<JSObject>(*toPHV(source));
      if (auto *parent = object->getParent(runtime)) {
        if (LLVM_LIKELY(site->clazz == reinterpret_cast<const SHJSObject *>(parent)->clazz))
          return JSObject::getNamedSlotValueUnsafe(parent, runtime, site->_slot16).unboxToHV(runtime);
      }
    }
    if (Cache *cache = cacheFor(runtime)) {
      SHLegacyValue value;
      if (LLVM_LIKELY(find(*cache, source, name, site, value))) return value;
      return getMiss(shr, source, name, site, *cache);
    }
  }
  return _sh_ljs_get_by_id_rjs(shr, source, name, site);
}

/// object[key], where the key is a string that Hermes has made unique.
extern "C" SHLegacyValue hylo_get_by_value(SHRuntime *shr, SHLegacyValue *source, SHLegacyValue *key) {
  if (_sh_ljs_is_object(*source) && toPHV(key)->isString()) {
    Runtime &runtime = getRuntime(shr);
    auto *string = toPHV(key)->getString();
    if (string->isUniqued()) {
      if (Cache *cache = cacheFor(runtime)) {
        SymbolID name = (string->*Strings::name)(runtime);
        SHLegacyValue value;
        if (LLVM_LIKELY(find(*cache, source, name.unsafeGetRaw(), nullptr, value))) return value;
        bool filled = fill(*cache, Handle<JSObject>::vmcast(toPHV(source)), name, false);
        if (filled && find(*cache, source, name.unsafeGetRaw(), nullptr, value)) return value;
      }
    }
  }
  return _sh_ljs_get_by_val_rjs(shr, source, key);
}

/// Fills a site for an own data property of an object that its class describes.
extern "C" void hylo_look(SHRuntime *shr, SHLegacyValue *source, SHSymbolID name, HyloSite *site, bool write) {
  Runtime &runtime = getRuntime(shr);
  Cache *cache = cacheFor(runtime);
  if (!cache) return;
  struct : Locals { PinnedValue<JSObject> self; } lv;
  LocalsRAII locals{runtime, &lv};
  lv.self = vmcast<JSObject>(*toPHV(source));
  Handle<JSObject> self{lv.self};
  const auto symbol = SymbolID::unsafeCreate(name);
  if (!described(runtime, *self) || self->getClass(runtime)->isDictionary() ||
      indexedName(runtime.getIdentifierTable(), symbol, 0)) return;
  NamedPropertyDescriptor desc;
  JSObject *holder = JSObject::getNamedDescriptorUnsafe(self, runtime, symbol, desc);
  if (holder != *self || desc.flags.accessor || desc.flags.internalSetter || (write && !desc.flags.writable)) return;
  site->clazz = reinterpret_cast<SHJSObject *>(*self)->clazz;
  site->slot = desc.slot;
  site->generation = cache->generation;
}

extern "C" uint64_t hylo_fast_generation(SHRuntime *shr) {
  Cache *cache = cacheFor(getRuntime(shr));
  return cache ? cache->generation : 0;
}

/// Checks the mirrored layouts and connects the cache to the collector.
extern "C" void hylo_fast_install(void *vm) {
  Runtime &runtime = *static_cast<Runtime *>(vm);
  if (slotFor(runtime)) return;
#ifdef HYLO_VALUES
  SHRuntime *shr = getSHRuntime(runtime);
  ClassFlags indexLike, frozen;
  indexLike.hasIndexLikeProperties = frozen.frozen = 1;
  if (indexLike._flags != HYLO_INDEX_LIKE || frozen._flags != HYLO_FROZEN) {
    fputs("fast.h has other class flags than this Hermes\n", stderr);
    abort();
  }
  struct : Locals { PinnedValue<JSArray> array; PinnedValue<> element; } lv;
  LocalsRAII locals{runtime, &lv};
  lv.array = runtime.ignoreAllocationFailure(JSArray::create(runtime, 3, 0));
  for (uint32_t i = 0; i < 3; i++) {
    lv.element = HermesValue::encodeTrustedNumberValue(i + 0.5);
    JSArray::setElementAt(lv.array, runtime, i, lv.element);
  }
  for (uint32_t i = 0; i < 4; i++) {
    SHLegacyValue *element = hylo_element(shr, lv.array.getHermesValue(), i);
    if (i < 3 ? !element || element->f64 != i + 0.5 : element != nullptr) {
      fputs("fast.h does not match this Hermes\n", stderr);
      abort();
    }
  }
#endif
  installFloatKernels(runtime);
  auto cache = std::shared_ptr<Cache>(new Cache{runtime, generation.fetch_add(1, std::memory_order_relaxed)});
  CacheSlot *slot = reserveSlot(runtime);
  if (!slot) return;
  try {
    runtime.addCustomWeakRootsFunction([cache](GC *, WeakRootAcceptor &acceptor) {
      cache->generation = generation.fetch_add(1, std::memory_order_relaxed);
      collected(*cache, acceptor);
      COUNT("collections");
    });
    runtime.addShutdownCallback([cache, slot] {
      slot->live.store(nullptr, std::memory_order_release);
      cache->enabled = false;
      slot->owner.store(nullptr, std::memory_order_release);
    });
  } catch (...) {
    cache->enabled = false;
    slot->owner.store(nullptr, std::memory_order_release);
    throw;
  }
  slot->live.store(cache.get(), std::memory_order_release);
}
