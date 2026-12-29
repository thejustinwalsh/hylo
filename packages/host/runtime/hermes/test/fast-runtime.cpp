#include <hermes/VM/StaticHUtils.h>
#include <hermes/hermes.h>
#include <jsi/instrumentation.h>
#include <stdexcept>
#include <string>
#include <thread>

namespace jsi = facebook::jsi;
using Unit = SHUnit *(*)();

extern "C" SHUnit *sh_export_reference();
extern "C" SHUnit *sh_export_fast();
extern "C" void hylo_fast_install(void *);
extern "C" uint64_t hylo_fast_generation(SHRuntime *);

struct Run {
  std::unique_ptr<facebook::hermes::HermesRuntime> runtime = facebook::hermes::makeHermesRuntime();
  facebook::hermes::IHermes *engine = jsi::castInterface<facebook::hermes::IHermes>(runtime.get());
  auto *vm() const {
    return static_cast<::hermes::vm::Runtime *>(engine->getVMRuntimeUnsafe());
  }
  uint64_t generation() const {
    return hylo_fast_generation(::hermes::vm::getSHRuntime(*vm()));
  }
  explicit Run(Unit unit, bool install) {
    if (install) hylo_fast_install(vm());
    engine->evaluateSHUnit(unit);
  }
  std::string sample(int value) {
    auto probe = runtime->global().getPropertyAsFunction(*runtime, "probe");
    auto result = probe.call(*runtime, value).asString(*runtime).utf8(*runtime);
    runtime->instrumentation().collectGarbage("fast paths");
    return result;
  }
};

int main() {
  Run reference(sh_export_reference, false);
  const auto first = reference.sample(1);
  const auto second = reference.sample(2);
  auto check = [&](int id, const std::string &expected) {
    Run fast(sh_export_fast, true);
    const auto initial = fast.generation();
    hylo_fast_install(fast.vm());
    if (!initial || fast.generation() != initial || fast.sample(id) != expected || fast.generation() == initial)
      throw std::runtime_error("fast-path setup, collection or output differed");
    Run concurrent(sh_export_fast, true);
    if (!concurrent.generation() || concurrent.generation() == fast.generation() ||
        concurrent.sample(id) != expected || fast.sample(id) != expected)
      throw std::runtime_error("fast paths shared state between live runtimes");
  };
  std::thread worker([&] { check(2, second); });
  check(1, first);
  worker.join();
  Run withoutCache(sh_export_fast, false);
  if (withoutCache.generation() || withoutCache.sample(1) != first)
    throw std::runtime_error("fast paths used the cache of a retired runtime");
  check(2, second);
  auto moved = std::make_unique<Run>(sh_export_fast, true);
  if (moved->sample(1) != first) throw std::runtime_error("bad result before migration");
  std::thread destroy([vm = std::move(moved)]() mutable { vm.reset(); });
  destroy.join();
  Run afterForeignTeardown(sh_export_fast, false);
  if (afterForeignTeardown.generation() || afterForeignTeardown.sample(1) != first)
    throw std::runtime_error("fast paths used a runtime retired on another thread");
}
