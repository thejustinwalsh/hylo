// Only in the dev variant (HYLO_DEV): the connection to `hylo dev` on the computer, and code
// that Hermes compiles while the app runs. native.cpp includes this. A shipped app has neither.
// A message is two lengths of 32 bits, a JSON text and bytes. Each thread has a connection of
// its own, so that a worker loads its modules without the page.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <sys/socket.h>
#include <unistd.h>
#include <deque>
#include <mutex>
#include <unordered_map>

struct DevChannel {
  int socket = -1;
  std::thread reader;
  std::mutex lock;
  std::deque<std::vector<uint8_t>> arrived;
  bool ended = false;

  static bool all(int socket, uint8_t *to, size_t size) {
    while (size) {
      ssize_t got = recv(socket, to, size, 0);
      if (got < 0 && errno == EINTR) continue;
      if (got <= 0) return false;
      to += got, size -= got;
    }
    return true;
  }
  void read() {
    for (;;) {
      std::vector<uint8_t> message(8);
      if (!all(socket, message.data(), 8)) break;
      uint32_t sizes[2];
      memcpy(sizes, message.data(), 8);
      message.resize(8 + size_t(sizes[0]) + sizes[1]);
      if (!all(socket, message.data() + 8, message.size() - 8)) break;
      std::lock_guard guard(lock);
      arrived.push_back(std::move(message));
    }
    std::lock_guard guard(lock);
    ended = true;
  }
  /** "" or the reason of a failure. Without `queue`, the caller reads the socket. */
  std::string open(int port, bool queue = true) {
    socket = ::socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(static_cast<uint16_t>(port));
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (socket < 0 || connect(socket, reinterpret_cast<sockaddr *>(&address), sizeof address) != 0)
      return strerror(errno);
    int on = 1;
    setsockopt(socket, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    signal(SIGPIPE, SIG_IGN);
    if (queue) reader = std::thread([this] { read(); });
    return "";
  }
  bool send(const uint8_t *data, size_t size) {
    while (size) {
      ssize_t sent = ::send(socket, data, size, 0);
      if (sent < 0 && errno == EINTR) continue;
      if (sent <= 0) return false;
      data += sent, size -= sent;
    }
    return true;
  }
  ~DevChannel() {
    if (socket < 0) return;
    shutdown(socket, SHUT_RDWR);
    if (reader.joinable()) reader.join();
    close(socket);
  }
};
thread_local std::unique_ptr<DevChannel> devChannel;

/** The scripts at blob: addresses, which a worker reads on another thread. */
std::mutex devTextsLock;
std::unordered_map<std::string, std::string> devTexts;

void installDev(Runtime &rt, jsi::Object &native) {
  jsi::Object dev(rt);
  // connect(port): the reason of a failure, or undefined. Always this device, whose port
  // the simulator shares with the computer and adb forwards to it.
  add(rt, dev, "connect", 1, [](Runtime &rt, const Value *args, size_t) {
    devChannel = std::make_unique<DevChannel>();
    auto reason = devChannel->open(static_cast<int>(args[0].asNumber()));
    return reason.empty() ? Value() : Value(rt, text(rt, reason));
  });
  add(rt, dev, "send", 1, [](Runtime &rt, const Value *args, size_t) {
    auto [data, size] = bytesOf(rt, args[0]);
    return Value(devChannel && devChannel->send(data, size));
  });
  // receive(): the next message, undefined when there is none yet, or null after the end.
  add(rt, dev, "receive", 0, [](Runtime &rt, const Value *, size_t) {
    if (!devChannel) return Value(nullptr);
    std::lock_guard guard(devChannel->lock);
    if (devChannel->arrived.empty()) return devChannel->ended ? Value(nullptr) : Value();
    auto result = std::make_shared<Bytes>();
    result->bytes = std::move(devChannel->arrived.front());
    devChannel->arrived.pop_front();
    return Value(rt, jsi::ArrayBuffer(rt, std::move(result)));
  });
  // evaluate(code, name): the value of a script. The name is in the lines of its errors.
  add(rt, dev, "evaluate", 2, [](Runtime &rt, const Value *args, size_t) {
    return rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(args[0].asString(rt).utf8(rt)),
                                 args[1].asString(rt).utf8(rt));
  });
  // share(address, text), and shared(address): the text or undefined. For all threads.
  add(rt, dev, "share", 2, [](Runtime &rt, const Value *args, size_t) {
    std::lock_guard guard(devTextsLock);
    devTexts[args[0].asString(rt).utf8(rt)] = args[1].asString(rt).utf8(rt);
    return Value();
  });
  add(rt, dev, "shared", 1, [](Runtime &rt, const Value *args, size_t) {
    std::lock_guard guard(devTextsLock);
    auto found = devTexts.find(args[0].asString(rt).utf8(rt));
    return found == devTexts.end() ? Value() : Value(rt, text(rt, found->second));
  });
  native.setProperty(rt, "dev", dev);
}
