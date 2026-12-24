// The out-of-line part of fast.h: a cache for the property reads that Hermes'
// inline cache cannot hold. Those are getters, prototypes beyond the first,
// properties that do not exist, and places that see several classes of object.
//
// An entry is for one hidden class, one parent and one name. It stays true while
//  - no object in the prototype chain changed its class or its parent. Hermes
//    counts those changes in an epoch, for objects that are marked;
//  - the collector has not run. It moves objects, and can reuse their memory.
// Proxies, host objects and lazy objects are never cached: their class does not
// describe them.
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
#include <hermes/VM/JSRegExp.h>
#include <hermes/VM/Operations.h>
#include <hermes/VM/PropertyAccessor.h>
#include <hermes/VM/StaticHUtils.h>
#include <hermes/VM/StringPrimitive.h>

#define HYLO_FAST_IMPLEMENTATION
#include "fast.h"

#include <cstdio>
#include <cstdlib>
#include <deque>
#include <unordered_map>

using namespace hermes::vm;

static_assert(HYLO_KIND_JSArray == static_cast<int>(CellKind::JSArrayKind));
static_assert(HYLO_KIND_NativeJSFunction == static_cast<int>(CellKind::NativeJSFunctionKind));
static_assert(WritePropertyCacheEntry::kMaxSlot == 0xff);
static_assert(sizeof(HyloArray) <= sizeof(JSArray));

#ifdef HYLO_STATS
#include <map>
#include <string>
static std::map<std::string, long> stats;
static struct Report { ~Report() { for (auto &[k, v] : stats) if (v > 2000 || k[0] == 'c') fprintf(stderr, "%9ld %s\n", v, k.c_str()); } } report;
#define COUNT(text) ++stats[text]
#else
#define COUNT(text)
#endif

extern "C" uint64_t hylo_collections = 1;

namespace {
enum class Kind : uint8_t { Own, Parent, Data, Getter, Undefined };

struct Entry {
  uint64_t stamp = 0;
  const void *clazz = nullptr;
  const void *parent = nullptr;
  JSObject *holder = nullptr;
  const HiddenClass *dictionary = nullptr;
  uint32_t dictionaryCount = 0;
  uint32_t count = 0;
  uint32_t name = 0;
  uint32_t slot = 0;
  Kind kind = Kind::Undefined;
};

constexpr uint32_t kSize = 4096;

/// Opens a protected function of the library.
struct Strings : StringPrimitive {
  static constexpr auto name = &Strings::getUniqueID;
};

struct Cache {
  Runtime *runtime = nullptr;
  Entry entries[kSize];
};
// One runtime on one thread. A product would keep this next to the runtime.
Cache cache;

inline uint64_t stamp(Runtime &runtime) {
  return hylo_collections << 32 | runtime.getParentCacheEpoch();
}

/// Two entries side by side can hold a key.
inline Entry *places(const void *clazz, const void *parent, uint32_t name) {
  uint64_t bits = (reinterpret_cast<uintptr_t>(clazz) >> 3) * 0x9e3779b97f4a7c15u;
  bits ^= (reinterpret_cast<uintptr_t>(parent) >> 3) * 0xc2b2ae3d27d4eb4fu;
  bits += name * 0x165667b19e3779f9u;
  return &cache.entries[bits >> 53 << 1];
}
static_assert(kSize == 2 << (64 - 53));

/// Whether the object's class tells which properties it has.
inline bool described(Runtime &runtime, JSObject *object) {
  auto flags = object->getFlags();
  return !flags.proxyObject && !flags.hostObject && !flags.lazyObject &&
      !object->getClass(runtime)->isDictionaryNoCache();
}

/// Looks the property up, and fills an entry if the answer can be kept.
bool fill(Runtime &runtime, Handle<JSObject> self, SymbolID name) {
#ifdef HYLO_STATS
  {
    Entry &old = *places(self->getClass(runtime), self->getParent(runtime), name.unsafeGetIndex());
    COUNT(old.stamp >> 32 != hylo_collections ? "after a collection"
        : old.stamp != stamp(runtime)          ? "epoch changed"
                                               : "place taken");
    std::string text;
    llvh::SmallVector<char16_t, 32> chars;
    runtime.getIdentifierTable().getStringView(runtime, name).appendUTF16String(chars);
    for (char16_t c : chars) text += static_cast<char>(c);
    if (described(runtime, *self)) COUNT(std::string("shared .") + text);
    if (!described(runtime, *self))
      COUNT((self->getClass(runtime)->isDictionary() ? "dictionary ." : "special .") + text);
  }
#endif
  if (!described(runtime, *self)) return false;
  NamedPropertyDescriptor desc;
  JSObject *holder = JSObject::getNamedDescriptorUnsafe(self, runtime, name, desc);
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
    for (JSObject *object = self->getParent(runtime); object; object = object->getParent(runtime)) {
      object->setCachedUsingEpoch();
      if (object == holder) break;
    }
  }
  const HiddenClass *clazz = self->getClass(runtime);
  const void *parent = self->getParent(runtime);
  Entry *pair = places(clazz, parent, name.unsafeGetIndex());
  if (pair[0].stamp == stamp(runtime)) pair[1] = pair[0]; // The older one goes.
  Entry &entry = pair[0];
  // An own property is in the object at hand, not in the one that filled the entry.
  JSObject *other = holder == *self ? nullptr : holder;
  entry = {stamp(runtime), clazz, parent, other, dictionary, dictionary ? dictionary->getNumProperties() : 0,
           clazz->getNumProperties(), name.unsafeGetIndex(), desc.slot, Kind::Undefined};
  if (holder)
    entry.kind = desc.flags.accessor ? Kind::Getter
        : holder == *self            ? Kind::Own
        : holder == parent           ? Kind::Parent
                                     : Kind::Data;
  return true;
}

