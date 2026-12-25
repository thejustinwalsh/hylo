// ReadableStream, WritableStream and TransformStream, by the algorithms of
// https://streams.spec.whatwg.org. A byte stream works with the default reader.
// The "byob" reader, which fills the caller's own buffer, is not here.
import { native } from "../native.ts";
import { AbortController, AbortSignal, onAbort } from "./events.ts";

interface Deferred {
  promise: Promise<any>;
  resolve(value?: unknown): void;
  reject(reason: unknown): void;
  pending: boolean;
}
const nothing = () => {};
const { then } = Promise.prototype;
/** then, also on a page that replaced it. */
const settle = (
  promise: Promise<unknown>,
  good?: (value: any) => unknown,
  bad?: (reason: unknown) => unknown,
): Promise<any> => Reflect.apply(then, promise, [good, bad]);
/** A rejection that somebody else may never look at. */
const quiet = <T>(promise: Promise<T>): Promise<T> => (
  void settle(promise, undefined, nothing),
  promise
);
function defer(): Deferred {
  const own = { pending: true } as Deferred;
  own.promise = new Promise((resolve, reject) => {
    own.resolve = (value) => {
      own.pending = false;
      resolve(value);
    };
    own.reject = (reason) => {
      own.pending = false;
      reject(reason);
    };
  });
  return own;
}
const resolved = (): Deferred => {
  const own = defer();
  own.resolve();
  return own;
};
const rejected = (reason: unknown): Deferred => {
  const own = defer();
  own.reject(reason);
  void quiet(own.promise);
  return own;
};
/** Replaces a promise that is already settled, so that a later look finds the reason. */
function rejectOrReplace(old: Deferred, reason: unknown): Deferred {
  if (!old.pending) return rejected(reason);
  old.reject(reason);
  void quiet(old.promise);
  return old;
}

type Dictionary = Record<string, any>;
function dictionary(value: unknown, name: string): Dictionary {
  if (value === undefined || value === null) return Object.create(null);
  if (typeof value !== "object" && typeof value !== "function")
    throw new TypeError(`${name} must be an object`);
  return value as Dictionary;
}
type Step = (...values: any[]) => Promise<any>;
const promised = (value: unknown) => new Promise((resolve) => resolve(value));
/** A method of the page's object as a function that always gives a promise. */
function method(from: Dictionary, name: string): Step | undefined {
  const call = from[name];
  if (call === undefined) return undefined;
  if (typeof call !== "function") throw new TypeError(`${name} must be a function`);
  return (...values) => attempt(() => Reflect.apply(call, from, values));
}
function attempt(call: () => unknown): Promise<any> {
  try {
    const result = call();
    return result instanceof Promise ? result : Promise.resolve(result);
  } catch (error) {
    return Promise.reject(error);
  }
}
const done = () => Promise.resolve();

type Size = (chunk: unknown) => unknown;
interface Queue {
  items: { value: unknown; size: number }[];
  total: number;
  high: number;
  sizeOf: Size | undefined;
}
/** What the page's strategy says. `checked` looks at the numbers, later than the source's parts. */
function strategy(value: unknown): Queue {
  const { highWaterMark, size } = dictionary(value, "The strategy");
  const high = highWaterMark === undefined ? undefined : Number(highWaterMark);
  if (size !== undefined && typeof size !== "function")
    throw new TypeError("size must be a function");
  return { items: [], total: 0, high: high as number, sizeOf: size && ((chunk) => size(chunk)) };
}
function checked(queue: Queue, high: number): Queue {
  queue.high ??= high;
  if (Number.isNaN(queue.high) || queue.high < 0)
    throw new RangeError("highWaterMark must be a number that is not negative");
  return queue;
}
const plain = (high: number): Queue => ({ items: [], total: 0, high, sizeOf: undefined });
function put(queue: Queue, value: unknown, size: unknown): void {
  const number = Number(size);
  if (!(number >= 0) || number === Infinity)
    throw new RangeError("The size of a chunk must be a finite number that is not negative");
  queue.items.push({ value, size: number });
  queue.total += number;
}
function take(queue: Queue): unknown {
  const { value, size } = queue.items.shift()!;
  // Sums of fractions can end a little below zero.
  queue.total = Math.max(queue.total - size, 0);
  return value;
}
function empty(queue: Queue): void {
  queue.items = [];
  queue.total = 0;
}

// Reading

