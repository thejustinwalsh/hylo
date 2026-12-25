// Part of native.cpp: WebSockets for JavaScript, as `native.net.connect` and so on. The frames of
// RFC 6455 are here, so that each system has the same rules. web-socket.ts checks the answer of the
// server and knows what a page sees.

/** A message that is larger ends the connection. */
constexpr size_t largestMessage = 1 << 28;
constexpr size_t longestHead = 1 << 16;

bool isUtf8(const std::vector<uint8_t> &bytes) {
  auto *at = bytes.data(), *end = at + bytes.size();
  while (at < end) {
    uint8_t first = *at++;
    if (first < 0x80) continue;
    int more = first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : 1;
    if (first < 0xc2 || first > 0xf4 || end - at < more) return false;
    // Not longer than needed, no half of a pair, and nothing after U+10FFFF.
    uint8_t least = first == 0xe0 ? 0xa0 : first == 0xf0 ? 0x90 : 0x80;
    uint8_t most = first == 0xed ? 0x9f : first == 0xf4 ? 0x8f : 0xbf;
    if (*at < least || *at > most) return false;
    for (++at; --more; ++at)
      if ((*at & 0xc0) != 0x80) return false;
  }
  return true;
}

/** What JavaScript hears: [kind, ...]. */
enum class Heard { head, text, binary, sent, closing, end };
struct SocketEvent {
  Heard kind;
  std::vector<uint8_t> bytes;
  std::string text;
  double number = 0;
};

struct Socket {
  /** The system calls nothing back by itself, so its functions may run under the lock. */
  std::mutex lock;
  std::shared_ptr<Bell> bell;
  uint32_t id = 0;
  std::string request;
  std::deque<SocketEvent> events;
  size_t held = 0;
  /** `over`: what still arrives is nothing. */
  bool open = false, sentClose = false, over = false, paused = false;
  /** The size of each message on its way, or 0 for what the page did not send. */
  std::deque<size_t> sizes;

  // What arrived of the present frame.
  std::vector<uint8_t> head, control, message;
  bool inFrame = false, last = false, text = false, inMessage = false;
  int code = 0;
  uint64_t left = 0;

  void tell(SocketEvent event) {
    held += event.bytes.size() + 64;
    if (events.empty()) bell->tell(id);
    events.push_back(std::move(event));
  }
  void write(int kind, const uint8_t *data, size_t size, size_t counted) {
    std::vector<uint8_t> frame;
    frame.reserve(size + 14);
    frame.push_back(static_cast<uint8_t>(0x80 | kind));
    int more = size < 126 ? 0 : size < 65536 ? 2 : 8;
    frame.push_back(static_cast<uint8_t>(0x80 | (more == 0 ? size : more == 2 ? 126 : 127)));
    while (more--) frame.push_back(static_cast<uint8_t>(static_cast<uint64_t>(size) >> (8 * more)));
    uint8_t mask[4];
    arc4random_buf(mask, sizeof mask);
    frame.insert(frame.end(), mask, mask + 4);
    size_t start = frame.size();
    frame.resize(start + size);
    for (size_t index = 0; index < size; ++index) frame[start + index] = data[index] ^ mask[index & 3];
    sizes.push_back(counted);
    if (!hyloStreamWrite(id, std::move(frame))) noMemory();
  }
  /** Without one message the next ones would be wrong, so this is the end. */
  void noMemory() {
    if (over) return;
    over = true;
    hyloStreamStop(id);
    tell({Heard::end, {}, "a message does not fit into the memory of the system"});
  }
  void sendClose(int reason) {
    if (sentClose) return;
    sentClose = true;
    const uint8_t bytes[] = {static_cast<uint8_t>(reason >> 8), static_cast<uint8_t>(reason)};
    write(8, bytes, reason ? 2 : 0, 0);
  }
  void fail(int reason, const char *why) {
    if (open) sendClose(reason);
    if (over) return;
    over = true;
    hyloStreamClose(id);
    tell({Heard::end, {}, why});
  }

