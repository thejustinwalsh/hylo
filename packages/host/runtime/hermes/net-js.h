// Part of native.cpp: the requests of net.h for JavaScript, as `native.net`. A request keeps what
// arrived until its thread takes it. The thread hears only that something is there.

/** Wakes a thread that waits in its loop, and says which requests have something new. */
struct Bell {
  std::mutex lock;
  std::condition_variable rings;
  std::deque<uint32_t> changed;
  bool rung = false;
  /** How a thread with workers waits. See workers.cpp. */
  std::function<void()> also;

  void tell(uint32_t id) {
    {
      std::lock_guard guard(lock);
      changed.push_back(id);
      rung = true;
    }
    rings.notify_one();
    if (also) also();
  }
  void wait(double milliseconds) {
    std::unique_lock guard(lock);
    rings.wait_for(guard, std::chrono::duration<double, std::milli>(milliseconds), [&] { return rung; });
    rung = false;
  }
};
std::shared_ptr<Bell> &bell() {
  thread_local auto own = std::make_shared<Bell>();
  return own;
}

/** A download stops when this much waits for the page, and goes on when half of it is read. */
constexpr size_t mostHeld = 1 << 20;
/** Small parts become one, up to this size. */
constexpr size_t partSize = 1 << 17;

struct NetRequest {
  std::mutex lock;
  std::condition_variable room;
  std::shared_ptr<Bell> bell;
  int status = 0;
  std::string text, error;
  std::vector<std::string> headers;
  std::deque<std::vector<uint8_t>> parts;
  size_t held = 0;
  /** `told`: the thread will look. `gone`: nobody wants the rest. */
  bool hasHead = false, ended = false, told = false, holds = false, gone = false;

  void tell(uint32_t id) {
    if (!told) bell->tell(id);
    told = true;
  }
};
std::mutex requestsLock;
std::map<uint32_t, std::shared_ptr<NetRequest>> requests;
uint32_t nextRequest = 1;

std::shared_ptr<NetRequest> requestAt(uint32_t id) {
  std::lock_guard guard(requestsLock);
  auto found = requests.find(id);
  return found == requests.end() ? nullptr : found->second;
}
void endRequest(uint32_t id, bool stops) {
  std::shared_ptr<NetRequest> request;
  {
    std::lock_guard guard(requestsLock);
    auto found = requests.find(id);
    if (found == requests.end()) return;
    request = std::move(found->second);
    requests.erase(found);
  }
  {
    std::lock_guard guard(request->lock);
    request->gone = true;
  }
  request->room.notify_all();
  if (stops) hyloNetAbort(id);
}
/** A response that is garbage before its end stops the download. */
struct NetKeeper : jsi::NativeState {
  uint32_t id;
  explicit NetKeeper(uint32_t id) : id(id) {}
  ~NetKeeper() override { endRequest(id, true); }
};

