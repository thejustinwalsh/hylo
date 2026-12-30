// Implementation of the private numeric-loop entry points installed by fast.cpp.
#pragma once

#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArrayBuffer.h>
#include <hermes/VM/JSTypedArray.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>

namespace {
using namespace hermes::vm;

#if defined(__aarch64__) && !defined(__FAST_MATH__)
using F32 = JSTypedArray<float, CellKind::Float32ArrayKind>;
using F64 = JSTypedArray<double, CellKind::Float64ArrayKind>;

bool uint32Arg(HermesValue value, uint32_t &out) {
  return value.isNumber() && sh_tryfast_f64_to_u32(value.getNumber(), out);
}

JSTypedArrayBase *floatArrayBrand(HermesValue value, HermesValue width) {
  if (!width.isNumber()) return nullptr;
  const double bits = width.getNumber();
  if (bits == 32) return dyn_vmcast<F32>(value);
  if (bits == 64) return dyn_vmcast<F64>(value);
  return nullptr;
}

// The pinned VM has fixed, unshared ArrayBuffers. External storage can be
// touched by host code, so only use internal backing in these kernels.
bool usableFloatRange(
    JSTypedArrayBase *array, Runtime &runtime, uint32_t start, uint32_t count) {
  return array && start <= array->getLength() &&
      count <= array->getLength() - start && array->attached(runtime) &&
      !array->getBuffer(runtime)->external() && array->hasFastIndexProperties(runtime) &&
      !array->getClass(runtime)->isFrozen();
}

template <typename T, typename Array>
T *floatView(HermesValue value, Runtime &runtime, uint32_t start, uint32_t count) {
  auto *array = dyn_vmcast<Array>(value);
  if (!usableFloatRange(array, runtime, start, count)) return nullptr;
  auto *bytes = array->data(runtime);
  if (reinterpret_cast<uintptr_t>(bytes) % alignof(T)) return nullptr;
  return reinterpret_cast<T *>(bytes) + start;
}

template <typename T>
bool independentOrInPlace(T *out, const T *input, uint32_t count) {
  if (!out || !input) return false;
  const uintptr_t a = reinterpret_cast<uintptr_t>(out);
  const uintptr_t b = reinterpret_cast<uintptr_t>(input);
  // Exact overlap preserves pointwise ordering. A shifted view may read a
  // previous iteration's store and must use the original loop.
  return a == b || (a < b ? b - a : a - b) >= size_t{count} * sizeof(T);
}

bool finiteFloatArg(HermesValue value, float &out) {
  if (!value.isNumber()) return false;
  const double number = value.getNumber();
  if (!std::isfinite(number) || std::abs(number) > std::numeric_limits<float>::max()) return false;
  out = static_cast<float>(number);
  return true;
}

void selectFloat32(
    float *out, const float *input, uint32_t count,
    float cutoff, float high, float low) {
  // Comparing against an exact Float32 cutoff has the same ordered result as
  // comparing the widened input to the original JS Number, including NaNs.
  for (size_t i = 0; i < count; ++i)
    out[i] = input[i] > cutoff ? high : low;
}

template <bool Interpolate>
uint32_t mapFloat64(
    double *out, const double *first, const double *second,
    uint32_t count, double factor) {
#ifdef __clang__
#pragma clang fp contract(off)
#pragma clang fp reassociate(off)
#endif
  constexpr size_t tileSize = 64;
  double results[tileSize];
  size_t start = 0;
  while (start < count) {
    const size_t remaining = count - start;
    const size_t width = remaining < tileSize ? remaining : tileSize;
    unsigned hasNaN = 0;
    for (size_t i = 0; i < width; ++i) {
      const double a = first[start + i];
      const double b = second[start + i];
      const double result = Interpolate ? a + (b - a) * factor : a * factor + b;
      results[i] = result;
      hasNaN |= static_cast<unsigned>(std::isnan(result));
    }
    // Keep this tile untouched on NaN so the original JS stores its exact
    // engine-specific NaN bits without replaying a completed in-place tile.
    if (hasNaN) break;
    std::memcpy(out + start, results, width * sizeof(double));
    start += width;
  }
  return static_cast<uint32_t>(start);
}

CallResult<HermesValue> isFloatArray(void *, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  return HermesValue::encodeBoolValue(floatArrayBrand(args.getArg(0), args.getArg(1)) != nullptr);
}

CallResult<HermesValue> canUseFloatArray(void *, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  uint32_t start, count;
  return HermesValue::encodeBoolValue(
      uint32Arg(args.getArg(2), start) && uint32Arg(args.getArg(3), count) &&
      usableFloatRange(floatArrayBrand(args.getArg(0), args.getArg(1)), runtime, start, count));
}

CallResult<HermesValue> float32Mask(void *, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  uint32_t count;
  float cutoff, high, low;
  if (!uint32Arg(args.getArg(2), count) || !count ||
      !finiteFloatArg(args.getArg(3), cutoff) ||
      static_cast<double>(cutoff) != args.getArg(3).getNumber() ||
      !finiteFloatArg(args.getArg(4), high) || !finiteFloatArg(args.getArg(5), low))
    return HermesValue::encodeBoolValue(false);

  NoAllocScope noAlloc(runtime);
  float *out = floatView<float, F32>(args.getArg(0), runtime, 0, count);
  const float *input = floatView<float, F32>(args.getArg(1), runtime, 0, count);
  if (!independentOrInPlace(out, input, count))
    return HermesValue::encodeBoolValue(false);
  selectFloat32(out, input, count, cutoff, high, low);
  return HermesValue::encodeBoolValue(true);
}

template <bool Interpolate>
CallResult<HermesValue> float64Map(void *, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  uint32_t outStart = 0, firstStart = 0, secondStart = 0, count;
  constexpr unsigned firstIndex = Interpolate ? 2 : 1;
  constexpr unsigned secondIndex = Interpolate ? 4 : 2;
  constexpr unsigned countIndex = Interpolate ? 6 : 3;
  const HermesValue factor = args.getArg(countIndex + 1);
  if (!uint32Arg(args.getArg(countIndex), count) || !count ||
      !factor.isNumber() || !std::isfinite(factor.getNumber()))
    return HermesValue::encodeTrustedNumberValue(0);
  if constexpr (Interpolate) {
    if (!uint32Arg(args.getArg(1), outStart) ||
        !uint32Arg(args.getArg(3), firstStart) ||
        !uint32Arg(args.getArg(5), secondStart))
      return HermesValue::encodeTrustedNumberValue(0);
  }

  NoAllocScope noAlloc(runtime);
  double *out = floatView<double, F64>(args.getArg(0), runtime, outStart, count);
  const double *first = floatView<double, F64>(args.getArg(firstIndex), runtime, firstStart, count);
  const double *second = floatView<double, F64>(args.getArg(secondIndex), runtime, secondStart, count);
  if (!independentOrInPlace(out, first, count) || !independentOrInPlace(out, second, count))
    return HermesValue::encodeTrustedNumberValue(0);
  return HermesValue::encodeTrustedNumberValue(
      mapFloat64<Interpolate>(out, first, second, count, factor.getNumber()));
}

void installFloatKernels(Runtime &runtime) {
  struct : Locals {
    PinnedValue<SymbolID> name;
    PinnedValue<NativeFunction> function;
  } lv;
  LocalsRAII locals(runtime, &lv);
  auto global = runtime.getGlobal();
  auto flags = DefinePropertyFlags::getNewNonEnumerableFlags();
  flags.writable = flags.configurable = 0;
  const struct {
    const char *name;
    NativeFunctionPtr call;
    unsigned arity;
  } entries[] = {
    {"__hyloIsFloatArray", isFloatArray, 2},
    {"__hyloCanUseFloatArray", canUseFloatArray, 4},
    {"__hyloF32Mask", float32Mask, 6},
    {"__hyloF64Affine", float64Map<false>, 5},
    {"__hyloF64Lerp", float64Map<true>, 8},
  };
  for (const auto &entry : entries) {
    const auto name = createASCIIRef(entry.name);
    lv.name = runtime.ignoreAllocationFailure(
        runtime.getIdentifierTable().getSymbolID(runtime, name, ::hermes::hashString(name)));
    NamedPropertyDescriptor desc;
    if (JSObject::getOwnNamedDescriptor(global, runtime, lv.name.get(), desc)) {
      const auto *existing = dyn_vmcast<NativeFunction>(
          JSObject::getNamedSlotValueUnsafe(*global, runtime, desc).unboxToHV(runtime));
      if (existing && existing->getFunctionPtr() == entry.call && !desc.flags.accessor &&
          !desc.flags.writable && !desc.flags.enumerable && !desc.flags.configurable)
        continue; // The property cache can be reinstalled after a full table.
      fputs("Conflicting private Static Hermes numeric-loop entry\n", stderr);
      abort();
    }
    lv.function = NativeFunction::create(runtime, nullptr, entry.call, lv.name.get(), entry.arity);
    if (!runtime.ignoreAllocationFailure(
            JSObject::defineOwnProperty(global, runtime, lv.name.get(), flags, lv.function))) {
      fputs("Could not install the private Static Hermes numeric-loop entry\n", stderr);
      abort();
    }
  }
}
#else
void installFloatKernels(Runtime &) {}
#endif

} // namespace
