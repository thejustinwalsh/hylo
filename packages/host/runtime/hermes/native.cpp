// The native half of the Hermes runtime preset: the program's loop, and what
// the JavaScript half cannot do. It gives one object, `hyloHermes`.
#include "native.h"
#include "ada.h"
#include "net.h"
#include "stream.h"
#include "system.h"
#include <utility>
#include <atomic>
#include <hermes/hermes.h>
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <unistd.h>
#include <cstdlib>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#ifdef __ANDROID__
#include <android/log.h>
#include <malloc.h>
#else
#include <TargetConditionals.h>
#endif

namespace jsi = facebook::jsi;
using jsi::Runtime;
using jsi::Value;

#ifdef HYLO_DEV
#include <hermes/cdp/CDPAgent.h>
#include <hermes/cdp/CDPDebugAPI.h>
#endif

namespace {

/** When this page started, in milliseconds after the program. */
std::atomic<double> pageStarted = 0;
double now() {
  using namespace std::chrono;
  static const auto start = steady_clock::now();
  return duration<double, std::milli>(steady_clock::now() - start).count() - pageStarted;
}

void print(bool error, const std::string &text) {
#ifdef __ANDROID__
  __android_log_print(error ? ANDROID_LOG_ERROR : ANDROID_LOG_INFO, "hylo", "%s", text.c_str());
#endif
  FILE *stream = error ? stderr : stdout;
  fwrite(text.data(), 1, text.size(), stream);
  fputc('\n', stream);
  fflush(stream);
}

struct Bytes : jsi::MutableBuffer {
  std::vector<uint8_t> bytes;
  size_t size() const override { return bytes.size(); }
  uint8_t *data() override { return bytes.data(); }
};
// Memory that C owns. The caller must not read it after C frees it, as in bun:ffi.
struct Foreign : jsi::MutableBuffer {
  uint8_t *start;
  size_t length;
  size_t size() const override { return length; }
  uint8_t *data() override { return start; }
};

/** The bytes of an ArrayBuffer. The JavaScript half passes no views. */
std::pair<uint8_t *, size_t> bytesOf(Runtime &rt, const Value &value) {
  auto buffer = value.asObject(rt).getArrayBuffer(rt);
  return {buffer.data(rt), buffer.size(rt)};
}
Value number(uint64_t value) { return Value(static_cast<double>(value)); }
Value pointer(Runtime &rt, uint64_t value) {
  if (value >> 53) throw jsi::JSError(rt, "A native address does not fit a number. It has a heap tag");
  return number(value);
}

// ---- Callbacks: C function pointers that call a JavaScript function ---------

struct Callback {
  Runtime *rt = nullptr;
  std::unique_ptr<jsi::Function> function;
};
constexpr int slots = 32;
/** Each thread that runs JavaScript has its own. */
thread_local Callback callbacks[slots];

Value toValue(Runtime &, uint32_t value) { return Value(static_cast<double>(value)); }
Value toValue(Runtime &rt, void *value) { return pointer(rt, reinterpret_cast<uintptr_t>(value)); }
Value toValue(Runtime &rt, uint64_t value) { return Value(rt, jsi::BigInt::fromUint64(rt, value)); }

template <class R, class... A> struct Signature {
  template <int slot> static R call(A... args) {
    Callback &callback = callbacks[slot];
    if (!callback.function) {
      print(true, "A native library called a callback that is closed, or from another thread");
      return R();
    }
    Runtime &rt = *callback.rt;
    // C is on the stack, so no error may pass this function.
    try {
      Value result = callback.function->call(rt, toValue(rt, args)...);
      if constexpr (std::is_same_v<R, bool>) return result.isBool() && result.getBool();
    } catch (const std::exception &error) {
      print(true, std::string("Uncaught error in a native callback: ") + error.what());
    }
    return R();
  }
  template <int... I> static void *at(int slot, std::integer_sequence<int, I...>) {
    static void *const table[] = {reinterpret_cast<void *>(&call<I>)...};
    return table[slot];
  }
  static void *at(int slot) { return at(slot, std::make_integer_sequence<int, slots>()); }
};

// The signatures of wgpu-bun's and dom.ts's callbacks. A new one needs a line here.
void *entry(const std::string &signature, int slot) {
  using p = void *;
  using u = uint32_t;
  using l = uint64_t;
  if (signature == "u32,ptr,ptr,u64,u64,u64") return Signature<void, u, p, p, l, l, l>::at(slot);
  if (signature == "u32,ptr,u64,u64,u64") return Signature<void, u, p, l, l, l>::at(slot);
  if (signature == "u32,u32,ptr,u64,u64,u64") return Signature<void, u, u, p, l, l, l>::at(slot);
  if (signature == "ptr,u32,ptr,u64,u64,u64") return Signature<void, p, u, p, l, l, l>::at(slot);
  if (signature == "ptr,u64,u32,u32,ptr,u64:bool") return Signature<bool, p, l, u, u, p, l>::at(slot);
  return nullptr;
}

// ---- URLs -------------------------------------------------------------------

jsi::String text(Runtime &rt, std::string_view value) {
  return jsi::String::createFromUtf8(rt, reinterpret_cast<const uint8_t *>(value.data()), value.size());
}
Value parts(Runtime &rt, const ada::url_aggregator &url) {
  return Value(rt, jsi::Array::createWithElements(
      rt, text(rt, url.get_href()), text(rt, url.get_origin()), text(rt, url.get_protocol()),
      text(rt, url.get_username()), text(rt, url.get_password()), text(rt, url.get_host()),
      text(rt, url.get_hostname()), text(rt, url.get_port()), text(rt, url.get_pathname()),
      text(rt, url.get_search()), text(rt, url.get_hash())));
}

// ---- The object -------------------------------------------------------------

std::string files;
// location.reload() ends this page and its runtime, and hylo_start runs again in the same program.
/** How many pages this program had before. */
int page = 0;
/** What a page left for itself, and what the next one gets. */
std::optional<std::string> resume, next;

/** The folder that stands for the files inside an APK, as in an Android web view. */
const std::string packed = "/android_asset/";

std::optional<std::vector<uint8_t>> readFile(const std::string &path) {
  if (path.compare(0, packed.size(), packed) == 0) return hyloPackedFile(path.substr(packed.size()));
  std::ifstream stream(path, std::ios::binary | std::ios::ate);
  if (!stream) return std::nullopt;
  std::error_code error;
  // A folder opens too.
  if (std::filesystem::is_directory(path, error)) return std::nullopt;
  const std::streamoff size = stream.tellg();
  if (size < 0) return std::nullopt;
  std::vector<uint8_t> bytes(static_cast<size_t>(size));
  stream.seekg(0);
  if (!stream.read(reinterpret_cast<char *>(bytes.data()), size)) return std::nullopt;
  return bytes;
}
Value reason(Runtime &rt, const std::error_code &error) {
  return error ? Value(rt, text(rt, error.message())) : Value();
}

using Host = Value (*)(Runtime &, const Value *, size_t);
void add(Runtime &rt, jsi::Object &object, const char *name, unsigned count, Host host) {
  object.setProperty(rt, name, jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, name), count,
      [host, name, count](Runtime &rt, const Value &, const Value *args, size_t given) {
        if (given < count) throw jsi::JSError(rt, std::string(name) + ": too few arguments");
        return host(rt, args, given);
      }));
}

