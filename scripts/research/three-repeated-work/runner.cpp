// Runs Static Hermes units, and optionally one bytecode or JavaScript file, in
// one Hermes runtime. UNITS lists the units: -DUNITS="U(ffi) U(app)".
#include <hermes/hermes.h>
#include <hermes/VM/static_h.h>
#include <jsi/instrumentation.h>
#include <jsi/jsi.h>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>

namespace jsi = facebook::jsi;

#ifndef UNITS
#define UNITS
#endif
#define U(name) extern "C" SHUnit *sh_export_##name(void);
UNITS
#undef U
#ifdef INSTALL
extern "C" void INSTALL(void *vmRuntime);
#endif

#ifdef __ANDROID__
#include <android/log.h>
static void line(const std::string &text) {
  __android_log_print(ANDROID_LOG_INFO, "hylo", "%s", text.c_str());
  puts(text.c_str());
  fflush(stdout);
}
#else
static void line(const std::string &text) {
  puts(text.c_str());
  fflush(stdout);
}
#endif

#ifdef __APPLE__
#include <libproc.h>
#include <time.h>
#include <unistd.h>
#endif

// Milliseconds. On a busy Mac, HYLO_CLOCK=cpu counts this thread's time only, and
// HYLO_CLOCK=instructions counts millions of instructions of the whole process.
extern "C" int thread_selfcounts(uint32_t, void *, size_t);
static double now() {
#ifdef __APPLE__
  static const std::string clock = getenv("HYLO_CLOCK") ? getenv("HYLO_CLOCK") : "";
  if (clock == "tinstr" || clock == "cycles") { uint64_t c[2]; thread_selfcounts(1, c, 16); return c[clock == "cycles"] / 1e6; }
  if (clock == "cpu") return clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) / 1e6;
  if (clock == "instructions") {
    rusage_info_v4 usage;
    proc_pid_rusage(getpid(), RUSAGE_INFO_V4, reinterpret_cast<rusage_info_t *>(&usage));
    return usage.ri_instructions / 1e6;
  }
#endif
  using namespace std::chrono;
  return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

#ifdef HS
extern "C" { extern int hs_on; void hs_dump(void); }
#endif
extern "C" int thread_selfcounts(uint32_t, void *, size_t);
extern "C" int hylo_run(const char *file) {
  auto runtime = facebook::hermes::makeHermesRuntime(
      ::hermes::vm::RuntimeConfig::Builder().withMicrotaskQueue(true).withES6BlockScoping(true).withEnableJIT(getenv("HYLO_JIT")!=nullptr).build());
  jsi::Runtime &rt = *runtime;
  rt.global().setProperty(rt, "print", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "print"), 1,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
        std::string text;
        for (size_t i = 0; i < count; ++i)
          text += (i ? " " : "") + args[i].toString(rt).utf8(rt);
        line(text);
        return jsi::Value::undefined();
      }));
  rt.global().setProperty(rt, "gc", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "gc"), 0,
      [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) {
        rt.instrumentation().collectGarbage("test");
        return jsi::Value::undefined();
      }));
  auto performance = jsi::Object(rt);
  performance.setProperty(rt, "now", jsi::Function::createFromHostFunction(
      rt, jsi::PropNameID::forAscii(rt, "now"), 0,
      [](jsi::Runtime &, const jsi::Value &, const jsi::Value *, size_t) {
        return jsi::Value(now());
      }));
  rt.global().setProperty(rt, "performance", performance);
#ifdef HS
  rt.global().setProperty(rt, "__start", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt,"s"),0,
    [](jsi::Runtime&,const jsi::Value&,const jsi::Value*,size_t){hs_on=1;return jsi::Value::undefined();}));
  rt.global().setProperty(rt, "__report", jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt,"s"),0,
    [](jsi::Runtime&,const jsi::Value&,const jsi::Value*,size_t){hs_on=0;hs_dump();return jsi::Value::undefined();}));
#endif
  if (getenv("HYLO_GCSTATS")) rt.global().setProperty(rt, "gcstats", true);
  if (getenv("HYLO_VERBOSE")) rt.global().setProperty(rt, "verbose", true);
  if (const char *mode = getenv("HYLO_MODE")) rt.global().setProperty(rt, "mode", facebook::jsi::String::createFromAscii(rt, mode));
  if (const char *frames = getenv("HYLO_FRAMES"))
    rt.global().setProperty(rt, "frames", atoi(frames));
  try {
    auto *hermes = jsi::castInterface<facebook::hermes::IHermes>(&rt);
#ifdef INSTALL
    INSTALL(hermes->getVMRuntimeUnsafe());
#endif
#define U(name) hermes->evaluateSHUnit(sh_export_##name); rt.drainMicrotasks();
    UNITS
#undef U
    // A frame loop, if the program left one. Promises settle after each frame.
    auto frame = rt.global().getProperty(rt, "hyloFrame");
    if (frame.isObject()) {
      auto run = frame.getObject(rt).getFunction(rt);
      while (run.call(rt).getBool()) rt.drainMicrotasks();
    }
    if (file) {
      std::ifstream stream(file, std::ios::binary);
      if (!stream) throw std::runtime_error(std::string("cannot read ") + file);
      std::string bytes((std::istreambuf_iterator<char>(stream)), {});
      rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(bytes)), file);
      rt.drainMicrotasks();
    }
  } catch (const jsi::JSError &error) {
    line("FAILED " + error.getMessage() + "\n" + error.getStack());
    return 1;
  } catch (const std::exception &error) {
    line(std::string("FAILED ") + error.what());
    return 1;
  }
  if (getenv("HYLO_GCSTATS")) for (auto &p : rt.instrumentation().getHeapInfo(false)) line("heap " + p.first + " " + std::to_string(p.second));
  return 0;
}

#ifndef HYLO_NO_MAIN
int main(int argc, char **argv) {
  return hylo_run(argc > 1 ? argv[1] : nullptr);
}
#endif
