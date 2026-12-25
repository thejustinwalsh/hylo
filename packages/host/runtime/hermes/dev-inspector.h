// Only in the dev variant (HYLO_DEV): Chrome DevTools for the page's runtime, over a connection
// of its own to `hylo dev`. Hermes speaks the DevTools protocol, and this only carries the
// messages. They arrive on a thread of their own, since a breakpoint stops the page's thread.
// native.cpp includes this after dev-channel.h, and what both need before.

class Inspector {
  using Task = facebook::hermes::debugger::RuntimeTask;
  facebook::hermes::HermesRuntime &runtime;
  std::unique_ptr<facebook::hermes::cdp::CDPDebugAPI> api;
  std::unique_ptr<facebook::hermes::cdp::CDPAgent> agent;
  std::mutex tasksLock, sendLock;
  std::deque<Task> tasks;
  DevChannel channel;
  std::thread thread;

  void send(const char *head, const std::string &body = "") {
    uint32_t sizes[] = {static_cast<uint32_t>(strlen(head)), static_cast<uint32_t>(body.size())};
    std::string all(reinterpret_cast<char *>(sizes), sizeof sizes);
    all += head;
    all += body;
    std::lock_guard guard(sendLock);
    channel.send(reinterpret_cast<const uint8_t *>(all.data()), all.size());
  }
  void attach() {
    agent = facebook::hermes::cdp::CDPAgent::create(
        1, *api,
        [this](Task task) {
          std::lock_guard guard(tasksLock);
          tasks.push_back(std::move(task));
        },
        [this](const std::string &message) { send("{\"type\":\"inspect\"}", message); });
  }
  void listen() {
    uint32_t sizes[2];
    while (DevChannel::all(channel.socket, reinterpret_cast<uint8_t *>(sizes), sizeof sizes)) {
      std::string head(sizes[0], 0), body(sizes[1], 0);
      if (!DevChannel::all(channel.socket, reinterpret_cast<uint8_t *>(head.data()), head.size()) ||
          !DevChannel::all(channel.socket, reinterpret_cast<uint8_t *>(body.data()), body.size()))
        break;
      if (head.find("\"inspect\"") != std::string::npos) {
        if (agent) agent->handleCommand(std::move(body));
        continue;
      }
      // "attach" or "detach". The end of an agent lets the page go on after a breakpoint.
      agent.reset();
      if (head.find("\"attach\"") != std::string::npos) attach();
    }
    agent.reset();
  }

 public:
  /** Only on the page's thread. Workers have runtimes of their own. */
  static inline thread_local Inspector *current = nullptr;
  Inspector(facebook::hermes::HermesRuntime &runtime, int port)
      : runtime(runtime), api(facebook::hermes::cdp::CDPDebugAPI::create(runtime)) {
    if (!channel.open(port, false).empty()) return;
    send("{\"type\":\"inspector\"}");
    thread = std::thread([this] { listen(); });
    current = this;
  }
  ~Inspector() {
    current = nullptr;
    if (!thread.joinable()) return;
    shutdown(channel.socket, SHUT_RDWR);
    thread.join();
    run();
  }
  /** Does what DevTools asked for. Between two turns of the page, on its thread. */
  void run() {
    for (;;) {
      Task task;
      {
        std::lock_guard guard(tasksLock);
        if (tasks.empty()) return;
        task = std::move(tasks.front());
        tasks.pop_front();
      }
      task(runtime);
    }
  }
  /** Shows a line in DevTools' console. */
  void log(bool error, const std::string &line) {
    using Type = facebook::hermes::cdp::ConsoleAPIType;
    std::vector<Value> values;
    values.emplace_back(runtime, jsi::String::createFromUtf8(runtime, line));
    double time = std::chrono::duration<double, std::milli>(
                      std::chrono::system_clock::now().time_since_epoch()).count();
    api->addConsoleMessage({time, error ? Type::kError : Type::kLog, std::move(values),
                            runtime.getDebugger().captureStackTrace()});
  }
};