#ifdef HYLO_DEV
#include "dev-channel.h"
#include "dev-inspector.h"
#endif

#include "net-js.h"
#include "stream-js.h"

void install(Runtime &rt) {
  jsi::Object native(rt);
  native.setProperty(rt, "page", page);
  if (resume) native.setProperty(rt, "resume", text(rt, *resume));
  // restart(text): the page ends after this turn, and starts again with the text as `resume`.
  add(rt, native, "restart", 1, [](Runtime &rt, const Value *args, size_t) {
    next = args[0].asString(rt).utf8(rt);
    return Value();
  });
  add(rt, native, "restarts", 0, [](Runtime &, const Value *, size_t) { return Value(next.has_value()); });
  // Without the clean-up of exit(), which other threads would still need.
  add(rt, native, "exit", 0, [](Runtime &, const Value *, size_t) -> Value {
    fflush(nullptr);
    _exit(0);
  });
  add(rt, native, "now", 0, [](Runtime &, const Value *, size_t) { return Value(now()); });
  add(rt, native, "print", 2, [](Runtime &rt, const Value *args, size_t) {
    print(args[0].getBool(), args[1].asString(rt).utf8(rt));
#ifdef HYLO_DEV
    if (Inspector::current) Inspector::current->log(args[0].getBool(), args[1].asString(rt).utf8(rt));
#endif
    return Value();
  });
  add(rt, native, "parallelism", 0, [](Runtime &, const Value *, size_t) {
    return number(std::max(1u, std::thread::hardware_concurrency()));
  });
  add(rt, native, "env", 1, [](Runtime &rt, const Value *args, size_t) {
    const char *value = getenv(args[0].asString(rt).utf8(rt).c_str());
    return value ? Value(rt, text(rt, value)) : Value();
  });
  add(rt, native, "files", 0,
      [](Runtime &rt, const Value *, size_t) { return Value(rt, text(rt, files)); });
  // The bytes of a file, or undefined. The JavaScript half checks the folder.
  add(rt, native, "readFile", 1, [](Runtime &rt, const Value *args, size_t) {
    auto bytes = readFile(args[0].asString(rt).utf8(rt));
    if (!bytes) return Value();
    auto result = std::make_shared<Bytes>();
    result->bytes = std::move(*bytes);
    return Value(rt, jsi::ArrayBuffer(rt, std::move(result)));
  });
  add(rt, native, "exists", 1, [](Runtime &rt, const Value *args, size_t) {
    std::error_code error;
    return Value(std::filesystem::exists(args[0].asString(rt).utf8(rt), error));
  });
  // These three return the reason of a failure, or undefined.
  add(rt, native, "writeFile", 2, [](Runtime &rt, const Value *args, size_t) {
    auto [data, size] = bytesOf(rt, args[1]);
    std::ofstream stream(args[0].asString(rt).utf8(rt), std::ios::binary | std::ios::trunc);
    stream.write(reinterpret_cast<const char *>(data), size);
    stream.close();
    return reason(rt, stream ? std::error_code() : std::error_code(errno, std::generic_category()));
  });
  add(rt, native, "makeFolder", 1, [](Runtime &rt, const Value *args, size_t) {
    std::error_code error;
    std::filesystem::create_directories(args[0].asString(rt).utf8(rt), error);
    return reason(rt, error);
  });
  add(rt, native, "rename", 2, [](Runtime &rt, const Value *args, size_t) {
    std::error_code error;
    std::filesystem::rename(args[0].asString(rt).utf8(rt), args[1].asString(rt).utf8(rt), error);
    return reason(rt, error);
  });
  add(rt, native, "dataFolder", 0,
      [](Runtime &rt, const Value *, size_t) { return Value(rt, text(rt, hyloDataFolder())); });
  add(rt, native, "cacheFolder", 0,
      [](Runtime &rt, const Value *, size_t) { return Value(rt, text(rt, hyloCacheFolder())); });
  add(rt, native, "hash", 2, [](Runtime &rt, const Value *args, size_t) {
    auto *data = reinterpret_cast<const uint8_t *>(static_cast<uintptr_t>(args[0].getNumber()));
    uint64_t hash = 0xcbf29ce484222325;
    for (size_t i = 0, size = static_cast<size_t>(args[1].getNumber()); i < size; i++)
      hash = (hash ^ data[i]) * 0x100000001b3;
    char digits[17];
    snprintf(digits, sizeof digits, "%016llx", static_cast<unsigned long long>(hash));
    return Value(rt, text(rt, digits));
  });
  if (hyloCanDigest()) {
    add(rt, native, "sha256", 1, [](Runtime &rt, const Value *args, size_t) {
      auto [data, size] = bytesOf(rt, args[0]);
      auto result = std::make_shared<Bytes>();
      result->bytes = hyloSha256(data, size);
      if (result->bytes.empty()) throw jsi::JSError(rt, "SHA-256 failed");
      return Value(rt, jsi::ArrayBuffer(rt, std::move(result)));
    });
  }
  // The system's generator. It has no failure to report on these systems.
  add(rt, native, "random", 1, [](Runtime &rt, const Value *args, size_t) {
    auto [data, size] = bytesOf(rt, args[0]);
    arc4random_buf(data, size);
    return Value();
  });
  add(rt, native, "locale", 0,
      [](Runtime &rt, const Value *, size_t) { return Value(rt, text(rt, hyloLocale())); });
  add(rt, native, "compactNumber", 5, [](Runtime &rt, const Value *args, size_t) {
    auto whole = [&](int index) { return static_cast<int>(args[index].asNumber()); };
    return Value(rt, text(rt, hyloCompactNumber(args[0].asNumber(), args[1].asString(rt).utf8(rt), whole(2), whole(3), whole(4))));
  });

  add(rt, native, "plural", 2, [](Runtime &rt, const Value *args, size_t) {
    return Value(rt, text(rt, hyloPlural(args[0].asNumber(), args[1].asString(rt).utf8(rt))));
  });

  add(rt, native, "read", 2, [](Runtime &rt, const Value *args, size_t) {
    const auto *from = static_cast<const uint8_t *>(hylo_word(args[1].asNumber()));
    if (reinterpret_cast<uintptr_t>(from) < 4096) throw jsi::JSError(rt, "read: a null address");
    auto load = [&](auto value) {
      memcpy(&value, from, sizeof value);
      return value;
    };
    switch (static_cast<int>(args[0].asNumber())) {
      case 0: return pointer(rt, load(uint64_t()));
      case 1: return Value(rt, jsi::BigInt::fromUint64(rt, load(uint64_t())));
      case 2: return Value(rt, jsi::BigInt::fromInt64(rt, load(int64_t())));
      case 3: return Value(static_cast<double>(load(uint32_t())));
      case 4: return Value(static_cast<double>(load(int32_t())));
      case 5: return Value(static_cast<double>(load(uint16_t())));
      case 6: return Value(static_cast<double>(load(int16_t())));
      case 7: return Value(static_cast<double>(load(uint8_t())));
      case 8: return Value(static_cast<double>(load(int8_t())));
      case 9: return Value(static_cast<double>(load(float())));
      default: return Value(load(double()));
    }
  });
  add(rt, native, "memory", 2, [](Runtime &rt, const Value *args, size_t) {
    auto memory = std::make_shared<Foreign>();
    memory->start = static_cast<uint8_t *>(hylo_word(args[0].asNumber()));
    memory->length = static_cast<size_t>(args[1].asNumber());
    return Value(rt, jsi::ArrayBuffer(rt, std::move(memory)));
  });
  add(rt, native, "cstring", 1, [](Runtime &rt, const Value *args, size_t) {
    return Value(rt, text(rt, static_cast<const char *>(hylo_word(args[0].asNumber()))));
  });
  add(rt, native, "callback", 2, [](Runtime &rt, const Value *args, size_t) {
    std::string signature = args[0].asString(rt).utf8(rt);
    auto *slot = std::find_if(callbacks, callbacks + slots, [](auto &c) { return !c.function; });
    if (slot == callbacks + slots) throw jsi::JSError(rt, "JSCallback: all 32 callbacks are in use");
    void *address = entry(signature, static_cast<int>(slot - callbacks));
    if (!address)
      throw jsi::JSError(rt, "JSCallback: native.cpp has no C function for (" + signature + ")");
    slot->rt = &rt;
    slot->function = std::make_unique<jsi::Function>(args[1].asObject(rt).asFunction(rt));
    return number(reinterpret_cast<uintptr_t>(address));
  });
  add(rt, native, "closeCallback", 2, [](Runtime &rt, const Value *args, size_t) {
    for (int slot = 0; slot < slots; ++slot)
      if (callbacks[slot].function && entry(args[0].asString(rt).utf8(rt), slot) == hylo_word(args[1].asNumber()))
        callbacks[slot].function.reset();
    return Value();
  });

  // urlParse(text, base or undefined) and urlSet(href, part, text): the parts, or null.
  add(rt, native, "urlParse", 2, [](Runtime &rt, const Value *args, size_t) {
    ada::result<ada::url_aggregator> base;
    if (!args[1].isUndefined()) {
      base = ada::parse<ada::url_aggregator>(args[1].asString(rt).utf8(rt));
      if (!base) return Value(nullptr);
    }
    auto url = ada::parse<ada::url_aggregator>(
        args[0].asString(rt).utf8(rt), args[1].isUndefined() ? nullptr : &*base);
    return url ? parts(rt, *url) : Value(nullptr);
  });
  add(rt, native, "urlSet", 3, [](Runtime &rt, const Value *args, size_t) {
    auto url = ada::parse<ada::url_aggregator>(args[0].asString(rt).utf8(rt));
    std::string part = args[1].asString(rt).utf8(rt), value = args[2].asString(rt).utf8(rt);
    if (!url) return Value(nullptr);
    bool ok = true;
    if (part == "href") ok = url->set_href(value);
    else if (part == "protocol") url->set_protocol(value);
    else if (part == "username") url->set_username(value);
    else if (part == "password") url->set_password(value);
    else if (part == "host") url->set_host(value);
    else if (part == "hostname") url->set_hostname(value);
    else if (part == "port") url->set_port(value);
    else if (part == "pathname") url->set_pathname(value);
    else if (part == "search") url->set_search(value);
    else url->set_hash(value);
    return ok ? parts(rt, *url) : Value(nullptr);
  });

  // decodeImage(ArrayBuffer): [width, height, ArrayBuffer of RGBA8]. It throws the reason.
  add(rt, native, "decodeImage", 1, [](Runtime &rt, const Value *args, size_t) {
    auto [data, size] = bytesOf(rt, args[0]);
    int width = 0, height = 0;
    uint8_t *pixels = size > INT32_MAX ? nullptr : hylo_image_decode(data, (int)size, &width, &height);
    if (!pixels) throw jsi::JSError(rt, hylo_image_error() ? hylo_image_error() : "no image");
    auto result = std::make_shared<Bytes>();
    const size_t length = static_cast<size_t>(width) * height * 4;
    result->bytes.assign(pixels, pixels + length);
    hylo_image_free(pixels, length);
    return Value(rt, jsi::Array::createWithElements(
        rt, Value(width), Value(height), Value(rt, jsi::ArrayBuffer(rt, std::move(result)))));
  });

#if defined(__ANDROID__)
  native.setProperty(rt, "system", "android");
#elif TARGET_OS_IPHONE
  native.setProperty(rt, "system", "ios");
#else
  native.setProperty(rt, "system", "macos");
#endif
  native.setProperty(rt, "address", rt.global().getProperty(rt, "hyloAddress"));
  installNet(rt, native);
#ifdef HYLO_DEV
  installDev(rt, native);
#endif
  native.setProperty(rt, "detach", rt.global().getProperty(rt, "hyloDetach"));
  rt.global().setProperty(rt, "hyloHermes", native);
}