interface Read {
  chunk(value: unknown): void;
  close(): void;
  error(reason: unknown): void;
}
interface ReaderState {
  source: Source | undefined;
  closed: Deferred;
  waiting: Read[];
}
interface Source {
  state: "readable" | "closed" | "errored";
  reader: ReaderState | undefined;
  error: unknown;
  disturbed: boolean;
  queue: Queue;
  started: boolean;
  closing: boolean;
  pulling: boolean;
  pullAgain: boolean;
  bytes: boolean;
  pull: Step;
  cancel: Step;
}
const newSource = (queue: Queue, pull: Step, cancel: Step, bytes = false): Source => ({
  state: "readable",
  reader: undefined,
  error: undefined,
  disturbed: false,
  queue,
  started: false,
  closing: false,
  pulling: false,
  pullAgain: false,
  bytes,
  pull,
  cancel,
});
const isOpen = (source: Source) => !source.closing && source.state === "readable";
function wants(source: Source): boolean {
  if (!isOpen(source) || !source.started) return false;
  return !!source.reader?.waiting.length || source.queue.high > source.queue.total;
}
function pull(source: Source): void {
  if (!wants(source)) return;
  if (source.pulling) {
    source.pullAgain = true;
    return;
  }
  source.pulling = true;
  settle(
    source.pull(),
    () => {
      source.pulling = false;
      if (!source.pullAgain) return;
      source.pullAgain = false;
      pull(source);
    },
    (reason) => failSource(source, reason),
  );
}
function start(source: Source, result: Promise<unknown>): void {
  settle(
    result,
    () => {
      source.started = true;
      pull(source);
    },
    (reason) => failSource(source, reason),
  );
}
const forget = (source: Source) => {
  source.pull = source.cancel = done;
  source.queue.sizeOf = undefined;
};
function enqueue(source: Source, chunk: unknown): void {
  if (!isOpen(source)) return;
  if (source.reader?.waiting.length) source.reader.waiting.shift()!.chunk(chunk);
  else {
    try {
      const { sizeOf } = source.queue;
      put(
        source.queue,
        chunk,
        source.bytes ? (chunk as Uint8Array).byteLength : sizeOf ? sizeOf(chunk) : 1,
      );
    } catch (error) {
      failSource(source, error);
      throw error;
    }
  }
  pull(source);
}
function closeSource(source: Source): void {
  if (!isOpen(source)) return;
  source.closing = true;
  if (source.queue.items.length) return;
  forget(source);
  endSource(source);
}
function endSource(source: Source): void {
  source.state = "closed";
  const { reader } = source;
  if (!reader) return;
  reader.closed.resolve();
  for (const read of reader.waiting.splice(0)) read.close();
}
function failSource(source: Source, reason: unknown): void {
  if (source.state !== "readable") return;
  empty(source.queue);
  forget(source);
  source.state = "errored";
  source.error = reason;
  const { reader } = source;
  if (!reader) return;
  reader.closed.reject(reason);
  void quiet(reader.closed.promise);
  for (const read of reader.waiting.splice(0)) read.error(reason);
}
function cancelSource(source: Source, reason?: unknown): Promise<undefined> {
  source.disturbed = true;
  if (source.state === "closed") return Promise.resolve(undefined);
  if (source.state === "errored") return Promise.reject(source.error);
  endSource(source);
  empty(source.queue);
  const result = source.cancel(reason);
  forget(source);
  return settle(result, () => undefined);
}
function lockSource(source: Source): ReaderState {
  if (source.reader) throw new TypeError("The stream already has a reader");
  const closed =
    source.state === "readable"
      ? defer()
      : source.state === "closed"
        ? resolved()
        : rejected(source.error);
  return (source.reader = { source, closed, waiting: [] });
}
function releaseReader(reader: ReaderState): void {
  const { source } = reader;
  if (!source) return;
  const reason = new TypeError("The reader was released");
  reader.closed = rejectOrReplace(reader.closed, reason);
  source.reader = reader.source = undefined;
  for (const read of reader.waiting.splice(0)) read.error(reason);
}
function readFrom(reader: ReaderState, read: Read): void {
  const source = reader.source!;
  source.disturbed = true;
  if (source.state === "closed") return read.close();
  if (source.state === "errored") return read.error(source.error);
  if (!source.queue.items.length) {
    reader.waiting.push(read);
    return pull(source);
  }
  const chunk = take(source.queue);
  if (source.closing && !source.queue.items.length) {
    forget(source);
    endSource(source);
  } else pull(source);
  read.chunk(chunk);
}

const key = Symbol("Hylo's streams");
const illegal = (given: unknown) => {
  if (given !== key) throw new TypeError("Illegal constructor");
};
/** Makes the names of a class visible in a loop, as those of the web's classes are. */
function show(of: { prototype: object }, ...names: string[]): void {
  for (const name of names) Object.defineProperty(of.prototype, name, { enumerable: true });
}

