// Runs WebAssembly modules that wabt's wasm2c made C of when the app was built. apis/wasm.ts
// has the JavaScript half, wasm-build.ts the build's. Compile with -fno-rtti.
//
// What belongs to one module, or to a Memory, a Table or a Global that JavaScript made, is a
// Record. JavaScript holds it by its owner, an ArrayBuffer without use of its bytes. Each
// exported function and each buffer of a memory keeps the record too.
//
// A trap is a longjmp to the last call from JavaScript. Between the two there are only C
// frames of the module: a call back to JavaScript returns to script() before anything jumps.
#include "wasm/module.h"
#include "wasm/wasm-rt-exceptions.h"
#include <hermes/VM/BigIntPrimitive.h>
#include <hermes/VM/Callable.h>
#include <hermes/VM/JSArray.h>
#include <hermes/VM/JSArrayBuffer.h>
#include <hermes/VM/Operations.h>
#include <hermes/VM/StackFrame-inline.h>
#include <hermes/VM/StringPrimitive.h>
#include <atomic>
#include <cerrno>
#include <deque>
#include <memory>
#include <pthread.h>
#include <signal.h>
#include <sys/mman.h>
#include <unordered_map>
#include <vector>
using namespace hermes::vm;

namespace {

constexpr uint64_t kPage = WASM_DEFAULT_PAGE_SIZE;
struct Record;
struct State;

// Passed as the instance to a signature's `script`.
struct Slot {
  HYLO_STACK = nullptr;
  WeakRoot<Callable> function; // An import. The record's owner has it.
  PinnedHermesValue pinned;    // Or a function that JavaScript put in a table.
  const HyloSignature *signature = nullptr;
  void *address = nullptr; // Of an imported memory, table or global.
  State *state = nullptr;
};

// A function that JavaScript can call. It is the native function's context.
struct Binding {
  wasm_rt_function_ptr_t function;
  void *instance;
  const HyloSignature *signature;
  Record *record;
  WeakRoot<Callable> callable;
};

struct Memory {
  WeakRoot<JSArrayBuffer> buffer;
  Record *record;
  size_t reserved = 0;
};

struct Record : std::enable_shared_from_this<Record> {
  State *state = nullptr;
  HyloWasmModule *module = nullptr;
  void *instance = nullptr;
  std::vector<Slot> imports;
  std::deque<Slot> scripts;
  std::deque<Memory> memories;
  std::deque<Binding> bindings;
  std::unordered_map<void *, Binding *> byFunction;
  std::vector<std::shared_ptr<Record>> uses;
  WeakRoot<JSArrayBuffer> owner;
  PinnedHermesValue pinned; // The owner, once a table of another record can call this one.
  // Of a Memory, a Table or a Global that JavaScript made.
  wasm_rt_memory_t memory{};
  wasm_rt_funcref_table_t table{};
  HyloValue global{};

