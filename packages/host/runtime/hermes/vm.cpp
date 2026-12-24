// Two functions that JSI cannot express, or not fast enough. Compile with -fno-rtti.
#include "native.h"
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArrayBuffer.h>
#include <hermes/VM/JSDataView.h>
#include <hermes/VM/JSTypedArray.h>
using namespace hermes::vm;

// ptr(bytes, offset = 0), as in bun:ffi. A typed array's bytes do not move.
static CallResult<HermesValue> address(void *, Runtime &runtime) {
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  const uint8_t *data;
  size_t length;
  if (auto *array = dyn_vmcast<JSTypedArrayBase>(args.getArg(0))) {
    if (!array->attached(runtime)) return runtime.raiseTypeError("ptr(): the buffer is detached");
    data = array->data(runtime);
    length = array->getByteLength();
  } else if (auto *view = dyn_vmcast<JSDataView>(args.getArg(0))) {
    if (!view->attached(runtime)) return runtime.raiseTypeError("ptr(): the buffer is detached");
    data = view->getBuffer(runtime)->getDataBlock() + view->byteOffset();
    length = view->byteLength();
  } else if (auto *buffer = dyn_vmcast<JSArrayBuffer>(args.getArg(0))) {
    if (!buffer->attached()) return runtime.raiseTypeError("ptr(): the buffer is detached");
    data = buffer->getDataBlock();
    length = buffer->size();
  } else {
    return runtime.raiseTypeError("ptr() needs a typed array, a DataView or an ArrayBuffer");
  }
  double offset = args.getArg(1).isNumber() ? args.getArg(1).getNumber() : 0;
  if (!(offset >= 0 && offset <= length && offset == (double)(size_t)offset))
    return runtime.raiseRangeError("ptr(): the offset is outside the buffer");
  uintptr_t at = (uintptr_t)data + (size_t)offset;
  if (at >> 53) return runtime.raiseError("ptr(): the address does not fit a number");
  return HermesValue::encodeTrustedNumberValue((double)at);
}

// detach(buffer): structuredClone's transfer list.
static CallResult<HermesValue> detach(void *, Runtime &runtime) {
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  auto buffer = args.dyncastArg<JSArrayBuffer>(0);
  if (!buffer) return runtime.raiseTypeError("detach() needs an ArrayBuffer");
  if (buffer->attached()) JSArrayBuffer::detach(runtime, buffer);
  return HermesValue::encodeUndefinedValue();
}

extern "C" void hylo_install_vm(void *vmRuntime) {
  Runtime &runtime = *static_cast<Runtime *>(vmRuntime);
  GCScope scope(runtime);
  auto add = [&](ASCIIRef text, NativeFunctionPtr call, unsigned parameters) {
    auto name = runtime.getIdentifierTable().getSymbolHandle(runtime, text);
    Handle<NativeFunction> function = NativeFunction::create(
        runtime, runtime.functionPrototype, Runtime::makeNullHandle<Environment>(), nullptr, call,
        **name, parameters, Runtime::makeNullHandle<JSObject>());
    (void)JSObject::putNamed_RJS(runtime.getGlobal(), runtime, **name, function);
  };
  add(createASCIIRef("hyloAddress"), address, 1);
  add(createASCIIRef("hyloDetach"), detach, 1);
}