export class ReadableStreamDefaultController {
  readonly #source: Source;
  constructor(given: unknown, source: Source) {
    illegal(given);
    this.#source = source;
  }
  get desiredSize(): number | null {
    return room(this.#source);
  }
  close(): void {
    const source = this.#source;
    if (!isOpen(source)) throw new TypeError("The stream is closed already");
    closeSource(source);
  }
  enqueue(chunk?: unknown): void {
    const source = this.#source;
    if (!isOpen(source)) throw new TypeError("The stream is closed and takes no chunk");
    enqueue(source, chunk);
  }
  error(reason?: unknown): void {
    failSource(this.#source, reason);
  }
  get [Symbol.toStringTag]() {
    return "ReadableStreamDefaultController";
  }
}
show(ReadableStreamDefaultController, "desiredSize", "close", "enqueue", "error");
const room = ({ state, queue }: Source) =>
  state === "errored" ? null : state === "closed" ? 0 : queue.high - queue.total;

export class ReadableByteStreamController {
  readonly #source: Source;
  constructor(given: unknown, source: Source) {
    illegal(given);
    this.#source = source;
  }
  /** Only a "byob" reader makes one. */
  get byobRequest(): null {
    return null;
  }
  get desiredSize(): number | null {
    return room(this.#source);
  }
  close(): void {
    if (!isOpen(this.#source)) throw new TypeError("The stream is closed already");
    closeSource(this.#source);
  }
  enqueue(chunk: ArrayBufferView<ArrayBuffer>): void {
    if (!ArrayBuffer.isView(chunk)) throw new TypeError("A byte stream takes a view of a buffer");
    if (!chunk.byteLength) throw new TypeError("A byte stream takes no empty chunk");
    if (!isOpen(this.#source)) throw new TypeError("The stream is closed and takes no chunk");
    const { byteOffset, byteLength } = chunk;
    const bytes = new Uint8Array(chunk.buffer.slice(0), byteOffset, byteLength);
    // The page's buffer moves into the stream.
    native.detach(chunk.buffer);
    enqueue(this.#source, bytes);
  }
  error(reason?: unknown): void {
    failSource(this.#source, reason);
  }
  get [Symbol.toStringTag]() {
    return "ReadableByteStreamController";
  }
}
show(ReadableByteStreamController, "byobRequest", "desiredSize", "close", "enqueue", "error");

export class ReadableStreamDefaultReader {
  readonly #reader: ReaderState;
  constructor(stream: ReadableStream) {
    this.#reader = lockSource(sourceOf(stream));
  }
  get closed(): Promise<undefined> {
    return this.#reader.closed.promise;
  }
  async cancel(reason?: unknown): Promise<undefined> {
    const { source } = this.#reader;
    if (!source) throw new TypeError("The reader was released");
    return cancelSource(source, reason);
  }
  read(): Promise<{ done: boolean; value: any }> {
    // A wrong `this` gives a rejected promise, as every method with a promise does.
    return new Promise((resolve, reject) => {
      const reader = this.#reader;
      if (!reader.source) throw new TypeError("The reader was released");
      readFrom(reader, {
        chunk: (value) => resolve({ value, done: false }),
        close: () => resolve({ value: undefined, done: true }),
        error: reject,
      });
    });
  }
  releaseLock(): void {
    releaseReader(this.#reader);
  }
  get [Symbol.toStringTag]() {
    return "ReadableStreamDefaultReader";
  }
}
show(ReadableStreamDefaultReader, "closed", "cancel", "read", "releaseLock");

let sourceOf: (stream: ReadableStream) => Source;
let streamOf: (source: Source) => ReadableStream;
export interface PipeOptions {
  preventClose?: boolean;
  preventAbort?: boolean;
  preventCancel?: boolean;
  signal?: AbortSignal;
}
function pipeOptions(value: unknown) {
  const from = dictionary(value, "The options");
  const preventAbort = !!from.preventAbort;
  const preventCancel = !!from.preventCancel;
  const preventClose = !!from.preventClose;
  const { signal } = from;
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw new TypeError("signal must be an AbortSignal");
  return { preventAbort, preventCancel, preventClose, signal };
}
export class ReadableStream {
  #source: Source;
  static {
    sourceOf = (stream) => {
      if (!(stream instanceof ReadableStream)) throw new TypeError("This is not a ReadableStream");
      return stream.#source;
    };
    streamOf = (source) => {
      const stream = new ReadableStream();
      stream.#source = source;
      return stream;
    };
  }
  constructor(from: unknown = Object.create(null), queue?: unknown) {
    if (from === null) throw new TypeError("The source must be an object");
    const byStrategy = strategy(queue);
    const given = dictionary(from, "The source");
    const chunkSize = given.autoAllocateChunkSize;
    const cancel = method(given, "cancel");
    const pulled = method(given, "pull");
    const begin = given.start;
    const type = given.type === undefined ? undefined : String(given.type);
    if (begin !== undefined && typeof begin !== "function")
      throw new TypeError("start must be a function");
    if (type !== undefined && type !== "bytes")
      throw new TypeError(`"${type}" is not a type of stream`);
    if (type && chunkSize !== undefined)
      throw new TypeError("Hylo on Hermes has no autoAllocateChunkSize. Enqueue your own chunks.");
    if (type && byStrategy.sizeOf) throw new RangeError("A byte stream has no size function");
    const source = newSource(checked(byStrategy, type ? 0 : 1), done, cancel ?? done, !!type);
    this.#source = source;
    const controller = type
      ? new ReadableByteStreamController(key, source)
      : new ReadableStreamDefaultController(key, source);
    if (pulled) source.pull = () => pulled(controller);
    // An error of start is an error of the constructor.
    const result = begin && Reflect.apply(begin, given, [controller]);
    start(source, promised(result));
  }
  static from(list: unknown): ReadableStream {
    return streamOf(fromIterable(list));
  }
  get locked(): boolean {
    return !!this.#source.reader;
  }
  async cancel(reason?: unknown): Promise<undefined> {
    if (this.#source.reader) throw new TypeError("The stream has a reader");
    return cancelSource(this.#source, reason);
  }
  getReader(options?: { mode?: string }): ReadableStreamDefaultReader {
    const { mode } = dictionary(options, "The options");
    if (mode !== undefined)
      throw new TypeError(
        String(mode) === "byob"
          ? 'Hylo on Hermes has no "byob" reader. Use getReader().'
          : `"${mode}" is not a mode of a reader`,
      );
    return new ReadableStreamDefaultReader(this);
  }
  pipeThrough(pair: { readable: any; writable: any }, options?: PipeOptions): any {
    const source = this.#source;
    const transform = dictionary(pair, "The transform");
    const { readable } = transform;
    sourceOf(readable);
    const target = sinkOf(transform.writable);
    const given = pipeOptions(options);
    if (source.reader) throw new TypeError("The stream has a reader");
    if (target.writer) throw new TypeError("The transform's writable stream has a writer");
    void quiet(pipe(source, target, given));
    return readable;
  }
  async pipeTo(target: WritableStream, options?: PipeOptions): Promise<undefined> {
    const source = this.#source;
    const sink = sinkOf(target);
    const given = pipeOptions(options);
    if (source.reader) throw new TypeError("The stream has a reader");
    if (sink.writer) throw new TypeError("The target has a writer");
    return pipe(source, sink, given);
  }
  tee(): [ReadableStream, ReadableStream] {
    return tee(this.#source).map(streamOf) as [ReadableStream, ReadableStream];
  }
  values(options?: { preventCancel?: boolean }): AsyncIterableIterator<any> {
    const keep = !!dictionary(options, "The options").preventCancel;
    return iterate(lockSource(this.#source), keep);
  }
  get [Symbol.toStringTag]() {
    return "ReadableStream";
  }
  declare [Symbol.asyncIterator]: ReadableStream["values"];
}
Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
  value: ReadableStream.prototype.values,
  configurable: true,
  writable: true,
});
show(ReadableStream, "cancel", "getReader", "locked", "pipeThrough", "pipeTo", "tee", "values");
Object.defineProperty(ReadableStream, "from", { enumerable: true });

// Hermes has no async generators, so it has no prototype that they share either.
const iteratorPrototype: object = Object.create(
  Object.defineProperty({}, Symbol.asyncIterator, {
    value: {
      [Symbol.asyncIterator]: function (this: unknown) {
        return this;
      },
    }[Symbol.asyncIterator],
    configurable: true,
    writable: true,
  }),
);
const iterators = new WeakMap<object, { next: Step; return: Step }>();
Object.defineProperties(iteratorPrototype, {
  next: {
    value: function next(this: object) {
      const own = iterators.get(this);
      return own ? own.next() : Promise.reject(new TypeError("This is not a stream's iterator"));
    },
    enumerable: true,
    configurable: true,
    writable: true,
  },
  return: {
    value: function (this: object, value: unknown) {
      const own = iterators.get(this);
      return own
        ? own.return(value)
        : Promise.reject(new TypeError("This is not a stream's iterator"));
    },
    enumerable: true,
    configurable: true,
    writable: true,
  },
});
Object.defineProperty((iteratorPrototype as Dictionary).return, "name", { value: "return" });
function iterate(reader: ReaderState, keep: boolean): AsyncIterableIterator<any> {
  let last: Promise<any> | undefined;
  let finished = false;
  const next = () =>
    new Promise((resolve, reject) => {
      if (finished) return resolve({ value: undefined, done: true });
      readFrom(reader, {
        // The next call of the iterator starts one step later, as in browsers.
        chunk: (value) => queueMicrotask(() => resolve({ value, done: false })),
        close() {
          finished = true;
          releaseReader(reader);
          resolve({ value: undefined, done: true });
        },
        error(reason) {
          finished = true;
          releaseReader(reader);
          reject(reason);
        },
      });
    });
  const end = async (value: unknown) => {
    if (finished) return { value, done: true };
    finished = true;
    const result = keep ? undefined : cancelSource(reader.source!, value);
    releaseReader(reader);
    await result;
    return { value, done: true };
  };
  const after = (step: Step) => (last = last ? settle(last, step, step) : step());
  const iterator = Object.create(iteratorPrototype);
  iterators.set(iterator, { next: () => after(next), return: (value) => after(() => end(value)) });
  return iterator;
}

function fromIterable(list: unknown): Source {
  const make =
    (list as Dictionary)?.[Symbol.asyncIterator as never] ??
    (list as Dictionary)?.[Symbol.iterator as never];
  if (typeof make !== "function") throw new TypeError("ReadableStream.from needs an iterable");
  const iterator = Reflect.apply(make, list, []) as Dictionary;
  const isObject = (value: unknown): value is Dictionary =>
    (typeof value === "object" && value !== null) || typeof value === "function";
  if (!isObject(iterator)) throw new TypeError("The iterator is not an object");
  const { next } = iterator;
  // A plain iterator can hold promises, and an async one gives its values as they are.
  const isPlain = (list as Dictionary)[Symbol.asyncIterator as never] == null;
  const source = newSource(
    plain(0),
    async () => {
      const result = await Reflect.apply(next, iterator, []);
      if (!isObject(result)) throw new TypeError("The iterator's result is not an object");
      if (result.done) closeSource(source);
      else enqueue(source, isPlain ? await result.value : result.value);
    },
    async (reason) => {
      const end = iterator.return;
      if (end === undefined || end === null) return;
      if (!isObject(await Reflect.apply(end, iterator, [reason])))
        throw new TypeError("The iterator's result is not an object");
    },
  );
  start(source, done());
  return source;
}

function tee(source: Source): [Source, Source] {
  const reader = lockSource(source);
  let reading = false;
  let again = false;
  const canceled = [false, false];
  const reasons: unknown[] = [undefined, undefined];
  const result = defer();
  const pullBoth = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    readFrom(reader, {
      chunk: (value) =>
        queueMicrotask(() => {
          again = false;
          branches.forEach((branch, index) => {
            if (canceled[index]) return;
            const copy = source.bytes && index ? (value as Uint8Array).slice() : value;
            enqueue(branch, copy);
          });
          reading = false;
          if (again) void pullBoth();
        }),
      close() {
        reading = false;
        branches.forEach((branch, index) => canceled[index] || closeSource(branch));
        if (!canceled[0] || !canceled[1]) result.resolve();
      },
      error() {
        reading = false;
      },
    });
  };
  const branches = [0, 1].map((index) =>
    newSource(
      plain(source.bytes ? 0 : 1),
      pullBoth,
      (reason) => {
        canceled[index] = true;
        reasons[index] = reason;
        if (canceled[0] && canceled[1]) result.resolve(cancelSource(source, reasons));
        return result.promise;
      },
      source.bytes,
    ),
  ) as [Source, Source];
  for (const branch of branches) start(branch, done());
  settle(reader.closed.promise, undefined, (reason) => {
    for (const branch of branches) failSource(branch, reason);
    if (!canceled[0] || !canceled[1]) result.resolve();
  });
  return branches;
}

// Writing

interface WriterState {
  sink: Sink | undefined;
  ready: Deferred;
  closed: Deferred;
}
interface Sink {
  state: "writable" | "erroring" | "closed" | "errored";
  writer: WriterState | undefined;
  error: unknown;
  /** The writes that wait, one for each chunk of the queue. */
  writes: Deferred[];
  writing: Deferred | undefined;
  toClose: Deferred | undefined;
  closing: Deferred | undefined;
  abort: { result: Deferred; reason: unknown; wasErroring: boolean } | undefined;
  full: boolean;
  queue: Queue;
  started: boolean;
  aborter: AbortController;
  write: Step;
  close: Step;
  cancel: Step;
}
const closeMark = {};
const newSink = (queue: Queue, write: Step, close: Step, cancel: Step): Sink => ({
  state: "writable",
  writer: undefined,
  error: undefined,
  writes: [],
  writing: undefined,
  toClose: undefined,
  closing: undefined,
  abort: undefined,
  full: queue.high <= 0,
  queue,
  started: false,
  aborter: new AbortController(),
  write,
  close,
  cancel,
});
const willClose = (sink: Sink) => !!(sink.toClose ?? sink.closing);
const forgetSink = (sink: Sink) => {
  sink.write = sink.close = sink.cancel = done;
  sink.queue.sizeOf = undefined;
};
function startSink(sink: Sink, result: Promise<unknown>): void {
  settle(
    result,
    () => {
      sink.started = true;
      advance(sink);
    },
    (reason) => {
      sink.started = true;
      stop(sink, reason);
    },
  );
}
function stop(sink: Sink, reason: unknown): void {
  if (sink.state === "writable") startErroring(sink, reason);
  else finishErroring(sink);
}
function startErroring(sink: Sink, reason: unknown): void {
  sink.state = "erroring";
  sink.error = reason;
  if (sink.writer) sink.writer.ready = rejectOrReplace(sink.writer.ready, reason);
  if (!sink.writing && !sink.closing && sink.started) finishErroring(sink);
}
function finishErroring(sink: Sink): void {
  sink.state = "errored";
  empty(sink.queue);
  for (const write of sink.writes.splice(0)) write.reject(sink.error);
  const { abort } = sink;
  sink.abort = undefined;
  if (!abort) return rejectClosed(sink);
  if (abort.wasErroring) {
    abort.result.reject(sink.error);
    return rejectClosed(sink);
  }
  const result = sink.cancel(abort.reason);
  forgetSink(sink);
  settle(
    result,
    () => {
      abort.result.resolve();
      rejectClosed(sink);
    },
    (reason) => {
      abort.result.reject(reason);
      rejectClosed(sink);
    },
  );
}
function rejectClosed(sink: Sink): void {
  sink.toClose?.reject(sink.error);
  sink.toClose = undefined;
  if (sink.writer) sink.writer.closed = rejectOrReplace(sink.writer.closed, sink.error);
}
/** An error from the sink's own side: its controller, a size function, or a transform. */
function failSink(sink: Sink, reason: unknown): void {
  if (sink.state !== "writable") return;
  forgetSink(sink);
  startErroring(sink, reason);
}
function setFull(sink: Sink): void {
  const full = sink.queue.high - sink.queue.total <= 0;
  if (sink.writer && full !== sink.full) {
    if (full) sink.writer.ready = defer();
    else sink.writer.ready.resolve();
  }
  sink.full = full;
}
function advance(sink: Sink): void {
  if (!sink.started || sink.writing) return;
  if (sink.state === "erroring") return finishErroring(sink);
  if (sink.state !== "writable" || !sink.queue.items.length) return;
  const { value } = sink.queue.items[0]!;
  if (value === closeMark) return finish(sink);
  sink.writing = sink.writes.shift()!;
  settle(
    sink.write(value),
    () => {
      sink.writing!.resolve();
      sink.writing = undefined;
      take(sink.queue);
      if (!willClose(sink) && sink.state === "writable") setFull(sink);
      advance(sink);
    },
    (reason) => {
      if (sink.state === "writable") forgetSink(sink);
      sink.writing!.reject(reason);
      sink.writing = undefined;
      stop(sink, reason);
    },
  );
}
function finish(sink: Sink): void {
  sink.closing = sink.toClose!;
  sink.toClose = undefined;
  take(sink.queue);
  const result = sink.close();
  forgetSink(sink);
  settle(
    result,
    () => {
      sink.closing!.resolve();
      sink.closing = undefined;
      if (sink.state === "erroring") {
        sink.error = undefined;
        sink.abort?.result.resolve();
        sink.abort = undefined;
      }
      sink.state = "closed";
      sink.writer?.closed.resolve();
    },
    (reason) => {
      sink.closing!.reject(reason);
      sink.closing = undefined;
      sink.abort?.result.reject(reason);
      sink.abort = undefined;
      stop(sink, reason);
    },
  );
}
function abortSink(sink: Sink, reason?: unknown): Promise<undefined> {
  const ended = () => sink.state === "closed" || sink.state === "errored";
  if (ended()) return Promise.resolve(undefined);
  sink.aborter.abort(reason);
  // A listener of the signal can end the stream.
  if (ended()) return Promise.resolve(undefined);
  if (sink.abort) return sink.abort.result.promise;
  const wasErroring = sink.state === "erroring";
  const result = defer();
  sink.abort = { result, reason: wasErroring ? undefined : reason, wasErroring };
  if (!wasErroring) startErroring(sink, reason);
  return result.promise;
}
function closeSink(sink: Sink): Promise<undefined> {
  if (sink.state === "closed" || sink.state === "errored")
    return Promise.reject(new TypeError(`The stream is ${sink.state} and cannot be closed`));
  if (willClose(sink)) return Promise.reject(new TypeError("The stream is closing already"));
  const result = (sink.toClose = defer());
  if (sink.writer && sink.full && sink.state === "writable") sink.writer.ready.resolve();
  put(sink.queue, closeMark, 0);
  advance(sink);
  return result.promise;
}
function lockSink(sink: Sink): WriterState {
  if (sink.writer) throw new TypeError("The stream already has a writer");
  const { state } = sink;
  const isBad = state === "erroring" || state === "errored";
  return (sink.writer = {
    sink,
    ready: isBad
      ? rejected(sink.error)
      : state === "writable" && !willClose(sink) && sink.full
        ? defer()
        : resolved(),
    closed: state === "errored" ? rejected(sink.error) : state === "closed" ? resolved() : defer(),
  });
}
function releaseWriter(writer: WriterState): void {
  const { sink } = writer;
  if (!sink) return;
  const reason = new TypeError("The writer was released");
  writer.ready = rejectOrReplace(writer.ready, reason);
  writer.closed = rejectOrReplace(writer.closed, reason);
  sink.writer = writer.sink = undefined;
}
function writeTo(writer: WriterState, chunk: unknown): Promise<undefined> {
  const sink = writer.sink!;
  let size: unknown = 1;
  try {
    if (sink.queue.sizeOf) size = sink.queue.sizeOf(chunk);
  } catch (error) {
    failSink(sink, error);
  }
  // The size function can release the writer or end the stream.
  if (writer.sink !== sink) return Promise.reject(new TypeError("The writer was released"));
  if (sink.state === "errored") return Promise.reject(sink.error);
  if (willClose(sink) || sink.state === "closed")
    return Promise.reject(new TypeError("The stream is closing and takes no chunk"));
  if (sink.state === "erroring") return Promise.reject(sink.error);
  const result = defer();
  sink.writes.push(result);
  try {
    put(sink.queue, chunk, size);
    if (sink.state === "writable") setFull(sink);
    advance(sink);
  } catch (error) {
    failSink(sink, error);
  }
  return result.promise;
}

let sinkOf: (stream: WritableStream) => Sink;
let writableOf: (sink: Sink) => WritableStream;
export class WritableStreamDefaultController {
  readonly #sink: Sink;
  constructor(given: unknown, sink: Sink) {
    illegal(given);
    this.#sink = sink;
  }
  get signal(): AbortSignal {
    return this.#sink.aborter.signal;
  }
  error(reason?: unknown): void {
    failSink(this.#sink, reason);
  }
  get [Symbol.toStringTag]() {
    return "WritableStreamDefaultController";
  }
}
show(WritableStreamDefaultController, "signal", "error");
export class WritableStreamDefaultWriter {
  readonly #writer: WriterState;
  constructor(stream: WritableStream) {
    this.#writer = lockSink(sinkOf(stream));
  }
  get closed(): Promise<undefined> {
    return this.#writer.closed.promise;
  }
  get ready(): Promise<undefined> {
    return this.#writer.ready.promise;
  }
  get desiredSize(): number | null {
    const { sink } = this.#writer;
    if (!sink) throw new TypeError("The writer was released");
    if (sink.state === "closed") return 0;
    return sink.state === "writable" ? sink.queue.high - sink.queue.total : null;
  }
  #held(): Sink {
    const { sink } = this.#writer;
    if (!sink) throw new TypeError("The writer was released");
    return sink;
  }
  abort(reason?: unknown): Promise<undefined> {
    // Two calls give the same promise, which an async method would not.
    return attempt(() => abortSink(this.#held(), reason));
  }
  async close(): Promise<undefined> {
    return closeSink(this.#held());
  }
  async write(chunk?: unknown): Promise<undefined> {
    this.#held();
    return writeTo(this.#writer, chunk);
  }
  releaseLock(): void {
    releaseWriter(this.#writer);
  }
  get [Symbol.toStringTag]() {
    return "WritableStreamDefaultWriter";
  }
}
show(
  WritableStreamDefaultWriter,
  ...["closed", "desiredSize", "ready", "abort", "close", "releaseLock", "write"],
);
export class WritableStream {
  #sink: Sink;
  static {
    sinkOf = (stream) => {
      if (!(stream instanceof WritableStream)) throw new TypeError("This is not a WritableStream");
      return stream.#sink;
    };
    writableOf = (sink) => {
      const stream = new WritableStream();
      stream.#sink = sink;
      return stream;
    };
  }
  constructor(to: unknown = Object.create(null), queue?: unknown) {
    if (to === null) throw new TypeError("The sink must be an object");
    const byStrategy = strategy(queue);
    const given = dictionary(to, "The sink");
    const cancel = method(given, "abort");
    const close = method(given, "close");
    const begin = given.start;
    if (begin !== undefined && typeof begin !== "function")
      throw new TypeError("start must be a function");
    if (given.type !== undefined) throw new RangeError("A sink has no type");
    const write = method(given, "write");
    const sink = newSink(checked(byStrategy, 1), done, close ?? done, cancel ?? done);
    this.#sink = sink;
    const controller = new WritableStreamDefaultController(key, sink);
    if (write) sink.write = (chunk) => write(chunk, controller);
    const result = begin && Reflect.apply(begin, given, [controller]);
    startSink(sink, promised(result));
  }
  get locked(): boolean {
    return !!this.#sink.writer;
  }
  abort(reason?: unknown): Promise<undefined> {
    return attempt(() => {
      if (this.#sink.writer) throw new TypeError("The stream has a writer");
      return abortSink(this.#sink, reason);
    });
  }
  async close(): Promise<undefined> {
    if (this.#sink.writer) throw new TypeError("The stream has a writer");
    return closeSink(this.#sink);
  }
  getWriter(): WritableStreamDefaultWriter {
    return new WritableStreamDefaultWriter(this);
  }
  get [Symbol.toStringTag]() {
    return "WritableStream";
  }
}
show(WritableStream, "abort", "close", "getWriter", "locked");

function pipe(
  source: Source,
  sink: Sink,
  options: ReturnType<typeof pipeOptions>,
): Promise<undefined> {
  const { preventAbort, preventCancel, preventClose, signal } = options;
  const reader = lockSource(source);
  const writer = lockSink(sink);
  source.disturbed = true;
  let stopping = false;
  let lastWrite: Promise<unknown> = done();
  let unlisten = nothing;
  const result = defer();
  const written = async (): Promise<void> => {
    for (let write; write !== lastWrite; ) await (write = lastWrite);
  };
  /** Ends the pipe after the writes that began, and after a last action. */
  const end = async (action?: () => Promise<unknown>, reason?: { of: unknown }) => {
    if (stopping) return;
    stopping = true;
    if (sink.state === "writable" && !willClose(sink)) await written();
    try {
      await action?.();
    } catch (error) {
      reason = { of: error };
    }
    releaseWriter(writer);
    releaseReader(reader);
    unlisten();
    if (reason) result.reject(reason.of);
    else result.resolve();
  };
  if (signal) {
    const abort = () => {
      const { reason } = signal;
      void end(
        () =>
          Promise.all([
            !preventAbort && sink.state === "writable" ? abortSink(sink, reason) : undefined,
            !preventCancel && source.state === "readable"
              ? cancelSource(source, reason)
              : undefined,
          ]),
        { of: reason },
      );
    };
    if (signal.aborted) {
      abort();
      return result.promise;
    }
    unlisten = onAbort(signal, abort);
  }
  const sourceFailed = (reason: unknown) =>
    void end(preventAbort ? undefined : () => abortSink(sink, reason), { of: reason });
  const sinkFailed = (reason: unknown) =>
    void end(preventCancel ? undefined : () => cancelSource(source, reason), { of: reason });
  const sourceClosed = () =>
    void end(
      preventClose
        ? undefined
        : async () => {
            if (willClose(sink) || sink.state === "closed") return;
            if (sink.state === "errored") throw sink.error;
            await closeSink(sink);
          },
    );
  // The standard's order: errors forward, errors back, the end forward, the end back.
  if (source.state === "errored") sourceFailed(source.error);
  if (sink.state === "errored") sinkFailed(sink.error);
  if (source.state === "closed") sourceClosed();
  if (willClose(sink) || sink.state === "closed")
    sinkFailed(new TypeError("The target is closed already"));
  settle(reader.closed.promise, sourceClosed, sourceFailed);
  settle(writer.closed.promise, undefined, sinkFailed);
  const step = (): void => {
    if (stopping) return;
    settle(
      writer.ready.promise,
      () => {
        if (stopping) return;
        readFrom(reader, {
          chunk(value) {
            // The chunk's own call must end before the sink's write begins.
            lastWrite = settle(done(), () => writer.sink && writeTo(writer, value));
            lastWrite = settle(lastWrite, undefined, nothing);
            void settle(done(), step);
          },
          close: nothing,
          error: nothing,
        });
      },
      nothing,
    );
  };
  step();
  return result.promise;
}

// Transforming

interface Transform {
  readable: Source;
  writable: Sink;
  full: boolean;
  change: Deferred;
  transform: Step;
  flush: Step;
  cancel: Step;
  finish: Deferred | undefined;
}
function setTransformFull(own: Transform, full: boolean): void {
  own.change?.resolve();
  own.change = defer();
  own.full = full;
}
const forgetTransform = (own: Transform) => {
  own.transform = own.flush = own.cancel = done;
};
function failWritable(own: Transform, reason: unknown): void {
  forgetTransform(own);
  failSink(own.writable, reason);
  if (own.full) setTransformFull(own, false);
}
function failTransform(own: Transform, reason: unknown): void {
  failSource(own.readable, reason);
  failWritable(own, reason);
}
function transformOne(own: Transform, chunk: unknown): Promise<unknown> {
  return settle(own.transform(chunk), undefined, (reason) => {
    failTransform(own, reason);
    throw reason;
  });
}
export class TransformStreamDefaultController {
  readonly #own: Transform;
  constructor(given: unknown, own: Transform) {
    illegal(given);
    this.#own = own;
  }
  get desiredSize(): number | null {
    return room(this.#own.readable);
  }
  enqueue(chunk?: unknown): void {
    const own = this.#own;
    if (!isOpen(own.readable)) throw new TypeError("The stream is closed and takes no chunk");
    try {
      enqueue(own.readable, chunk);
    } catch (error) {
      failWritable(own, error);
      throw own.readable.error;
    }
    const full = !wants(own.readable);
    if (full !== own.full) setTransformFull(own, true);
  }
  error(reason?: unknown): void {
    failTransform(this.#own, reason);
  }
  terminate(): void {
    closeSource(this.#own.readable);
    failWritable(this.#own, new TypeError("The transform ended"));
  }
  get [Symbol.toStringTag]() {
    return "TransformStreamDefaultController";
  }
}
show(TransformStreamDefaultController, "desiredSize", "enqueue", "error", "terminate");
export class TransformStream {
  readonly #readable: ReadableStream;
  readonly #writable: WritableStream;
  constructor(by: unknown = {}, writeQueue?: unknown, readQueue?: unknown) {
    if (by === null) throw new TypeError("The transformer must be an object");
    const [byWrite, byRead] = [strategy(writeQueue), strategy(readQueue)];
    const given = dictionary(by, "The transformer");
    const cancel = method(given, "cancel");
    const flush = method(given, "flush");
    if (given.readableType !== undefined) throw new RangeError("A transformer has no readableType");
    const begin = given.start;
    if (begin !== undefined && typeof begin !== "function")
      throw new TypeError("start must be a function");
    const transform = method(given, "transform");
    if (given.writableType !== undefined) throw new RangeError("A transformer has no writableType");
    const toRead = checked(byRead, 0);
    const toWrite = checked(byWrite, 1);
    const own = { finish: undefined } as Transform;
    const controller = new TransformStreamDefaultController(key, own);
    own.transform = transform
      ? (chunk) => transform(chunk, controller)
      : (chunk) => attempt(() => controller.enqueue(chunk));
    own.flush = flush ? () => flush(controller) : done;
    own.cancel = cancel ?? done;
    /** One end of the stream ends the other, and only once. */
    const once = (action: Step, good: () => void, bad: (reason: unknown) => void) => {
      if (own.finish) return own.finish.promise;
      const finish = (own.finish = defer());
      const result = action();
      forgetTransform(own);
      settle(
        result,
        () => {
          try {
            good();
            finish.resolve();
          } catch (error) {
            finish.reject(error);
          }
        },
        (reason) => {
          bad(reason);
          finish.reject(reason);
        },
      );
      return finish.promise;
    };
    const failRead = (reason: unknown) => failSource(own.readable, reason);
    own.writable = newSink(
      toWrite,
      (chunk) =>
        own.full
          ? settle(own.change.promise, () => {
              if (own.writable.state === "erroring") throw own.writable.error;
              return transformOne(own, chunk);
            })
          : transformOne(own, chunk),
      () =>
        once(
          own.flush,
          () => {
            if (own.readable.state === "errored") throw own.readable.error;
            closeSource(own.readable);
          },
          failRead,
        ),
      (reason) =>
        once(
          () => own.cancel(reason),
          () => {
            if (own.readable.state === "errored") throw own.readable.error;
            failRead(reason);
          },
          failRead,
        ),
    );
    const failWrite = (reason: unknown) => {
      failSink(own.writable, reason);
      if (own.full) setTransformFull(own, false);
    };
    own.readable = newSource(
      toRead,
      () => {
        setTransformFull(own, false);
        return own.change.promise;
      },
      (reason) =>
        once(
          () => own.cancel(reason),
          () => {
            if (own.writable.state === "errored") throw own.writable.error;
            failWrite(reason);
          },
          failWrite,
        ),
    );
    setTransformFull(own, true);
    const started = defer();
    // The standard waits two steps longer for a promise. Hermes' promises do not.
    const same = (value: unknown) => value;
    const later = settle(settle(started.promise, same), same);
    start(own.readable, later);
    startSink(own.writable, later);
    this.#readable = streamOf(own.readable);
    this.#writable = writableOf(own.writable);
    started.resolve(begin && Reflect.apply(begin, given, [controller]));
  }
  get readable(): ReadableStream {
    return this.#readable;
  }
  get writable(): WritableStream {
    return this.#writable;
  }
  get [Symbol.toStringTag]() {
    return "TransformStream";
  }
}
show(TransformStream, "readable", "writable");

const countOne = { size: () => 1 }.size;
const countBytes = { size: (chunk: Dictionary) => chunk.byteLength }.size;
class QueuingStrategy {
  readonly #high: number;
  constructor(options: { highWaterMark: number }) {
    const { highWaterMark } = dictionary(options, "The strategy");
    if (highWaterMark === undefined) throw new TypeError("The strategy needs highWaterMark");
    this.#high = Number(highWaterMark);
  }
  get highWaterMark(): number {
    return this.#high;
  }
}
export class CountQueuingStrategy extends QueuingStrategy {
  get size() {
    return countOne;
  }
  get [Symbol.toStringTag]() {
    return "CountQueuingStrategy";
  }
}
export class ByteLengthQueuingStrategy extends QueuingStrategy {
  get size() {
    return countBytes;
  }
  get [Symbol.toStringTag]() {
    return "ByteLengthQueuingStrategy";
  }
}

/** Text to UTF-8. Half of a surrogate pair waits for the next chunk. */
export class TextEncoderStream {
  readonly #pair: TransformStream;
  constructor() {
    const encoder = new TextEncoder();
    let half = "";
    this.#pair = new TransformStream({
      transform(chunk: unknown, to: TransformStreamDefaultController) {
        let text = half + String(chunk);
        half = "";
        if (/[\ud800-\udbff]$/.test(text)) {
          half = text.at(-1)!;
          text = text.slice(0, -1);
        }
        if (text) to.enqueue(encoder.encode(text));
      },
      flush(to: TransformStreamDefaultController) {
        if (half) to.enqueue(new Uint8Array([0xef, 0xbf, 0xbd]));
      },
    });
  }
  get encoding(): string {
    return "utf-8";
  }
  get readable(): ReadableStream {
    return this.#pair.readable;
  }
  get writable(): WritableStream {
    return this.#pair.writable;
  }
  get [Symbol.toStringTag]() {
    return "TextEncoderStream";
  }
}
export class TextDecoderStream {
  readonly #pair: TransformStream;
  readonly #decoder: TextDecoder;
  constructor(label = "utf-8", options?: TextDecoderOptions) {
    const { fatal, ignoreBOM } = dictionary(options, "The options");
    // Hermes takes booleans only.
    const decoder = new TextDecoder(String(label), { fatal: !!fatal, ignoreBOM: !!ignoreBOM });
    this.#decoder = decoder;
    this.#pair = new TransformStream({
      transform(chunk: unknown, to: TransformStreamDefaultController) {
        if (!(chunk instanceof ArrayBuffer) && !ArrayBuffer.isView(chunk))
          throw new TypeError("TextDecoderStream takes buffers and views of them");
        const text = decoder.decode(chunk as ArrayBuffer, { stream: true });
        if (text) to.enqueue(text);
      },
      flush(to: TransformStreamDefaultController) {
        const text = decoder.decode();
        if (text) to.enqueue(text);
      },
    });
  }
  get encoding(): string {
    return this.#decoder.encoding;
  }
  get fatal(): boolean {
    return this.#decoder.fatal;
  }
  get ignoreBOM(): boolean {
    return this.#decoder.ignoreBOM;
  }
  get readable(): ReadableStream {
    return this.#pair.readable;
  }
  get writable(): WritableStream {
    return this.#pair.writable;
  }
  get [Symbol.toStringTag]() {
    return "TextDecoderStream";
  }
}

// For Body and Blob

/** Whether someone read from the stream or canceled it. */
export const isDisturbed = (stream: ReadableStream): boolean => sourceOf(stream).disturbed;
/** A byte stream that asks for its next chunk; null is its end. */
export function streamFrom(
  next: () => Promise<Uint8Array | null> | Uint8Array | null,
  cancel: (reason: unknown) => void = nothing,
): ReadableStream {
  const source = newSource(
    plain(0),
    async () => {
      const given = next();
      // Bytes that are there go past the promises, as in readAll.
      const chunk = given instanceof Promise ? await given : given;
      if (chunk) enqueue(source, chunk);
      else closeSource(source);
    },
    async (reason) => cancel(reason),
    true,
  );
  start(source, done());
  return streamOf(source);
}
/**
 * All bytes of a stream, at most `limit` of them. They are in an object without a prototype:
 * a promise looks for `then` in what it is resolved with, and a page can add one to
 * Object.prototype.
 */
export function readAll(
  stream: ReadableStream,
  limit: number,
): Promise<{ bytes: Uint8Array<ArrayBuffer> }> {
  const reader = lockSource(sourceOf(stream));
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    let more = false;
    let reading = false;
    // A loop, because a stream with a full queue answers at once.
    const next = () => {
      more = true;
      if (reading) return;
      reading = true;
      while (more) {
        more = false;
        readFrom(reader, { chunk, close, error: reject });
      }
      reading = false;
    };
    const chunk = (chunk: unknown) => {
      let problem: Error | undefined;
      if (!(chunk instanceof Uint8Array))
        problem = new TypeError("A body's stream must give Uint8Arrays");
      else if ((size += chunk.length) > limit)
        problem = new RangeError(
          `The body is larger than ${limit / 2 ** 20} MB, which is the most that Hylo holds in memory. Read it in parts from response.body.`,
        );
      if (problem) {
        void quiet(cancelSource(reader.source!, problem));
        return reject(problem);
      }
      chunks.push(chunk as Uint8Array<ArrayBuffer>);
      next();
    };
    const close = () => {
      let bytes = chunks[0]!;
      if (chunks.length !== 1) {
        bytes = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, at);
          at += chunk.length;
        }
      }
      resolve(boxed(bytes));
    };
    next();
  });
}
export const boxed = (bytes: Uint8Array<ArrayBuffer>): { bytes: Uint8Array<ArrayBuffer> } =>
  Object.assign(Object.create(null), { bytes });