  ~Record() {
    if (instance) {
      module->free(instance);
      ::free(instance);
    }
    if (memory.data) wasm_rt_free_memory(&memory);
    if (table.data) wasm_rt_free_funcref_table(&table);
  }
};

// One for each runtime.
struct State {
  Runtime *runtime;
  std::vector<std::weak_ptr<Record>> records;
  PinnedHermesValue makeError; // (kind, message) => Error
  PinnedHermesValue thrown;    // JavaScript's value, while it passes through a module.
  PinnedHermesValue ownerName; // A symbol: the property that holds a function's owner.
};

// A call from JavaScript into a module.
struct Entry {
  jmp_buf jump;
  Entry *previous;
  State *state;
  Record *record; // Of a module that starts, for its memories.
  wasm_rt_jmp_buf *unwind;
  volatile int trap;
};
struct Thread {
  Entry *entry;
  char *low, *high;        // The thread's stack.
  wasm_rt_jmp_buf *unwind; // The innermost `try` of the last entry.
};
__thread Thread thread;
struct Exception {
  wasm_rt_tag_t tag;
  uint32_t size;
  alignas(16) char data[WASM_EXN_MAX_SIZE];
};
__thread Exception exception;
const char scriptTag = 0;
HyloWasmModule *modules;

// A stack that is not the thread's own has no limit here. Hermes checks its own calls.
char *stackLimit() {
  if (!thread.high) {
#ifdef __APPLE__
    thread.high = static_cast<char *>(pthread_get_stackaddr_np(pthread_self()));
    thread.low = thread.high - pthread_get_stacksize_np(pthread_self());
#else
    pthread_attr_t attributes;
    void *low;
    size_t size;
    pthread_getattr_np(pthread_self(), &attributes);
    pthread_attr_getstack(&attributes, &low, &size);
    pthread_attr_destroy(&attributes);
    thread.low = static_cast<char *>(low);
    thread.high = thread.low + size;
#endif
  }
  char *here = static_cast<char *>(__builtin_frame_address(0));
  return here > thread.low && here < thread.high ? thread.low + 200 * 1024 : nullptr;
}

// ---- Memory ----

#if !HYLO_WASM_CHECKS
// The address space of each memory, for the signal handler. An entry is used again.
struct Range {
  std::atomic<uintptr_t> start, end;
  Range *next;
};
std::atomic<Range *> ranges;
struct sigaction before[2];

void fault(int number, siginfo_t *info, void *context) {
  auto at = reinterpret_cast<uintptr_t>(info->si_addr);
  if (thread.entry)
    for (Range *range = ranges; range; range = range->next)
      if (at >= range->start && at < range->end) wasm_rt_trap(WASM_RT_TRAP_OOB);
  // Not ours. Without a handler to pass it to, the access repeats and ends the process.
  struct sigaction &old = before[number == SIGBUS];
  if (old.sa_flags & SA_SIGINFO) old.sa_sigaction(number, info, context);
  else if (old.sa_handler != SIG_DFL && old.sa_handler != SIG_IGN) old.sa_handler(number);
  else sigaction(number, &old, nullptr);
}
void watch(uint8_t *data, size_t size) {
  static bool once = [] {
    struct sigaction action {};
    action.sa_sigaction = fault;
    // The handler does not return after a trap, so the signal must not stay blocked.
    action.sa_flags = SA_SIGINFO | SA_NODEFER;
    sigemptyset(&action.sa_mask);
    sigaction(SIGSEGV, &action, &before[0]);
    sigaction(SIGBUS, &action, &before[1]);
    return true;
  }();
  (void)once;
  auto start = reinterpret_cast<uintptr_t>(data);
  for (Range *range = ranges; range; range = range->next) {
    uintptr_t none = 0;
    if (range->start.compare_exchange_strong(none, start)) {
      range->end = start + size;
      return;
    }
  }
  auto *range = new Range{{start}, {start + size}, ranges};
  while (!ranges.compare_exchange_weak(range->next, range)) {}
}
void unwatch(uint8_t *data) {
  auto start = reinterpret_cast<uintptr_t>(data);
  for (Range *range = ranges; range; range = range->next)
    if (range->start == start) {
      range->end = 0;
      range->start = 0;
      return;
    }
}
#endif

uint8_t *reserve(size_t size) {
  void *data = mmap(nullptr, size, PROT_NONE, MAP_PRIVATE | MAP_ANON | MAP_NORESERVE, -1, 0);
  return data == MAP_FAILED ? nullptr : static_cast<uint8_t *>(data);
}
bool commit(uint8_t *data, size_t size) {
  return !size || mprotect(data, size, PROT_READ | PROT_WRITE) == 0;
}

// Reserves room to grow in place, and commits `size` of it.
bool allocate(wasm_rt_memory_t &memory, Memory &info, uint64_t size) {
#if HYLO_WASM_CHECKS
  uint64_t room = std::max<uint64_t>(memory.max_pages * kPage, kPage);
  const uint64_t least = std::max<uint64_t>(size, kPage);
#else
  uint64_t room = (uint64_t(8) << 30) + kPage; // A 32-bit address and a 32-bit offset.
  const uint64_t least = room;
#endif
  uint8_t *data;
  while (!(data = reserve(room)) && room > least) room = std::max(room / 2, least);
  if (!data) { // Android has room for some 60. Memories that nothing uses may still hold it.
    info.record->state->runtime->collect("WebAssembly memory");
    data = reserve(room);
  }
  if (!data) return false;
  if (!commit(data, size)) {
    munmap(data, room);
    return false;
  }
#if !HYLO_WASM_CHECKS
  watch(data, room);
#endif
  memory.data = data;
  memory.data_end = data + room;
  memory.size = size;
  memory.pages = size / kPage;
  info.reserved = room;
  return true;
}

// The buffers that JavaScript has of a memory end when it grows.
void forget(Memory &info) {
  Runtime &runtime = *info.record->state->runtime;
  if (!info.buffer) return;
  struct : Locals {
    PinnedValue<JSArrayBuffer> buffer;
  } lv;
  LocalsRAII locals(runtime, &lv);
  JSArrayBuffer *buffer = info.buffer.get(runtime, runtime.getHeap());
  info.buffer = CompressedPointer(nullptr);
  if (!buffer || !buffer->attached()) return;
  lv.buffer = buffer;
  JSArrayBuffer::detach(runtime, lv.buffer);
}

std::shared_ptr<Record> makeRecord(State &state, HyloWasmModule *module) {
  auto record = std::make_shared<Record>();
  record->state = &state;
  record->module = module;
  // Those that ended go here, on the runtime's thread.
  std::erase_if(state.records, [](auto &each) { return each.expired(); });
  state.records.push_back(record);
  return record;
}

// ---- Values ----

ExecutionStatus raise(State &state, int kind, const char *text) {
  Runtime &runtime = *state.runtime;
  struct : Locals {
    PinnedValue<> message;
  } lv;
  LocalsRAII locals(runtime, &lv);
  auto message = StringPrimitive::create(runtime, ASCIIRef(text, strlen(text)));
  if (message == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
  lv.message = *message;
  ScopedNativeCallFrame frame(runtime, 2, state.makeError, HermesValue::encodeUndefinedValue(),
                              HermesValue::encodeUndefinedValue());
  if (frame.overflowed()) return runtime.raiseStackOverflow(Runtime::StackOverflowKind::NativeStack);
  frame->getArgRef(0) = HermesValue::encodeTrustedNumberValue(kind);
  frame->getArgRef(1) = lv.message.getHermesValue();
  auto error = Callable::call(frame->getCalleeClosureHandleUnsafe(), runtime);
  if (error == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
  return runtime.setThrownValue(error->get());
}

const char *const kTraps[] = {
    "", "memory access out of bounds", "integer overflow", "divide by zero",
    "float unrepresentable in integer range", "unreachable", "null function or function signature mismatch",
    "null reference", "uncaught exception", "unaligned atomic access", "Maximum call stack size exceeded"};

// JavaScript to WebAssembly. It can call valueOf, and so anything.
CallResult<HyloValue> toValue(Runtime &runtime, char type, Handle<> from) {
  HyloValue to;
  to.j = 0;
  if (type == 'j') {
    auto big = toBigInt_RJS(runtime, from);
    if (big == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
    to.j = vmcast<BigIntPrimitive>(*big)->truncateToSingleDigit();
    return to;
  }
  double number;
  if (LLVM_LIKELY(from->isNumber())) {
    number = from->getNumber();
  } else {
    auto result = toNumber_RJS(runtime, from);
    if (result == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
    number = result->getNumber();
  }
  if (type == 'i') to.i = static_cast<uint32_t>(::hermes::truncateToInt32(number));
  else if (type == 'f') to.f = static_cast<float>(number);
  else to.d = number;
  return to;
}

CallResult<HermesValue> toScript(Runtime &runtime, char type, HyloValue from) {
  switch (type) {
    case 'i': return HermesValue::encodeTrustedNumberValue(static_cast<int32_t>(from.i));
    case 'f': return HermesValue::encodeUntrustedNumberValue(from.f);
    case 'd': return HermesValue::encodeUntrustedNumberValue(from.d);
    default: return BigIntPrimitive::fromSigned(runtime, static_cast<int64_t>(from.j));
  }
}

CallResult<HermesValue> toScripts(Runtime &runtime, const HyloSignature &signature,
                                  const HyloValue *values) {
  if (!signature.results) return HermesValue::encodeUndefinedValue();
  const char *types = signature.types + signature.parameters + 1;
  if (LLVM_LIKELY(signature.results == 1)) return toScript(runtime, *types, *values);
  struct : Locals {
    PinnedValue<JSArray> array;
    PinnedValue<> value;
  } lv;
  LocalsRAII locals(runtime, &lv);
  auto array = JSArray::create(runtime, signature.results, signature.results);
  if (array == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
  lv.array = std::move(*array);
  for (int i = 0; i < signature.results; i++) {
    auto value = toScript(runtime, types[i], values[i]);
    if (value == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
    lv.value = *value;
    if (JSArray::setElementAt(lv.array, runtime, i, lv.value) == ExecutionStatus::EXCEPTION)
      return ExecutionStatus::EXCEPTION;
  }
  return lv.array.getHermesValue();
}

// ---- Calls ----

void enter(Entry &entry, State &state) {
  entry.previous = thread.entry;
  entry.state = &state;
  entry.record = entry.previous ? entry.previous->record : nullptr;
  entry.unwind = thread.unwind;
  entry.trap = WASM_RT_TRAP_NONE;
  thread.unwind = nullptr;
  thread.entry = &entry;
}
void leave(Entry &entry) {
  thread.entry = entry.previous;
  thread.unwind = entry.unwind;
}
LLVM_ATTRIBUTE_NOINLINE ExecutionStatus fail(Entry &entry) {
  leave(entry);
  State &state = *entry.state;
  if (entry.trap == HYLO_TRAP_JAVASCRIPT ||
      (entry.trap == WASM_RT_TRAP_UNCAUGHT_EXCEPTION && exception.tag == &scriptTag)) {
    HermesValue value = state.thrown;
    state.thrown = HermesValue::encodeUndefinedValue();
    return state.runtime->setThrownValue(value);
  }
  return raise(state, entry.trap, kTraps[entry.trap]);
}

CallResult<HermesValue> callModule(void *context, Runtime &runtime) {
  auto &binding = *static_cast<Binding *>(context);
  const HyloSignature &signature = *binding.signature;
  NativeArgs args = runtime.getCurrentFrame().getNativeArgs();
  HyloValue values[HYLO_WASM_VALUES], results[HYLO_WASM_VALUES];
  for (int i = 0; i < signature.parameters; i++) {
    auto value = toValue(runtime, signature.types[i], args.getArgHandle(i));
    if (LLVM_UNLIKELY(value == ExecutionStatus::EXCEPTION)) return ExecutionStatus::EXCEPTION;
    values[i] = *value;
  }
  Entry entry;
  enter(entry, *binding.record->state);
  *static_cast<char **>(binding.instance) = stackLimit();
  if (LLVM_UNLIKELY(_setjmp(entry.jump))) return fail(entry);
  signature.call(binding.function, binding.instance, values, results);
  leave(entry);
  return toScripts(runtime, signature, results);
}

// Calls JavaScript. False leaves the thrown value in the runtime.
bool callScript(Slot &slot, const HyloValue *values, HyloValue *results) {
  Runtime &runtime = *slot.state->runtime;
  const HyloSignature &signature = *slot.signature;
  struct : Locals {
    PinnedValue<> result, item, index;
  } lv;
  LocalsRAII locals(runtime, &lv);
  Callable *function = slot.function ? slot.function.get(runtime, runtime.getHeap())
                                     : vmcast<Callable>(slot.pinned);
  ScopedNativeCallFrame frame(runtime, signature.parameters, function, false,
                              HermesValue::encodeUndefinedValue());
  if (LLVM_UNLIKELY(frame.overflowed())) {
    (void)runtime.raiseStackOverflow(Runtime::StackOverflowKind::NativeStack);
    return false;
  }
  // A bigint is a new object, and making one can collect. The rest of the frame must be valid.
  if (memchr(signature.types, 'j', signature.parameters))
    frame.fillArguments(signature.parameters, HermesValue::encodeUndefinedValue());
  for (int i = 0; i < signature.parameters; i++) {
    auto value = toScript(runtime, signature.types[i], values[i]);
    if (LLVM_UNLIKELY(value == ExecutionStatus::EXCEPTION)) return false;
    frame->getArgRef(i) = *value;
  }
  auto result = Callable::call(frame->getCalleeClosureHandleUnsafe(), runtime);
  if (LLVM_UNLIKELY(result == ExecutionStatus::EXCEPTION)) return false;
  if (!signature.results) return true;
  lv.result = std::move(*result);
  const char *types = signature.types + signature.parameters + 1;
  if (signature.results == 1) {
    auto value = toValue(runtime, *types, lv.result);
    if (LLVM_UNLIKELY(value == ExecutionStatus::EXCEPTION)) return false;
    *results = *value;
    return true;
  }
  // apis/wasm.ts made an array of what the function returned.
  auto array = Handle<JSObject>::dyn_vmcast(Handle<>(lv.result));
  if (!array) return false;
  for (int i = 0; i < signature.results; i++) {
    lv.index = HermesValue::encodeTrustedNumberValue(i);
    auto item = JSObject::getComputed_RJS(array, runtime, lv.index);
    if (item == ExecutionStatus::EXCEPTION) return false;
    lv.item = std::move(*item);
    auto value = toValue(runtime, types[i], lv.item);
    if (value == ExecutionStatus::EXCEPTION) return false;
    results[i] = *value;
  }
  return true;
}

// ---- What JavaScript calls ----

using Result = CallResult<HermesValue>;
Result undefined() { return HermesValue::encodeUndefinedValue(); }
Result numberOf(double value) { return HermesValue::encodeUntrustedNumberValue(value); }
Result addressOf(void *value) { return numberOf(static_cast<double>(reinterpret_cast<uintptr_t>(value))); }

struct Arguments_ {
  State &state;
  Runtime &runtime;
  NativeArgs args;
  Arguments_(void *context, Runtime &runtime)
      : state(*static_cast<State *>(context)),
        runtime(runtime),
        args(runtime.getCurrentFrame().getNativeArgs()) {}
  double number(unsigned i) const { return args.getArg(i).getNumber(); }
  template <typename T> T &at(unsigned i) const {
    return *reinterpret_cast<T *>(static_cast<uintptr_t>(number(i)));
  }
};

// owner(record): the ArrayBuffer whose address is the record's.
Result makeOwner(Runtime &runtime, Record &record) {
  struct : Locals {
    PinnedValue<JSArrayBuffer> buffer;
  } lv;
  LocalsRAII locals(runtime, &lv);
  std::shared_ptr<Record> shared = record.shared_from_this();
  lv.buffer = JSArrayBuffer::create(runtime, runtime.arrayBufferPrototype);
  JSArrayBuffer::setExternalDataBlock(runtime, lv.buffer, reinterpret_cast<uint8_t *>(&record), 0,
                                      shared);
  record.owner.set(runtime, *lv.buffer);
  return lv.buffer.getHermesValue();
}

// The function for JavaScript, always the same one while it is in use.
Result functionFor(Runtime &runtime, State &state, Record &record, wasm_rt_function_ptr_t function,
                   void *instance, const HyloSignature *signature) {
  Binding *&known = record.byFunction[reinterpret_cast<void *>(function)];
  if (known && known->callable)
    if (Callable *callable = known->callable.get(runtime, runtime.getHeap()))
      return HermesValue::encodeObjectValue(callable);
  if (!known) {
    known = &record.bindings.emplace_back();
    known->function = function;
    known->instance = instance;
    known->signature = signature;
    known->record = &record;
  }
  Binding &binding = *known;
  struct : Locals {
    PinnedValue<NativeFunction> function;
    PinnedValue<JSArrayBuffer> owner;
  } lv;
  LocalsRAII locals(runtime, &lv);
  lv.owner = record.owner.get(runtime, runtime.getHeap());
  lv.function = NativeFunction::create(runtime, &binding, callModule,
                                       Predefined::getSymbolID(Predefined::emptyString),
                                       signature->parameters);
  binding.callable.set(runtime, *lv.function);
  if (JSObject::defineNewOwnProperty(lv.function, runtime, state.ownerName.getSymbol(),
                                     PropertyFlags::defaultNewNamedPropertyFlags(), lv.owner) ==
      ExecutionStatus::EXCEPTION)
    return ExecutionStatus::EXCEPTION;
  return lv.function.getHermesValue();
}
Binding *bindingOf(HermesValue value) {
  auto *function = dyn_vmcast<NativeFunction>(value);
  return function && function->getFunctionPtr() == callModule
             ? static_cast<Binding *>(function->getContext())
             : nullptr;
}

// setup(makeError)
Result setup(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  a.state.makeError = a.args.getArg(0);
  return undefined();
}
// find(hash, length): the module's address, or 0.
Result find(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto hash = StringPrimitive::createStringView(runtime, a.args.dyncastArg<StringPrimitive>(0));
  for (HyloWasmModule *module = modules; module; module = module->next)
    if (module->length == a.number(1) && hash.length() == strlen(module->hash) &&
        std::equal(hash.begin(), hash.end(), module->hash))
      return addressOf(module);
  return numberOf(0);
}
// about(module): its JSON.
Result about(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  const char *text = a.at<HyloWasmModule>(0).about;
  return StringPrimitive::createEfficient(
      runtime, UTF8Ref(reinterpret_cast<const uint8_t *>(text), strlen(text)));
}
// create(module): the owner of a new instance, which does not run yet.
Result create(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &module = a.at<HyloWasmModule>(0);
  auto shared = makeRecord(a.state, &module);
  Record &record = *shared;
  record.imports.resize(module.import_count);
  for (int i = 0; i < module.import_count; i++) {
    int signature = module.import_signatures[i];
    record.imports[i].state = &a.state;
    if (signature >= 0) record.imports[i].signature = &module.signatures[signature];
  }
  return makeOwner(runtime, record);
}
// link(record, index, function) or link(record, index, address, its record)
Result link(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &record = a.at<Record>(0);
  Slot &slot = record.imports[static_cast<size_t>(a.number(1))];
  if (auto *function = dyn_vmcast<Callable>(a.args.getArg(2))) {
    slot.function.set(runtime, function);
  } else {
    slot.address = &a.at<char>(2);
    record.uses.push_back(a.at<Record>(3).shared_from_this());
  }
  return undefined();
}
// pin(record): a table that is not its own can call the record from now on.
Result pin(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &record = a.at<Record>(0);
  if (auto *owner = record.owner.get(runtime, runtime.getHeap()))
    record.pinned = HermesValue::encodeObjectValue(owner);
  return undefined();
}
// run(record): the module's start.
Result run(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &record = a.at<Record>(0);
  record.instance = calloc(1, record.module->instance_size);
  *static_cast<char **>(record.instance) = stackLimit();
  Entry entry;
  enter(entry, a.state);
  entry.record = &record;
  if (_setjmp(entry.jump)) return fail(entry);
  record.module->instantiate(record.instance, &record);
  leave(entry);
  return undefined();
}
// get(record, export): a function, or the address of something else.
Result get(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &record = a.at<Record>(0);
  const HyloExport &item = record.module->exports[static_cast<size_t>(a.number(1))];
  if (item.kind == 'f')
    return functionFor(runtime, a.state, record, item.get, record.instance,
                       &record.module->signatures[item.signature]);
  if (item.kind == 'e') return undefined();
  return addressOf(reinterpret_cast<void *(*)(void *)>(item.get)(record.instance));
}

// memory(first, most), table(first, most) and global(): owners.
Result memory(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto shared = makeRecord(a.state, nullptr);
  Record &record = *shared;
  Memory &info = record.memories.emplace_back();
  info.record = &record;
  record.memory.info = &info;
  record.memory.page_size = kPage;
  record.memory.max_pages = static_cast<uint64_t>(a.number(1));
  if (!allocate(record.memory, info, static_cast<uint64_t>(a.number(0)) * kPage))
    return runtime.raiseRangeError("WebAssembly.Memory(): could not allocate memory");
  return makeOwner(runtime, record);
}
Result table(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto shared = makeRecord(a.state, nullptr);
  Record &record = *shared;
  wasm_rt_allocate_funcref_table(&record.table, a.number(0), a.number(1));
  return makeOwner(runtime, record);
}
Result global(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto shared = makeRecord(a.state, nullptr);
  Record &record = *shared;
  return makeOwner(runtime, record);
}
// part(record, kind): the address of the one that JavaScript made.
Result part(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &record = a.at<Record>(0);
  switch (static_cast<int>(a.number(1))) {
    case 0: return addressOf(&record.memory);
    case 1: return addressOf(&record.table);
    default: return addressOf(&record.global);
  }
}

// buffer(memory, its record)
Result buffer(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &memory = a.at<wasm_rt_memory_t>(0);
  auto &info = *static_cast<Memory *>(memory.info);
  if (info.buffer)
    if (auto *known = info.buffer.get(runtime, runtime.getHeap()))
      if (known->attached()) return HermesValue::encodeObjectValue(known);
  struct : Locals {
    PinnedValue<JSArrayBuffer> buffer;
  } lv;
  LocalsRAII locals(runtime, &lv);
  lv.buffer = JSArrayBuffer::create(runtime, runtime.arrayBufferPrototype);
  JSArrayBuffer::setExternalDataBlock(runtime, lv.buffer, memory.data, memory.size,
                                      info.record->shared_from_this());
  info.buffer.set(runtime, *lv.buffer);
  return lv.buffer.getHermesValue();
}
// growMemory(memory, pages): the old number of pages, or -1.
Result growMemory(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &memory = a.at<wasm_rt_memory_t>(0);
  double more = a.number(1);
  if (more == 0) forget(*static_cast<Memory *>(memory.info));
  uint64_t old = wasm_rt_grow_memory(&memory, static_cast<uint64_t>(more));
  return numberOf(old == 0xffffffff ? -1.0 : static_cast<double>(old));
}

// The record of a function in a table: of a module, of an import, or of adapt().
Record *recordOf(State &state, void *instance) {
  for (auto &each : state.records)
    if (auto record = each.lock()) {
      if (record->instance == instance || record.get() == instance) return record.get();
      if (!record->scripts.empty() && &record->scripts.front() == instance) return record.get();
    }
  return nullptr;
}
const HyloSignature *signatureOf(Record &record, wasm_rt_func_type_t id) {
  for (int i = 0; i < record.module->signature_count; i++)
    if (!memcmp(record.module->signatures[i].id, id, 32)) return &record.module->signatures[i];
  return nullptr;
}
// tableSize(table)
Result tableSize(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  return numberOf(a.at<wasm_rt_funcref_table_t>(0).size);
}
// tableGet(table, index): the function or null.
Result tableGet(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  wasm_rt_funcref_t item = a.at<wasm_rt_funcref_table_t>(0).data[static_cast<size_t>(a.number(1))];
  if (!item.func) return HermesValue::encodeNullValue();
  Record *record = recordOf(a.state, item.module_instance);
  const HyloSignature *signature = !record         ? nullptr
                                   : record->module ? signatureOf(*record, item.func_type)
                                                    : record->scripts.front().signature;
  if (!signature) return runtime.raiseTypeError("WebAssembly.Table.get(): the function has no owner");
  return functionFor(runtime, a.state, *record, item.func, item.module_instance, signature);
}
// tableSet(table, index, function or null): false when it is another function.
Result tableSet(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto &item = a.at<wasm_rt_funcref_table_t>(0).data[static_cast<size_t>(a.number(1))];
  if (!a.args.getArg(2).isObject()) {
    item = wasm_rt_funcref_null_value;
    return HermesValue::encodeBoolValue(true);
  }
  Binding *binding = bindingOf(a.args.getArg(2));
  if (!binding) return HermesValue::encodeBoolValue(false);
  item = {binding->signature->id, binding->function, {nullptr}, binding->instance};
  if (auto *owner = binding->record->owner.get(runtime, runtime.getHeap()))
    binding->record->pinned = HermesValue::encodeObjectValue(owner);
  return HermesValue::encodeBoolValue(true);
}
// tableGrow(table, more)
Result tableGrow(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  uint32_t old = wasm_rt_grow_funcref_table(&a.at<wasm_rt_funcref_table_t>(0),
                                            static_cast<uint32_t>(a.number(1)),
                                            wasm_rt_funcref_null_value);
  return numberOf(old == UINT32_MAX ? -1.0 : old);
}
// adapt(function, "ii>i"): a module's function that calls JavaScript's, as Emscripten's
// addFunction makes one. Undefined when no module has the type.
Result adapt(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  auto types = StringPrimitive::createStringView(runtime, a.args.dyncastArg<StringPrimitive>(1));
  for (HyloWasmModule *module = modules; module; module = module->next)
    for (int i = 0; i < module->signature_count; i++) {
      const HyloSignature &signature = module->signatures[i];
      if (types.length() != strlen(signature.types) ||
          !std::equal(types.begin(), types.end(), signature.types))
        continue;
      struct : Locals {
        PinnedValue<> owner;
      } lv;
      LocalsRAII locals(runtime, &lv);
      auto shared = makeRecord(a.state, nullptr);
      Record &record = *shared;
      auto owner = makeOwner(runtime, record);
      lv.owner = *owner;
      Slot &slot = record.scripts.emplace_back();
      slot.state = &a.state;
      slot.signature = &signature;
      slot.pinned = a.args.getArg(0);
      return functionFor(runtime, a.state, record, signature.script, &slot, &signature);
    }
  return undefined();
}

// readGlobal(global, type code), writeGlobal(global, type code, value)
Result readGlobal(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  char type = static_cast<char>(a.number(1));
  HyloValue value;
  memcpy(&value, &a.at<char>(0), type == 'i' || type == 'f' ? 4 : 8);
  return toScript(runtime, type, value);
}
Result writeGlobal(void *context, Runtime &runtime) {
  Arguments_ a(context, runtime);
  char type = static_cast<char>(a.number(1));
  auto value = toValue(runtime, type, a.args.getArgHandle(2));
  if (value == ExecutionStatus::EXCEPTION) return ExecutionStatus::EXCEPTION;
  memcpy(&a.at<char>(0), &*value, type == 'i' || type == 'f' ? 4 : 8);
  return undefined();
}

} // namespace

// ---- What the modules call ----

extern "C" {

void hylo_wasm_add(HyloWasmModule *module) {
  module->prepare();
  module->next = modules;
  modules = module;
}
void *hylo_wasm_slot(void *imports, int index) {
  return &static_cast<Record *>(imports)->imports[index];
}
void *hylo_wasm_address(void *imports, int index) {
  return static_cast<Record *>(imports)->imports[index].address;
}
void hylo_wasm_script(void *slot, const HyloValue *arguments, HyloValue *results) {
  State &state = *static_cast<Slot *>(slot)->state;
  if (LLVM_LIKELY(callScript(*static_cast<Slot *>(slot), arguments, results))) return;
  state.thrown = state.runtime->getThrownValue();
  state.runtime->clearThrownValue();
  // A module with exceptions can catch JavaScript's too.
  if (!thread.unwind) wasm_rt_trap(HYLO_TRAP_JAVASCRIPT);
  wasm_rt_load_exception(&scriptTag, 0, nullptr);
  wasm_rt_throw();
}

void wasm_rt_trap(wasm_rt_trap_t trap) {
  thread.entry->trap = trap;
  _longjmp(thread.entry->jump, 1);
}
void wasm_rt_load_exception(const wasm_rt_tag_t tag, uint32_t size, const void *values) {
  exception.tag = tag;
  exception.size = size;
  if (size) memcpy(exception.data, values, size);
}
void wasm_rt_throw(void) {
  if (!thread.unwind) wasm_rt_trap(WASM_RT_TRAP_UNCAUGHT_EXCEPTION);
  _longjmp(thread.unwind->buffer, 1);
}
WASM_RT_UNWIND_TARGET *wasm_rt_get_unwind_target(void) { return thread.unwind; }
void wasm_rt_set_unwind_target(WASM_RT_UNWIND_TARGET *target) { thread.unwind = target; }
wasm_rt_tag_t wasm_rt_exception_tag(void) { return exception.tag; }
uint32_t wasm_rt_exception_size(void) { return exception.size; }
void *wasm_rt_exception(void) { return exception.data; }

void wasm_rt_allocate_memory(wasm_rt_memory_t *memory, uint64_t pages, uint64_t max_pages, bool is64,
                             uint32_t page_size) {
  Record &record = *thread.entry->record;
  Memory &info = record.memories.emplace_back();
  info.record = &record;
  memset(memory, 0, sizeof *memory);
  memory->info = &info;
  memory->page_size = page_size;
  memory->is64 = is64;
  memory->max_pages = max_pages;
  if (!allocate(*memory, info, pages * kPage)) wasm_rt_trap(WASM_RT_TRAP_OOB);
}
uint64_t wasm_rt_grow_memory(wasm_rt_memory_t *memory, uint64_t delta) {
  uint64_t old = memory->pages, pages = old + delta;
  if (!delta) return old;
  if (pages < old || pages > memory->max_pages) return UINT32_MAX;
  auto &info = *static_cast<Memory *>(memory->info);
  uint64_t size = pages * kPage;
  if (size > info.reserved) { // Only with checks: there the room can be less than the maximum.
    uint8_t *data = memory->data;
    uint64_t length = memory->size, room = info.reserved;
    if (!allocate(*memory, info, size)) return UINT32_MAX;
    memcpy(memory->data, data, length);
    forget(info);
    munmap(data, room);
    return old;
  }
  if (!commit(memory->data + memory->size, size - memory->size)) return UINT32_MAX;
  forget(info);
  memory->pages = pages;
  memory->size = size;
  return old;
}
void wasm_rt_free_memory(wasm_rt_memory_t *memory) {
  if (!memory->data) return;
#if !HYLO_WASM_CHECKS
  unwatch(memory->data);
#endif
  munmap(memory->data, memory->data_end - memory->data);
  memory->data = nullptr;
}
void wasm_rt_allocate_funcref_table(wasm_rt_funcref_table_t *table, uint32_t elements, uint32_t most) {
  table->data = static_cast<wasm_rt_funcref_t *>(calloc(elements + 1, sizeof(wasm_rt_funcref_t)));
  table->size = elements;
  table->max_size = most;
}
void wasm_rt_free_funcref_table(wasm_rt_funcref_table_t *table) {
  ::free(table->data);
  table->data = nullptr;
}
uint32_t wasm_rt_grow_funcref_table(wasm_rt_funcref_table_t *table, uint32_t delta,
                                    wasm_rt_funcref_t init) {
  uint32_t old = table->size;
  uint64_t size = uint64_t(old) + delta;
  if (size > table->max_size || size > 10'000'000) return UINT32_MAX;
  void *data = realloc(table->data, (size + 1) * sizeof(wasm_rt_funcref_t));
  if (!data) return UINT32_MAX;
  table->data = static_cast<wasm_rt_funcref_t *>(data);
  for (uint64_t i = old; i < size; i++) table->data[i] = init;
  table->size = static_cast<uint32_t>(size);
  return old;
}

void *hylo_install_wasm(void *vmRuntime) {
  Runtime &runtime = *static_cast<Runtime *>(vmRuntime);
  auto *state = new State{&runtime};
  runtime.addCustomRootsFunction([state](GC *, RootAcceptor &acceptor) {
    acceptor.accept(state->makeError);
    acceptor.accept(state->thrown);
    acceptor.accept(state->ownerName);
    for (auto &each : state->records)
      if (auto record = each.lock()) {
        acceptor.accept(record->pinned);
        for (Slot &slot : record->scripts) acceptor.accept(slot.pinned);
      }
  });
  runtime.addCustomWeakRootsFunction([state](GC *, WeakRootAcceptor &acceptor) {
    auto accept = [&](auto &root) {
      if (root) acceptor.acceptWeak(root);
    };
    for (auto &each : state->records)
      if (auto record = each.lock()) {
        accept(record->owner);
        for (Slot &slot : record->imports) accept(slot.function);
        for (Memory &memory : record->memories) accept(memory.buffer);
        for (Binding &binding : record->bindings) accept(binding.callable);
      }
  });
  struct : Locals {
    PinnedValue<SymbolID> name;
    PinnedValue<NativeFunction> function;
    PinnedValue<JSObject> object;
    PinnedValue<StringPrimitive> text;
  } lv;
  LocalsRAII locals(runtime, &lv);
  lv.text = StringPrimitive::createNoThrow(runtime, "hylo.owner").get();
  state->ownerName = HermesValue::encodeSymbolValue(
      *runtime.getIdentifierTable().createNotUniquedSymbol(runtime, lv.text));
  lv.object = JSObject::create(runtime);
  auto symbol = [&](const char *text) {
    ASCIIRef ref(text, strlen(text));
    lv.name = *runtime.getIdentifierTable().getSymbolID(runtime, ref, ::hermes::hashString(ref));
  };
  const std::pair<const char *, NativeFunctionPtr> functions[] = {
      {"setup", setup}, {"find", find}, {"about", about}, {"create", create}, {"link", link},
      {"pin", pin}, {"run", run}, {"get", get}, {"memory", memory}, {"table", table},
      {"global", global}, {"part", part}, {"buffer", buffer}, {"growMemory", growMemory},
      {"tableSize", tableSize}, {"tableGet", tableGet}, {"tableSet", tableSet},
      {"tableGrow", tableGrow}, {"adapt", adapt}, {"readGlobal", readGlobal},
      {"writeGlobal", writeGlobal}};
  for (auto [text, call] : functions) {
    symbol(text);
    lv.function = NativeFunction::create(runtime, state, call, lv.name.get(), 0);
    (void)JSObject::putNamed_RJS(lv.object, runtime, lv.name.get(), lv.function);
  }
  symbol("hyloWasm");
  (void)JSObject::putNamed_RJS(runtime.getGlobal(), runtime, lv.name.get(), lv.object);
  return state;
}
void hylo_end_wasm(void *state) { delete static_cast<State *>(state); }

} // extern "C"
