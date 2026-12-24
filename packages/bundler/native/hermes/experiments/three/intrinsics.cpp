// Matrix4.compose and Matrix4.multiplyMatrices in C++, for untyped three.js. Each
// returns false, and has changed nothing, unless its arrays hold 16 numbers.
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArray.h>
#include <hermes/VM/static_h.h>
using namespace hermes::vm;

static bool read(Runtime &runtime, const HermesValue &value, double (&out)[16]) {
  auto *array = dyn_vmcast<JSArray>(value);
  if (!array || array->getEndIndex() != 16 || array->getBeginIndex() != 0) return false;
  for (unsigned i = 0; i < 16; ++i) {
    SmallHermesValue element = array->at(runtime, i);
    if (!element.isNumber()) return false;
    out[i] = element.getNumber(runtime);
  }
  return true;
}
static void write(Runtime &runtime, const HermesValue &value, const double (&in)[16]) {
  auto *array = vmcast<JSArray>(value);
  for (unsigned i = 0; i < 16; ++i)
    JSArray::unsafeSetExistingElementAt(
        array, runtime, i, SmallHermesValue::encodeNumberValue(in[i], runtime));
}

static CallResult<HermesValue> multiply(void *, Runtime &runtime) {
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  double a[16], b[16], t[16];
  if (!read(runtime, args.getArg(0), a) || !read(runtime, args.getArg(1), b) ||
      !read(runtime, args.getArg(2), t))
    return HermesValue::encodeBoolValue(false);
// The order of additions is that of three.js, so every bit is the same
// when it is compiled with -ffp-contract=off.
  for (int column = 0; column < 4; ++column)
    for (int row = 0; row < 4; ++row)
      t[column * 4 + row] = a[row] * b[column * 4] + a[row + 4] * b[column * 4 + 1] +
          a[row + 8] * b[column * 4 + 2] + a[row + 12] * b[column * 4 + 3];
  write(runtime, args.getArg(2), t);
  return HermesValue::encodeBoolValue(true);
}

// compose(elements, px, py, pz, qx, qy, qz, qw, sx, sy, sz)
static CallResult<HermesValue> compose(void *, Runtime &runtime) {
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  double v[11], t[16];
  for (unsigned i = 1; i < 11; ++i) {
    if (!args.getArg(i).isNumber()) return HermesValue::encodeBoolValue(false);
    v[i] = args.getArg(i).getNumber();
  }
  if (!read(runtime, args.getArg(0), t)) return HermesValue::encodeBoolValue(false);
  double x = v[4], y = v[5], z = v[6], w = v[7], sx = v[8], sy = v[9], sz = v[10];
  double x2 = x + x, y2 = y + y, z2 = z + z;
  double xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  double wx = w * x2, wy = w * y2, wz = w * z2;
  double out[16] = {
      (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
      (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
      (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
      v[1], v[2], v[3], 1};
  write(runtime, args.getArg(0), out);
  return HermesValue::encodeBoolValue(true);
}

extern "C" void three_install(void *vmRuntime) {
  Runtime &runtime = *static_cast<Runtime *>(vmRuntime);
  GCScope scope(runtime);
  auto add = [&](const char *text, NativeFunctionPtr function, unsigned count) {
    auto name = runtime.getIdentifierTable().getSymbolHandle(
        runtime, ASCIIRef(text, strlen(text)));
    (void)JSObject::putNamed_RJS(runtime.getGlobal(), runtime, **name,
        NativeFunction::create(runtime, runtime.functionPrototype,
            Runtime::makeNullHandle<Environment>(), nullptr, function, **name, count,
            Runtime::makeNullHandle<JSObject>()));
  };
  add("nativeMultiply", multiply, 3);
  add("nativeCompose", compose, 11);
}