/** Whether this is the page's thread, and not a worker's. */
thread_local bool onPage = false;
/** Native code gets back what the page still has. */
void endPage(Runtime &rt) {
  auto end = rt.global().getProperty(rt, "hyloEnd");
  if (end.isObject()) end.getObject(rt).getFunction(rt).call(rt);
}

#ifdef __APPLE__
extern "C" void *objc_autoreleasePoolPush(void);
extern "C" void objc_autoreleasePoolPop(void *pool);
/** Apple's functions leave objects in a pool. Without one for each turn they would stay for good. */
struct Pool {
  void *pool = objc_autoreleasePoolPush();
  ~Pool() { objc_autoreleasePoolPop(pool); }
};
#else
struct Pool {
  Pool() {}
};
#endif

/**
 * Calls the program's timers and frames. apis/timers.ts leaves `hyloTurn`, which
 * runs one timer or frame and returns the milliseconds until the next: 0 for
 * now, or a negative number when nothing is left. Promises settle between turns.
 */
void loop(Runtime &rt) {
  auto turn = rt.global().getProperty(rt, "hyloTurn");
  if (!turn.isObject()) return;
  auto run = turn.getObject(rt).getFunction(rt);
  for (;;) {
    Pool pool;
#ifdef HYLO_DEV
    if (Inspector::current) Inspector::current->run();
#endif
    double wait = run.call(rt).asNumber();
    rt.drainMicrotasks();
    if (wait < 0 || (next && onPage)) return;
    if (wait > 0) bell()->wait(std::min(wait, 1000.0));
  }
}

