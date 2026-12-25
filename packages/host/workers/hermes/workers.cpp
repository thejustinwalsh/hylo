// Threads for workers on Hermes. Each worker is a thread with a Hermes of its own, and the
// web APIs of the runtime preset. Hermes' structured clone carries the messages, and a
// transferred ArrayBuffer moves with its memory. A worker and the script that made it talk
// over two connected ports, the same as those of a MessageChannel. The JavaScript half
// makes the browser's classes from this.
//
// This file takes the place of native.cpp in an app that has workers, because it needs
// Preset, loop() and readFile(), which are private to that one.
#define HYLO_WORKERS
#include "../../runtime/hermes/native.cpp"
#include "poll.h"
#include <pthread.h>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <map>
#include <mutex>
#ifdef __APPLE__
#include <mach/mach.h>
#else
#include <unistd.h>
#endif

/** One worker's script, which the build compiled. */
struct HyloWorkerUnit {
  const char *name;
  HyloUnit unit;
};
/** The app's workers, up to an entry without a name. The build writes it. */
extern "C" const HyloWorkerUnit hylo_worker_units[];

static const char never = 0;
_Thread_local const volatile char *hylo_worker_ended = &never;

namespace {

struct Port;
struct Thread;
struct Message {
  std::unique_ptr<jsi::Serialized> value;
  std::vector<std::shared_ptr<Port>> ports;
};
struct Port {
  std::weak_ptr<Port> peer;
  std::deque<Message> queue;
  /** The thread that has it, or null while it moves. */
  Thread *owner = nullptr;
  uint32_t handle = 0;
  /** Started ports deliver. The others keep their messages. */
  bool started = false;
};
struct Thread {
  std::condition_variable woken;
  /** Something from the network arrived. */
  bool rung = false;
  std::map<uint32_t, std::shared_ptr<Port>> ports;
  /** One entry for each message that can be delivered, in the order of arrival. */
  std::deque<std::shared_ptr<Port>> ready;
  std::map<uint32_t, std::shared_ptr<Thread>> children;
  uint32_t next = 1;
  Runtime *runtime = nullptr;
  std::atomic<char> ended = 0;
  std::string module, data;
  uint32_t parentPort = 0;
};

// One lock for all of it. No JavaScript, no copy and no free runs under it.
std::mutex lock;
/** The app is in the background. A worker ends its task, and then sleeps until the return. */
bool paused = false;
std::condition_variable resumed;
std::condition_variable threadEnded;
int running = 0;
thread_local std::shared_ptr<Thread> self;

uint32_t give(Thread &thread, const std::shared_ptr<Port> &port) {
  port->owner = &thread;
  port->handle = thread.next++;
  thread.ports[port->handle] = port;
  return port->handle;
}
std::shared_ptr<Port> find(Runtime &rt, const Value &handle) {
  auto found = self->ports.find(static_cast<uint32_t>(handle.asNumber()));
  return found == self->ports.end() ? nullptr : found->second;
}
/** A message on this thread: [[value, ...buffers], ports]. */
jsi::Array opened(Runtime &rt, Message &message) {
  auto handles = jsi::Array(rt, message.ports.size());
  for (size_t index = 0; index < message.ports.size(); ++index) {
    std::unique_lock guard(lock);
    double handle = give(*self, message.ports[index]);
    guard.unlock();
    handles.setValueAtIndex(rt, index, handle);
  }
  auto *clone = jsi::castInterface<jsi::ISerialization>(&rt);
  return jsi::Array::createWithElements(rt, clone->deserializeWithTransfer(message.value), handles);
}
void end(Thread &thread) {
  thread.ended = 1;
  // Bytecode stops at its next check, and a static unit at its next poll.
  if (thread.runtime) jsi::castInterface<facebook::hermes::IHermes>(thread.runtime)->asyncTriggerTimeout();
  for (auto &[id, child] : thread.children) end(*child);
  thread.children.clear();
  thread.woken.notify_all();
  resumed.notify_all();
}

void run(Thread &thread) {
  Preset preset(runtimeConfig().build());
  Runtime &rt = *preset.runtime;
  auto *hermes = jsi::castInterface<facebook::hermes::IHermes>(&rt);
  {
    std::lock_guard guard(lock);
    if (thread.ended) return;
    thread.runtime = &rt;
  }
  try {
    preset.setUp(nullptr);
    auto *unit = hylo_worker_units;
    while (unit->name && thread.module != unit->name) ++unit;
    if (unit->name) hermes->evaluateSHUnit(unit->unit);
    else {
      auto bytes = readFile(files + thread.module);
      if (!bytes) throw std::runtime_error("The app has no worker " + thread.module);
      rt.evaluateJavaScript(
          std::make_shared<jsi::StringBuffer>(std::string(bytes->begin(), bytes->end())), thread.module);
    }
    rt.drainMicrotasks();
    loop(rt);
  } catch (const std::exception &error) {
    if (!thread.ended) print(true, std::string("Uncaught error in a worker: ") + error.what());
  }
  std::lock_guard guard(lock);
  thread.runtime = nullptr;
}
void *enter(void *argument) {
  self = *std::unique_ptr<std::shared_ptr<Thread>>(static_cast<std::shared_ptr<Thread> *>(argument));
  // The C of a static unit reads it as a plain byte.
  static_assert(sizeof self->ended == 1 && std::atomic<char>::is_always_lock_free);
  hylo_worker_ended = reinterpret_cast<const volatile char *>(&self->ended);
  pthread_setname_np(
#ifdef __ANDROID__
      pthread_self(),
#endif
      "hylo worker");
  run(*self);
  decltype(self->ports) ports;
  decltype(self->ready) ready;
  {
    std::lock_guard guard(lock);
    end(*self);
    for (auto &[handle, port] : self->ports) port->owner = nullptr;
    ports.swap(self->ports);
    ready.swap(self->ready);
  }
  // Messages that nobody read free their memory here.
  ports.clear();
  ready.clear();
  self.reset();
  std::lock_guard guard(lock);
  --running;
  threadEnded.notify_all();
  return nullptr;
}

void installWorkers(Runtime &rt) {
  // The program's own thread has none yet.
  if (!self) self = std::make_shared<Thread>();
  bell()->also = [thread = std::weak_ptr(self)] {
    auto own = thread.lock();
    if (!own) return;
    std::lock_guard guard(lock);
    own->rung = true;
    own->woken.notify_one();
  };
  jsi::Object native(rt);
  native.setProperty(rt, "data", text(rt, self->data));
  native.setProperty(rt, "port", static_cast<double>(self->parentPort));
  // The two ends of a new channel.
  add(rt, native, "channel", 0, [](Runtime &rt, const Value *, size_t) {
    auto a = std::make_shared<Port>(), b = std::make_shared<Port>();
    a->peer = b;
    b->peer = a;
    std::lock_guard guard(lock);
    double first = give(*self, a), second = give(*self, b);
    return Value(rt, jsi::Array::createWithElements(rt, first, second));
  });
  // send(port, value, buffers, ports). It throws before anything has moved, or not at all.
  add(rt, native, "send", 4, [](Runtime &rt, const Value *args, size_t) {
    auto *clone = jsi::castInterface<jsi::ISerialization>(&rt);
    Message message{clone->serializeWithTransfer(args[1], args[2].asObject(rt).asArray(rt)), {}};
    auto handles = args[3].asObject(rt).asArray(rt);
    std::vector<uint32_t> moving;
    for (size_t index = 0; index < handles.size(rt); ++index)
      moving.push_back(static_cast<uint32_t>(handles.getValueAtIndex(rt, index).asNumber()));
    std::lock_guard guard(lock);
    for (auto handle : moving) {
      auto found = self->ports.find(handle);
      if (found == self->ports.end()) continue;
      found->second->owner = nullptr;
      found->second->started = false;
      message.ports.push_back(std::move(found->second));
      self->ports.erase(found);
    }
    auto port = find(rt, args[0]);
    auto peer = port ? port->peer.lock() : nullptr;
    if (!peer) return Value();
    peer->queue.push_back(std::move(message));
    if (peer->owner && peer->started && !peer->owner->ended) {
      peer->owner->ready.push_back(peer);
      peer->owner->woken.notify_one();
    }
    return Value();
  });
  add(rt, native, "start", 1, [](Runtime &rt, const Value *args, size_t) {
    std::lock_guard guard(lock);
    auto port = find(rt, args[0]);
    if (!port || port->started) return Value();
    port->started = true;
    for (size_t index = 0; index < port->queue.size(); ++index) self->ready.push_back(port);
    return Value();
  });
  add(rt, native, "close", 1, [](Runtime &rt, const Value *args, size_t) {
    std::shared_ptr<Port> port;
    std::lock_guard guard(lock);
    if ((port = find(rt, args[0]))) {
      port->owner = nullptr;
      self->ports.erase(port->handle);
    }
    return Value();
  });
  // take(port): the message at a port of this thread now, as [[value, ...buffers], ports].
  add(rt, native, "take", 1, [](Runtime &rt, const Value *args, size_t) {
    Message message;
    {
      std::lock_guard guard(lock);
      auto port = find(rt, args[0]);
      if (!port || port->queue.empty()) return Value();
      message = std::move(port->queue.front());
      port->queue.pop_front();
    }
    return Value(rt, opened(rt, message));
  });
  // The next message: [port, [value, ...buffers], ports], or undefined.
  add(rt, native, "receive", 0, [](Runtime &rt, const Value *, size_t) {
    Message message;
    uint32_t handle = 0;
    {
      std::lock_guard guard(lock);
      while (!handle && !self->ready.empty()) {
        auto port = std::move(self->ready.front());
        self->ready.pop_front();
        // It can have moved or closed since.
        if (port->owner != self.get() || port->queue.empty()) continue;
        message = std::move(port->queue.front());
        port->queue.pop_front();
        handle = port->handle;
      }
    }
    if (!handle) return Value();
    auto parts = opened(rt, message);
    return Value(rt, jsi::Array::createWithElements(
        rt, static_cast<double>(handle), parts.getValueAtIndex(rt, 0), parts.getValueAtIndex(rt, 1)));
  });
  // Sleeps until a message arrives. False when this thread must end.
  add(rt, native, "wait", 1, [](Runtime &, const Value *args, size_t) {
    std::unique_lock guard(lock);
    self->woken.wait_for(guard, std::chrono::duration<double, std::milli>(args[0].asNumber()),
                         [] { return self->ended || self->rung || !self->ready.empty(); });
    self->rung = false;
    resumed.wait(guard, [] { return !paused || !self->parentPort || self->ended; });
    return Value(!self->ended);
  });
  // Whether a message can still arrive: from a worker, or at a port whose other end lives.
  add(rt, native, "expects", 0, [](Runtime &, const Value *, size_t) {
    std::lock_guard guard(lock);
    if (self->parentPort || !self->children.empty()) return Value(true);
    for (auto &[handle, port] : self->ports)
      if (port->started && !port->peer.expired()) return Value(true);
    return Value(false);
  });
  // spawn(module, data): [worker, port]
  add(rt, native, "spawn", 2, [](Runtime &rt, const Value *args, size_t) {
    auto thread = std::make_shared<Thread>();
    thread->module = args[0].asString(rt).utf8(rt);
    thread->data = args[1].asString(rt).utf8(rt);
    auto ours = std::make_shared<Port>(), theirs = std::make_shared<Port>();
    ours->peer = theirs;
    theirs->peer = ours;
    double id, port;
    {
      std::lock_guard guard(lock);
      thread->parentPort = give(*thread, theirs);
      port = give(*self, ours);
      id = self->next++;
      self->children[static_cast<uint32_t>(id)] = thread;
      ++running;
    }
    pthread_attr_t attributes;
    pthread_attr_init(&attributes);
    pthread_attr_setdetachstate(&attributes, PTHREAD_CREATE_DETACHED);
    // Only the pages that the script reaches take memory.
    pthread_attr_setstacksize(&attributes, 4 << 20);
    pthread_t started;
    int failed = pthread_create(&started, &attributes, enter, new std::shared_ptr<Thread>(thread));
    pthread_attr_destroy(&attributes);
    if (failed) {
      std::lock_guard guard(lock);
      --running;
      throw jsi::JSError(rt, "The system has no thread for a worker");
    }
    return Value(rt, jsi::Array::createWithElements(rt, id, port));
  });
  // Stops the timers and the messages of all workers, or lets them go on.
  add(rt, native, "pause", 1, [](Runtime &, const Value *args, size_t) {
    std::lock_guard guard(lock);
    paused = args[0].getBool();
    resumed.notify_all();
    return Value();
  });
  add(rt, native, "terminate", 1, [](Runtime &, const Value *args, size_t) {
    std::shared_ptr<Thread> child;
    std::lock_guard guard(lock);
    auto found = self->children.find(static_cast<uint32_t>(args[0].asNumber()));
    if (found == self->children.end()) return Value();
    child = std::move(found->second);
    self->children.erase(found);
    end(*child);
    return Value();
  });
#ifdef HYLO_MEASURE
  // The process's memory in bytes, for the tests.
  add(rt, native, "resident", 0, [](Runtime &, const Value *, size_t) {
#ifdef __APPLE__
    mach_task_basic_info info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    task_info(mach_task_self(), MACH_TASK_BASIC_INFO, reinterpret_cast<task_info_t>(&info), &count);
    return number(info.resident_size);
#else
    std::ifstream file("/proc/self/statm");
    uint64_t size = 0, resident = 0;
    file >> size >> resident;
    return number(resident * sysconf(_SC_PAGESIZE));
#endif
  });
#endif
  rt.global().setProperty(rt, "hyloWorkers", native);
}

}  // namespace

extern "C" void hylo_worker_stop(SHRuntime *shr) {
  _sh_throw(shr, _sh_ljs_undefined());
}

/** After the program's loop: its workers end before the process frees what they use. */
extern "C" void hylo_end_workers() {
  std::unique_lock guard(lock);
  if (self) end(*self);
  threadEnded.wait_for(guard, std::chrono::seconds(1), [] { return running == 0; });
  paused = false;
  // The next page has other ports. What is left in the old ones is freed without the lock.
  auto old = std::move(self);
  guard.unlock();
}