void installNet(Runtime &rt, jsi::Object &native) {
  jsi::Object net(rt);
#ifdef HYLO_TEST_NET
  // For the tests on a Mac. No app has it.
  net.setProperty(rt, "plain", true);
#endif
  add(rt, net, "refusal", 0, [](Runtime &rt, const Value *, size_t) { return Value(rt, text(rt, hyloNetRefusal())); });
  // open(url, method, headers, body or undefined): [id, an object that keeps the request alive]
  add(rt, net, "open", 4, [](Runtime &rt, const Value *args, size_t) {
    HyloRequest wanted{args[0].asString(rt).utf8(rt), args[1].asString(rt).utf8(rt), {}, std::nullopt};
    auto headers = args[2].asObject(rt).asArray(rt);
    for (size_t index = 0, size = headers.size(rt); index < size; ++index)
      wanted.headers.push_back(headers.getValueAtIndex(rt, index).asString(rt).utf8(rt));
    if (args[3].isObject()) {
      auto [data, size] = bytesOf(rt, args[3]);
      wanted.body.emplace(data, data + size);
    }
    auto request = std::make_shared<NetRequest>();
    request->bell = bell();
    uint32_t id;
    {
      std::lock_guard guard(requestsLock);
      id = nextRequest++;
      requests[id] = request;
    }
    jsi::Object keeper(rt);
    keeper.setNativeState(rt, std::make_shared<NetKeeper>(id));
    hyloNetStart(id, std::move(wanted));
    return Value(rt, jsi::Array::createWithElements(rt, number(id), std::move(keeper)));
  });
  add(rt, net, "abort", 1, [](Runtime &, const Value *args, size_t) {
    endRequest(static_cast<uint32_t>(args[0].asNumber()), true);
    return Value();
  });
  // The next request of this thread that has something new, or undefined.
  add(rt, net, "changed", 0, [](Runtime &, const Value *, size_t) {
    auto &own = *bell();
    std::lock_guard guard(own.lock);
    if (own.changed.empty()) return Value();
    auto id = own.changed.front();
    own.changed.pop_front();
    return number(id);
  });
  // take(id): first [status, text, headers], then ArrayBuffers, then null, or a text with the
  // reason of a failure. Undefined when nothing is there yet.
  add(rt, net, "take", 1, [](Runtime &rt, const Value *args, size_t) {
    auto id = static_cast<uint32_t>(args[0].asNumber());
    auto request = requestAt(id);
    if (!request) return Value(nullptr);
    std::unique_lock guard(request->lock);
    request->told = false;
    if (request->hasHead) {
      request->hasHead = false;
      auto list = std::move(request->headers);
      auto status = std::move(request->text);
      int code = request->status;
      guard.unlock();
      jsi::Array headers(rt, list.size());
      for (size_t index = 0; index < list.size(); ++index) headers.setValueAtIndex(rt, index, text(rt, list[index]));
      return Value(rt, jsi::Array::createWithElements(rt, code, text(rt, status), std::move(headers)));
    }
    if (!request->parts.empty()) {
      auto part = std::make_shared<Bytes>();
      part->bytes = std::move(request->parts.front());
      request->parts.pop_front();
      request->held -= part->bytes.size();
      if (request->held <= mostHeld / 2) {
        if (request->holds) hyloNetHold(id, false);
        request->holds = false;
        request->room.notify_all();
      }
      guard.unlock();
      return Value(rt, jsi::ArrayBuffer(rt, std::move(part)));
    }
    if (!request->ended) return Value();
    auto error = std::move(request->error);
    guard.unlock();
    endRequest(id, false);
    return error.empty() ? Value(nullptr) : Value(rt, text(rt, error));
  });
  native.setProperty(rt, "net", net);
}
}  // namespace

void hyloNetHead(uint32_t id, int status, std::string text, std::vector<std::string> headers) {
  auto request = requestAt(id);
  if (!request) return;
  std::lock_guard guard(request->lock);
  request->status = status;
  request->text = std::move(text);
  request->headers = std::move(headers);
  request->hasHead = true;
  request->tell(id);
}
bool hyloNetBody(uint32_t id, const void *data, size_t size, bool waits) {
  auto request = requestAt(id);
  if (!request) return false;
  std::unique_lock guard(request->lock);
  if (waits) request->room.wait(guard, [&] { return request->gone || request->held < mostHeld; });
  if (request->gone) return false;
  if (!size) return true;
  auto *bytes = static_cast<const uint8_t *>(data);
  auto &parts = request->parts;
  if (parts.empty() || parts.back().size() + size > partSize) {
    parts.emplace_back();
    parts.back().reserve(std::max(size, partSize));
  }
  parts.back().insert(parts.back().end(), bytes, bytes + size);
  request->held += size;
  if (!waits && !request->holds && request->held >= mostHeld) {
    request->holds = true;
    hyloNetHold(id, true);
  }
  request->tell(id);
  return true;
}
void hyloNetEnd(uint32_t id, std::string error) {
  auto request = requestAt(id);
  if (!request) return;
  std::lock_guard guard(request->lock);
  request->error = std::move(error);
  request->ended = true;
  request->tell(id);
}

namespace {