#ifdef HYLO_MEASURE
// For measurements: this define prints each garbage collection at the end. The
// variable HYLO_PROFILE is a file for a trace of the bytecode, 2,000 samples a
// second. The variables HYLO_GC_INIT and HYLO_GC_MAX are heap sizes in MB, and
// HYLO_GC_OCCUPANCY is OccupancyTarget. HYLO_JIT turns the JIT on when the engine has
// it, for functions that were called as many times as it says. HYLO_SAMPLE and
// HYLO_SAMPLES are for test/profile/sampler.cpp.
#ifdef __APPLE__
#include <TargetConditionals.h>
#endif
#if defined(__ANDROID__) || TARGET_OS_IPHONE
#define HYLO_PACES 1
extern "C" void hylo_phone_print_paces(void);
#endif
extern "C" void hylo_queue_print(void);
extern "C" void hylo_sampler_start(void);
extern "C" void hylo_sampler_frame(int number);
extern "C" void hylo_sampler_end(void);
struct Collection {
  double end, pause;
  std::string kind, cause;
  uint64_t before, after, size, external;
};
std::vector<Collection> collections;
double collectionStart;
::hermes::vm::GCConfig gcConfig() {
  collections.reserve(100000);
  auto config = ::hermes::vm::GCConfig::Builder();
  if (auto text = getenv("HYLO_GC_INIT")) config.withInitHeapSize(static_cast<size_t>(atof(text) * 1048576));
  if (auto text = getenv("HYLO_GC_MAX")) config.withMaxHeapSize(static_cast<size_t>(atof(text) * 1048576));
  if (auto text = getenv("HYLO_GC_OCCUPANCY")) config.withOccupancyTarget(atof(text));
  config.withCallback([](::hermes::vm::GCEventKind kind, const char *) {
    if (kind == ::hermes::vm::GCEventKind::CollectionStart) collectionStart = now();
  });
  config.withAnalyticsCallback([](const ::hermes::vm::GCAnalyticsEvent &event) {
    double end = now();
    collections.push_back({end, end - collectionStart, event.collectionType, event.cause,
                           event.allocated.before, event.allocated.after, event.size.after, event.external.after});
  });
  return config.build();
}
uint32_t jitThreshold() {
  auto text = getenv("HYLO_JIT");
  return text ? static_cast<uint32_t>(atoi(text)) : 0;
}
void printCollections() {
  for (auto &c : collections)
    printf("GC %.1f %.2f ms %s (%s) %.1f to %.1f MB of %.1f, %.1f MB outside\n", c.end, c.pause, c.kind.c_str(),
           c.cause.c_str(), c.before / 1e6, c.after / 1e6, c.size / 1e6, c.external / 1e6);
}
#endif