  void read(const uint8_t *data, size_t size) {
    while (size && !over) {
      if (!open) {
        // Whether it is a good answer, JavaScript decides. The first frame can come with it.
        size_t taken = 0;
        while (taken < size && !open) {
          head.push_back(data[taken++]);
          open = head.size() >= 4 && !memcmp(&head[head.size() - 4], "\r\n\r\n", 4);
        }
        data += taken, size -= taken;
        if (open) {
          tell({Heard::head, {}, std::string(head.begin(), head.end())});
          head.clear();
        } else if (head.size() > longestHead) fail(0, "the answer is not of a WebSocket");
      } else if (!inFrame) {
        head.push_back(*data++), --size;
        startFrame();
      } else {
        size_t part = std::min<uint64_t>(left, size);
        auto &to = code >= 8 ? control : message;
        to.insert(to.end(), data, data + part);
        data += part, size -= part, left -= part;
        if (!left) endFrame();
      }
    }
  }
  void startFrame() {
    if (head.size() < 2) return;
    size_t length = head[1] & 127, more = length == 126 ? 2 : length == 127 ? 8 : 0;
    if (head.size() < 2 + more) return;
    left = more ? 0 : length;
    for (size_t index = 0; index < more; ++index) left = left << 8 | head[2 + index];
    if (more && left < (more == 2 ? 126 : 65536)) return fail(1002, "the server sent a length with too many bytes");
    last = head[0] & 0x80;
    code = head[0] & 15;
    if (head[0] & 0x70) return fail(1002, "the server sent a frame with a bit that nobody asked for");
    if (head[1] & 0x80) return fail(1002, "the server sent a frame with a mask");
    if (code >= 8 ? code > 10 || !last || left > 125 : code > 2 || (code == 0) != inMessage)
      return fail(1002, "the server sent a wrong frame");
    if (code < 8 && left > largestMessage - message.size()) return fail(1009, "a message is larger than 256 MB");
    if (code == 1 || code == 2) text = code == 1, inMessage = true;
    head.clear();
    inFrame = true;
    if (!left) endFrame();
  }
  void endFrame() {
    inFrame = false;
    if (code == 9) {
      if (!sentClose) write(10, control.data(), control.size(), 0);
    } else if (code == 8) return endMessages();
    else if (code < 8 && last) {
      inMessage = false;
      if (text && !isUtf8(message)) return fail(1007, "the server sent a text that is not UTF-8");
      tell({text ? Heard::text : Heard::binary, std::move(message)});
      message = {};
    }
    control.clear();
  }
  /** The server closes: with a code and a reason, or without. */
  void endMessages() {
    int reason = 1005;
    std::vector<uint8_t> why;
    if (!control.empty()) {
      reason = control.size() < 2 ? 0 : control[0] << 8 | control[1];
      if (reason < 1000 || reason > 4999 || (reason >= 1004 && reason <= 1006) || (reason >= 1015 && reason < 3000))
        return fail(1002, "the server closed with a wrong code");
      why.assign(control.begin() + 2, control.end());
      if (!isUtf8(why)) return fail(1007, "the server closed with a reason that is not UTF-8");
    }
    sendClose(reason == 1005 ? 0 : reason);
    if (over) return;
    over = true;
    hyloStreamClose(id);
    tell({Heard::closing, {}, std::string(why.begin(), why.end()), static_cast<double>(reason)});
  }
};
std::mutex socketsLock;
std::map<uint32_t, std::shared_ptr<Socket>> sockets;

std::shared_ptr<Socket> socketAt(uint32_t id) {
  std::lock_guard guard(socketsLock);
  auto found = sockets.find(id);
  return found == sockets.end() ? nullptr : found->second;
}
/** Nobody hears it any more. The server learns that the page went away, except with `now`. */
void leaveSocket(uint32_t id, bool now = false) {
  std::shared_ptr<Socket> socket;
  {
    std::lock_guard guard(socketsLock);
    auto found = sockets.find(id);
    if (found == sockets.end()) return;
    socket = std::move(found->second);
    sockets.erase(found);
  }
  std::lock_guard guard(socket->lock);
  if (socket->over) return;
  bool polite = !now && socket->open && !socket->sentClose;
  if (polite) socket->sendClose(1001);
  if (socket->over) return;
  socket->over = true;
  polite ? hyloStreamClose(id) : hyloStreamStop(id);
}
struct SocketKeeper : jsi::NativeState {
  uint32_t id;
  explicit SocketKeeper(uint32_t id) : id(id) {}
  ~SocketKeeper() override { leaveSocket(id); }
};