SHLegacyValue call(Runtime &runtime, Callable *getter, const SHLegacyValue *receiver) {
  if (auto *function = llvh::dyn_cast<NativeJSFunction>(getter)) {
    ScopedNativeCallFrame frame{runtime, 0, getter, false, *toPHV(receiver)};
    if (LLVM_LIKELY(!frame.overflowed()))
      return NativeJSFunction::_legacyCall(getSHRuntime(runtime), function);
  }
  CallResult<PseudoHandle<>> result{ExecutionStatus::EXCEPTION};
  {
    GCScopeMarkerRAII marker{runtime};
    result = Callable::executeCall0(runtime.makeHandle(getter), runtime, Handle<>(toPHV(receiver)));
  }
  if (LLVM_UNLIKELY(result == ExecutionStatus::EXCEPTION)) _sh_throw_current(getSHRuntime(runtime));
  return result->getHermesValue();
}

/// Answers from the cache. False if it has no answer.
inline bool find(
    Runtime &runtime, const SHLegacyValue *source, uint32_t name, SHReadPropertyCacheEntry *site,
    SHLegacyValue &value) {
  auto *object = static_cast<JSObject *>(toPHV(source)->getObject());
  const HiddenClass *clazz = object->getClass(runtime);
  const void *parent = object->getParent(runtime);
  Entry *pair = places(clazz, parent, name);
  if (pair->clazz != clazz || pair->name != name || pair->parent != parent) ++pair;
  Entry &entry = *pair;
  if (entry.clazz != clazz || entry.name != name || entry.parent != parent || entry.stamp != stamp(runtime) ||
      entry.count != clazz->getNumProperties())
    return false;
  if (entry.dictionary && entry.dictionary->getNumProperties() != entry.dictionaryCount) return false;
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
        site->_slot16 = entry.slot;
      }
      break;
    case Kind::Parent:
    case Kind::Data:
      holder = entry.holder;
      break;
  }
  value = JSObject::getNamedSlotValueUnsafe(holder, runtime, entry.slot).unboxToHV(runtime);
  return true;
}
} // namespace

extern "C" SHLegacyValue hylo_get(
    SHRuntime *shr, const SHLegacyValue *source, SHSymbolID name, SHReadPropertyCacheEntry *site) {
  if (LLVM_LIKELY(_sh_ljs_is_object(*source))) {
    Runtime &runtime = getRuntime(shr);
    SHLegacyValue value;
    if (LLVM_LIKELY(find(runtime, source, name, site, value))) return value;
    bool filled;
    {
      GCScopeMarkerRAII marker{runtime};
      filled = fill(runtime, Handle<JSObject>::vmcast(toPHV(source)), SymbolID::unsafeCreate(name));
    }
    if (filled && find(runtime, source, name, site, value)) return value;
  }
  return _sh_ljs_get_by_id_rjs(shr, source, name, site);
}