::hermes::vm::RuntimeConfig::Builder runtimeConfig() {
  ::hermes::vm::RuntimeConfig::Builder config;
  config.withMicrotaskQueue(true)
#ifdef HYLO_MEASURE
      .withEnableJIT(jitThreshold() > 0)
      .withJITThreshold(jitThreshold())
#elif defined(__ANDROID__)
      // For functions that were called 32 times. An engine without the JIT ignores it.
      .withEnableJIT(true)
      .withJITThreshold(32)
#endif
      // Without it, a closure in a loop sees the last value of a let or a const.
      .withES6BlockScoping(true);
  return config;
}
#ifdef HYLO_WORKERS
void installWorkers(Runtime &rt);
#endif
/** Gives a new runtime what each thread needs. */
struct Preset {
  void *wasm = nullptr;
  std::unique_ptr<facebook::hermes::HermesRuntime> runtime;
  explicit Preset(const ::hermes::vm::RuntimeConfig &config) : runtime(facebook::hermes::makeHermesRuntime(config)) {}
  void setUp(void (*more)(void *vmRuntime)) {
    void *vm = jsi::castInterface<facebook::hermes::IHermes>(runtime.get())->getVMRuntimeUnsafe();
    hylo_install_vm(vm);
    wasm = hylo_install_wasm(vm);
    if (more) more(vm);
    install(*runtime);
#ifdef HYLO_WORKERS
    installWorkers(*runtime);
#endif
  }
  ~Preset() {
    // They hold values of the runtime, which ends now.
    for (auto &callback : callbacks) callback.function.reset();
    runtime.reset();
    hylo_end_wasm(wasm);
  }
};

}  // namespace

