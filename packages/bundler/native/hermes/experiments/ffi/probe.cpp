#include "probe.h"
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSDataView.h>
#include <hermes/VM/JSTypedArray.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#endif
#include <cstring>
#include <mutex>
#include <queue>
#include <thread>

extern "C" double probe_add(double a, double b) { return a + b; }

extern "C" double probe_sum(const float *values, uint32_t count) {
  double sum = 0;
  for (uint32_t i = 0; i < count; ++i) sum += values[i];
  return sum;
}

extern "C" uint32_t probe_length(const char *text) { return (uint32_t)strlen(text); }

extern "C" char *probe_system(void) {
  static char name[] =
#if defined(__ANDROID__)
      "android";
#elif TARGET_OS_SIMULATOR
      "ios-simulator";
#elif TARGET_OS_IPHONE
      "ios";
#else
      "macos";
#endif
  return name;
}

// ptr(view), as in bun:ffi. extern_c cannot take a JavaScript object, so
// this is a native function of the VM. The number that it returns has the
// address as its 64 bits, which is how Static Hermes represents c_ptr. That
// also holds Android's tagged heap addresses, which are above 2^53.
static hermes::vm::CallResult<hermes::vm::HermesValue> address(void *, hermes::vm::Runtime &runtime) {
  using namespace hermes::vm;
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  auto *array = dyn_vmcast<JSTypedArrayBase>(args.getArg(0));
  if (auto *view = dyn_vmcast<JSDataView>(args.getArg(0)))
    return HermesValue::fromRaw(_sh_ljs_native_pointer(
        view->getBuffer(runtime)->getDataBlock() + view->byteOffset()).raw);
  if (!array) return runtime.raiseTypeError("ptr() needs a typed array or a DataView");
  return HermesValue::fromRaw(_sh_ljs_native_pointer(array->data(runtime)).raw);
}

extern "C" void probe_install(void *vmRuntime) {
  using namespace hermes::vm;
  Runtime &runtime = *static_cast<Runtime *>(vmRuntime);
  GCScope scope(runtime);
  auto name = runtime.getIdentifierTable().getSymbolHandle(
      runtime, createASCIIRef("ptr"));
  Handle<NativeFunction> function = NativeFunction::create(
      runtime, runtime.functionPrototype, Runtime::makeNullHandle<Environment>(), nullptr,
      address, **name, 1, Runtime::makeNullHandle<JSObject>());
  (void)JSObject::putNamed_RJS(runtime.getGlobal(), runtime, **name, function);
}

// The callback comes on a thread of its own, as wgpu's or SDL's may.
static std::mutex lock;
static std::queue<uint32_t> done;
extern "C" void probe_start(uint32_t id) {
  std::thread([id] {
    std::lock_guard<std::mutex> guard(lock);
    done.push(id);
  }).detach();
}
extern "C" int32_t probe_next(uint32_t *out) {
  std::lock_guard<std::mutex> guard(lock);
  if (done.empty()) return 0;
  out[0] = done.front();
  out[1] = 1;
  done.pop();
  return 1;
}