/// object[key], where the key is a string that Hermes has made unique.
extern "C" SHLegacyValue hylo_get_by_value(SHRuntime *shr, SHLegacyValue *source, SHLegacyValue *key) {
  if (_sh_ljs_is_object(*source) && toPHV(key)->isString()) {
    Runtime &runtime = getRuntime(shr);
    auto *string = toPHV(key)->getString();
    if (string->isUniqued()) {
      SymbolID name = (string->*Strings::name)(runtime);
      SHLegacyValue value;
      if (LLVM_LIKELY(find(runtime, source, name.unsafeGetIndex(), nullptr, value))) return value;
      if (!toArrayIndex(string)) {
        bool filled;
        {
          GCScopeMarkerRAII marker{runtime};
          filled = fill(runtime, Handle<JSObject>::vmcast(toPHV(source)), name);
        }
        if (filled && find(runtime, source, name.unsafeGetIndex(), nullptr, value)) return value;
      }
    }
  }
  return _sh_ljs_get_by_val_rjs(shr, source, key);
}

/// Fills a site for an own data property of an object that its class describes.
extern "C" void hylo_look(SHRuntime *shr, SHLegacyValue *source, SHSymbolID name, HyloSite *site, bool write) {
  Runtime &runtime = getRuntime(shr);
  struct : Locals { PinnedValue<JSObject> self; } lv;
  LocalsRAII locals{runtime, &lv};
  lv.self = vmcast<JSObject>(*toPHV(source));
  Handle<JSObject> self{lv.self};
  if (!described(runtime, *self) || self->getClass(runtime)->isDictionary()) return;
  NamedPropertyDescriptor desc;
  JSObject *holder = JSObject::getNamedDescriptorUnsafe(self, runtime, SymbolID::unsafeCreate(name), desc);
  if (holder != *self || desc.flags.accessor || desc.flags.internalSetter || (write && !desc.flags.writable)) return;
  site->clazz = reinterpret_cast<SHJSObject *>(*self)->clazz;
  site->slot = desc.slot;
  site->collections = hylo_collections;
}

/// A regular expression literal. Hermes compiles its pattern each time the code
/// reaches it. This compiles it once, into an object that no code sees, and Hermes'
/// own constructor for a copy of a RegExp shares the result.
static std::unordered_map<uint64_t, size_t> literals;
static std::deque<PinnedHermesValue> compiled; // Its elements do not move.

extern "C" SHLegacyValue hylo_regexp(SHRuntime *shr, SHSymbolID pattern, SHSymbolID flags) {
  Runtime &runtime = getRuntime(shr);
  uint64_t key = static_cast<uint64_t>(pattern) << 32 | flags;
  auto found = literals.find(key);
  if (found == literals.end()) {
    // It throws when the pattern is wrong.
    SHLegacyValue first = _sh_ljs_create_regexp(shr, pattern, flags);
    compiled.emplace_back(*toPHV(&first));
    found = literals.emplace(key, compiled.size() - 1).first;
  }
  auto made = [&]() -> CallResult<HermesValue> {
    GCScopeMarkerRAII marker{runtime};
    Handle<JSRegExp> copy = runtime.makeHandle(JSRegExp::create(runtime));
    auto text = runtime.makeHandle(runtime.getStringPrimFromSymbolID(SymbolID::unsafeCreate(flags)));
    if (JSRegExp::initialize(copy, runtime, Handle<JSRegExp>::vmcast(&compiled[found->second]), text) ==
        ExecutionStatus::EXCEPTION)
      return ExecutionStatus::EXCEPTION;
    return copy.getHermesValue();
  }();
  if (LLVM_UNLIKELY(made == ExecutionStatus::EXCEPTION)) _sh_throw_current(shr);
  return *made;
}

/// Checks the mirrored layouts and connects the cache to the collector.
extern "C" void hylo_fast_install(void *vm) {
  Runtime &runtime = *static_cast<Runtime *>(vm);
  SHRuntime *shr = getSHRuntime(runtime);
  cache.runtime = &runtime;
  runtime.addCustomRootsFunction([](GC *, RootAcceptor &acceptor) {
    ++hylo_collections;
    COUNT("collections");
    for (auto &expression : compiled) acceptor.accept(expression);
  });
#ifdef HYLO_VALUES
  GCScope scope{runtime};
  auto array = runtime.ignoreAllocationFailure(JSArray::create(runtime, 3, 0));
  Handle<JSArray> handle = runtime.makeHandle(std::move(array));
  for (uint32_t i = 0; i < 3; i++)
    JSArray::setElementAt(handle, runtime, i, runtime.makeHandle(HermesValue::encodeTrustedNumberValue(i + 0.5)));
  for (uint32_t i = 0; i < 4; i++) {
    SHLegacyValue *element = hylo_element(shr, handle.getHermesValue(), i);
    if (i < 3 ? !element || element->f64 != i + 0.5 : element != nullptr) {
      fputs("fast.h does not match this Hermes\n", stderr);
      abort();
    }
  }
#endif
}