#ifdef HYLO_WORKERS
extern "C" void hylo_end_workers();
#endif
extern "C" int hylo_start(const HyloUnit *units, int count, const char *script, const char *folder,
                          void (*install_more)(void *vmRuntime)) {
#if defined(__ANDROID__) && defined(M_BIONIC_SET_HEAP_TAGGING_LEVEL)
  mallopt(M_BIONIC_SET_HEAP_TAGGING_LEVEL, M_HEAP_TAGGING_LEVEL_NONE);
#endif
  now();
  Pool pool;
  files = folder ? folder : "";
  onPage = true;
  resume = std::exchange(next, std::nullopt);
  if (resume) {
    ++page;
    pageStarted = pageStarted + now();
    // The old one has news of requests that nobody waits for.
    bell() = std::make_shared<Bell>();
  }
  auto config = runtimeConfig();
#ifdef HYLO_MEASURE
  config.withGCConfig(gcConfig()).withEnableSampleProfiling(getenv("HYLO_PROFILE") != nullptr);
#endif
#ifdef HYLO_DEV
  // For the Performance panel of DevTools.
  config.withEnableSampleProfiling(true);
#endif
  Preset preset(config.build());
  Runtime &rt = *preset.runtime;
  int code = 0;
#ifdef HYLO_MEASURE
  auto *profiler = jsi::castInterface<facebook::hermes::IHermesRootAPI>(facebook::hermes::makeHermesRootAPI());
  if (getenv("HYLO_PROFILE")) profiler->enableSamplingProfiler(2000);
#endif
  try {
    auto *hermes = jsi::castInterface<facebook::hermes::IHermes>(&rt);
    preset.setUp(install_more);
#ifdef HYLO_DEV
#if TARGET_OS_IPHONE
    // Only a real iPhone can tell whether it gives the main thread what target.sh asks for.
    if (!page) print(false, "main thread: " + std::to_string(pthread_get_stacksize_np(pthread_self()) >> 10) + " KB of stack");
#endif
    std::unique_ptr<Inspector> inspector;
    if (auto port = getenv("HYLO_DEV")) inspector = std::make_unique<Inspector>(*preset.runtime, atoi(port));
#endif
#ifdef HYLO_MEASURE
    rt.global().setProperty(
        rt, "hyloFrame",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "hyloFrame"), 1,
            [](Runtime &, const Value &, const Value *args, size_t) {
              hylo_sampler_frame(static_cast<int>(args[0].getNumber()));
              return Value();
            }));
    // hyloCollect(): collects the garbage now, and returns the size of what is left.
    rt.global().setProperty(
        rt, "hyloCollect",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "hyloCollect"), 0,
            [](Runtime &rt, const Value &, const Value *, size_t) {
              rt.instrumentation().collectGarbage("a test");
              return Value(static_cast<double>(
                  rt.instrumentation().getHeapInfo(false).at("hermes_allocatedBytes")));
            }));
    hylo_sampler_start();
