// Moves ArrayBuffers between two Hermes runtimes on two threads, as a worker's transfer list
// must: the bytes stay where they are, the sender's buffer is detached, and the memory lives
// until the last owner drops it. Run it with transfer.sh.
#include <hermes/hermes.h>
#include <jsi/jsi.h>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <thread>
using namespace facebook;

static std::atomic<int> freed{0};
struct External : jsi::MutableBuffer {
  uint8_t bytes[1 << 20];
  ~External() override { freed++; }
  size_t size() const override { return sizeof bytes; }
  uint8_t *data() override { return bytes; }
};
static void check(bool ok, const char *what) {
  printf("%s %s\n", ok ? "ok  " : "FAIL", what);
  if (!ok) exit(1);
}
static jsi::Value run(jsi::Runtime &runtime, const char *source) {
  return runtime.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(source), "test");
}
static uint8_t *bytesOf(jsi::Runtime &runtime, const jsi::Value &buffer) {
  return buffer.asObject(runtime).getArrayBuffer(runtime).data(runtime);
}
static jsi::ISerialization &serialization(jsi::Runtime &runtime) {
  auto *found = jsi::castInterface<jsi::ISerialization>(&runtime);
  check(found, "the runtime has ISerialization");
  return *found;
}

int main() {
  auto sender = facebook::hermes::makeHermesRuntime();
  jsi::Runtime &a = *sender;
  a.global().setProperty(a, "external", jsi::ArrayBuffer(a, std::make_shared<External>()));
  run(a, "var own = new ArrayBuffer(64 << 20); var view = new Uint8Array(own, 8, 100);"
         "view[3] = 77; new Uint8Array(external)[5] = 55;");
  uint8_t *own = bytesOf(a, a.global().getProperty(a, "own"));
  uint8_t *external = bytesOf(a, a.global().getProperty(a, "external"));
  auto &from = serialization(a);
  std::unique_ptr<jsi::Serialized> message = from.serializeWithTransfer(
      run(a, "({view: view, own: own, external: external})"),
      run(a, "[own, external]").asObject(a).asArray(a));
  check(run(a, "own.byteLength === 0 && external.byteLength === 0 && view.length === 0").getBool(),
        "the sender's buffers and view are detached");
  bool threw = false;
  try {
    from.serializeWithTransfer(jsi::Value(1), run(a, "[own]").asObject(a).asArray(a));
  } catch (const jsi::JSIException &) {
    threw = true;
  }
  check(threw, "a detached buffer cannot be sent again");
  sender.reset();
  check(freed == 0, "the memory survives the sender's runtime");
  std::thread([&] {
    auto receiver = facebook::hermes::makeHermesRuntime();
    jsi::Runtime &b = *receiver;
    jsi::Array got = serialization(b).deserializeWithTransfer(message);
    b.global().setProperty(b, "got", got.getValueAtIndex(b, 0));
    check(run(b, "got.view[3] === 77 && got.view.buffer === got.own && got.view.byteOffset === 8 &&"
                 "got.own.byteLength === 64 << 20 && new Uint8Array(got.external)[5] === 55").getBool(),
          "the other thread has the values and the view");
    check(bytesOf(b, run(b, "got.own")) == own, "a buffer of JavaScript's own kept its address");
    check(bytesOf(b, run(b, "got.external")) == external, "a buffer of native memory kept its address");
  }).join();
  check(freed == 1, "the native memory is freed once, after the receiver");
  auto last = facebook::hermes::makeHermesRuntime();
  printf("SharedArrayBuffer: %s, Atomics: %s\n",
         run(*last, "typeof SharedArrayBuffer").asString(*last).utf8(*last).c_str(),
         run(*last, "typeof Atomics").asString(*last).utf8(*last).c_str());
}
