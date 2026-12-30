#include <cmath>
#include <cstdint>
#include <limits>
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArrayBuffer.h>
#include <hermes/VM/JSTypedArray.h>

using namespace hermes::vm;
using F32 = JSTypedArray<float, CellKind::Float32ArrayKind>;
using F64 = JSTypedArray<double, CellKind::Float64ArrayKind>;

extern "C" void mask_scalar(float *, const float *, size_t, float, float, float);
extern "C" void mask_vector(float *, const float *, size_t, float, float, float);
extern "C" size_t affine_scalar(double *, const double *, const double *, size_t, double);
extern "C" size_t affine_vector(double *, const double *, const double *, size_t, double);
extern "C" void hylo_install_vm(void *);
#ifdef HYLO_EXISTING_FAST
extern "C" void hylo_fast_install(void *);
#endif

template <typename T, typename Array>
static T *view(HermesValue value, size_t count, Runtime &runtime) {
  auto *array = dyn_vmcast<Array>(value);
  if (!array || !array->attached(runtime) || array->getLength() < count ||
      array->getBuffer(runtime)->external() ||
      !array->hasFastIndexProperties(runtime) || array->getClass(runtime)->isFrozen())
    return nullptr;
  auto *data = array->data(runtime);
  if (reinterpret_cast<uintptr_t>(data) % alignof(T) != 0)
    return nullptr;
  return reinterpret_cast<T *>(data);
}

template <typename T>
static bool safe_pair(const T *out, const T *input, size_t n) {
  const auto a = reinterpret_cast<uintptr_t>(out);
  const auto b = reinterpret_cast<uintptr_t>(input);
  // A pointwise kernel may overwrite its exact input, or independent storage.
  return out && input &&
      (a == b || (a < b ? b - a : a - b) >= n * sizeof(T));
}

template <typename T>
static size_t count_of(HermesValue value) {
  if (!value.isNumber())
    return 0;
  const double n = value.getNumber();
  if (!(n > 0 && n <= UINT32_MAX / sizeof(T) && std::floor(n) == n))
    return 0;
  return static_cast<size_t>(n);
}

static bool finite_float(HermesValue value, float &out) {
  if (!value.isNumber())
    return false;
  const double n = value.getNumber();
  if (!std::isfinite(n) || std::abs(n) > std::numeric_limits<float>::max())
    return false;
  out = static_cast<float>(n);
  return true;
}

static CallResult<HermesValue> mask(void *mode, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  const size_t n = count_of<float>(args.getArg(2));
  float cutoff, high, low;
  if (!n || !finite_float(args.getArg(3), cutoff) ||
      static_cast<double>(cutoff) != args.getArg(3).getNumber() ||
      !finite_float(args.getArg(4), high) || !finite_float(args.getArg(5), low))
    return HermesValue::encodeBoolValue(false);
  float *out = view<float, F32>(args.getArg(0), n, runtime);
  const float *input = view<float, F32>(args.getArg(1), n, runtime);
  if (!safe_pair(out, input, n))
    return HermesValue::encodeBoolValue(false);
  (mode ? mask_vector : mask_scalar)(out, input, n, cutoff, high, low);
  return HermesValue::encodeBoolValue(true);
}

static CallResult<HermesValue> affine(void *mode, Runtime &runtime) {
  const NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  const size_t n = count_of<double>(args.getArg(3));
  const auto scale = args.getArg(4);
  if (!n || !scale.isNumber() || !std::isfinite(scale.getNumber()))
    return HermesValue::encodeTrustedNumberValue(0);
  double *out = view<double, F64>(args.getArg(0), n, runtime);
  const double *input = view<double, F64>(args.getArg(1), n, runtime);
  const double *add = view<double, F64>(args.getArg(2), n, runtime);
  if (!safe_pair(out, input, n) || !safe_pair(out, add, n))
    return HermesValue::encodeTrustedNumberValue(0);
  const size_t done =
      (mode ? affine_vector : affine_scalar)(out, input, add, n, scale.getNumber());
  return HermesValue::encodeTrustedNumberValue(static_cast<double>(done));
}

extern "C" void install_array_vector(void *vm) {
  hylo_install_vm(vm);
#ifdef HYLO_EXISTING_FAST
  hylo_fast_install(vm);
#endif
  auto &runtime = *static_cast<Runtime *>(vm);
  struct : Locals {
    PinnedValue<SymbolID> name;
    PinnedValue<NativeFunction> function;
  } lv;
  LocalsRAII locals(runtime, &lv);
  const auto add = [&](const char *symbol, NativeFunctionPtr call, void *mode, unsigned n) {
    const auto name = createASCIIRef(symbol);
    lv.name = *runtime.getIdentifierTable().getSymbolID(runtime, name, ::hermes::hashString(name));
    lv.function = NativeFunction::create(runtime, mode, call, lv.name.get(), n);
    (void)JSObject::putNamed_RJS(runtime.getGlobal(), runtime, lv.name.get(), lv.function);
  };
  static int vector_mode;
  add("nativeMaskScalar", mask, nullptr, 6);
  add("nativeMaskVector", mask, &vector_mode, 6);
  add("nativeAffineScalar", affine, nullptr, 5);
  add("nativeAffineVector", affine, &vector_mode, 5);
}