#endif
    for (int index = 0; index < count; ++index) {
      hermes->evaluateSHUnit(units[index]);
      rt.drainMicrotasks();
    }
    if (script) {
      auto bytes = readFile(script);
      if (!bytes) throw std::runtime_error(std::string("cannot read ") + script);
      rt.evaluateJavaScript(
          std::make_shared<jsi::StringBuffer>(std::string(bytes->begin(), bytes->end())), script);
      rt.drainMicrotasks();
    }
    loop(rt);
    if (next) endPage(rt);
    auto exit = rt.global().getProperty(rt, "hyloExitCode");
    if (exit.isNumber()) code = static_cast<int>(exit.getNumber());
  } catch (const jsi::JSError &error) {
    print(true, "Uncaught " + error.getMessage() + "\n" + error.getStack());
    code = 1;
  } catch (const std::exception &error) {
    print(true, std::string("Uncaught ") + error.what());
    code = 1;
  }
#ifdef HYLO_MEASURE
  hylo_sampler_end();
  if (auto trace = getenv("HYLO_PROFILE")) {
    profiler->disableSamplingProfiler();
    profiler->dumpSampledTraceToFile(trace);
  }
  printCollections();
  hylo_queue_print();
#ifdef HYLO_PACES
  hylo_phone_print_paces();
#endif
#endif
#ifdef HYLO_WORKERS
  hylo_end_workers();
#endif
  return code;
}
extern "C" int hylo_restarts(void) { return next.has_value(); }