void installSockets(Runtime &rt, jsi::Object &net) {
  // connect(host, port, encrypted, the request): [id, an object that keeps the socket]
  add(rt, net, "connect", 4, [](Runtime &rt, const Value *args, size_t) {
    auto socket = std::make_shared<Socket>();
    socket->bell = bell();
    socket->request = args[3].asString(rt).utf8(rt);
    {
      std::lock_guard guard(requestsLock);
      socket->id = nextRequest++;
    }
    uint32_t id = socket->id;
    {
      std::lock_guard guard(socketsLock);
      sockets[id] = socket;
    }
    jsi::Object keeper(rt);
    keeper.setNativeState(rt, std::make_shared<SocketKeeper>(id));
    hyloStreamOpen(id, args[0].asString(rt).utf8(rt), static_cast<int>(args[1].asNumber()), args[2].getBool());
    return Value(rt, jsi::Array::createWithElements(rt, number(id), std::move(keeper)));
  });
  // say(id, kind, a text or an ArrayBuffer): 1 is a text, 2 is binary, and 8 closes.
  add(rt, net, "say", 3, [](Runtime &rt, const Value *args, size_t) {
    auto socket = socketAt(static_cast<uint32_t>(args[0].asNumber()));
    if (!socket) return Value();
    int kind = static_cast<int>(args[1].asNumber());
    std::string words;
    std::pair<const uint8_t *, size_t> bytes;
    if (args[2].isString()) {
      words = args[2].asString(rt).utf8(rt);
      bytes = {reinterpret_cast<const uint8_t *>(words.data()), words.size()};
    } else bytes = bytesOf(rt, args[2]);
    std::lock_guard guard(socket->lock);
    if (socket->over || socket->sentClose) return Value();
    socket->sentClose = kind == 8;
    socket->write(kind, bytes.first, bytes.second, kind == 8 ? 0 : bytes.second);
    return Value();
  });
  add(rt, net, "leave", 2, [](Runtime &, const Value *args, size_t) {
    leaveSocket(static_cast<uint32_t>(args[0].asNumber()), args[1].getBool());
    return Value();
  });
  // hear(id): the next event as [kind, value, reason], or undefined.
  add(rt, net, "hear", 1, [](Runtime &rt, const Value *args, size_t) {
    auto socket = socketAt(static_cast<uint32_t>(args[0].asNumber()));
    if (!socket) return Value();
    std::unique_lock guard(socket->lock);
    if (socket->events.empty()) return Value();
    auto event = std::move(socket->events.front());
    socket->events.pop_front();
    socket->held -= event.bytes.size() + 64;
    // Each one is a task of its own.
    if (!socket->events.empty()) socket->bell->tell(socket->id);
    if (socket->paused && socket->held <= mostHeld / 2) {
      socket->paused = false;
      hyloStreamMore(socket->id);
    }
    guard.unlock();
    Value value;
    if (event.kind == Heard::binary) {
      auto bytes = std::make_shared<Bytes>();
      bytes->bytes = std::move(event.bytes);
      value = Value(rt, jsi::ArrayBuffer(rt, std::move(bytes)));
    } else if (event.kind == Heard::text)
      value = Value(rt, text(rt, {reinterpret_cast<const char *>(event.bytes.data()), event.bytes.size()}));
    else value = Value(event.number);
    return Value(rt, jsi::Array::createWithElements(rt, static_cast<int>(event.kind), std::move(value), text(rt, event.text)));
  });
}
}  // namespace

void hyloStreamOpened(uint32_t id) {
  auto socket = socketAt(id);
  if (!socket) return;
  std::lock_guard guard(socket->lock);
  if (socket->over) return;
  auto request = std::move(socket->request);
  socket->sizes.push_back(0);
  if (!hyloStreamWrite(id, {request.begin(), request.end()})) socket->noMemory();
}
bool hyloStreamData(uint32_t id, const void *data, size_t size) {
  auto socket = socketAt(id);
  if (!socket) return true;
  std::lock_guard guard(socket->lock);
  socket->read(static_cast<const uint8_t *>(data), size);
  socket->paused = !socket->over && socket->held >= mostHeld;
  return !socket->paused;
}
void hyloStreamWritten(uint32_t id) {
  auto socket = socketAt(id);
  if (!socket) return;
  std::lock_guard guard(socket->lock);
  if (socket->sizes.empty()) return;
  auto size = static_cast<double>(socket->sizes.front());
  socket->sizes.pop_front();
  if (!size || socket->over) return;
  auto &events = socket->events;
  if (!events.empty() && events.back().kind == Heard::sent) events.back().number += size;
  else socket->tell({Heard::sent, {}, "", size});
}
void hyloStreamEnded(uint32_t id, std::string error) {
  auto socket = socketAt(id);
  if (!socket) return;
  std::lock_guard guard(socket->lock);
  if (socket->over) return;
  socket->over = true;
  socket->tell({Heard::end, {}, std::move(error)});
}

namespace {
