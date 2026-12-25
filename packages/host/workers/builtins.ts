/**
 * The language's own classes, by name. The window of a page and `self` in a worker
 * are objects of the host's, and code asks them for a class, as in
 * `new self[name](buffer)`. The real global object would keep all of the runtime.
 */
export const builtins = {
  Array,
  ArrayBuffer,
  BigInt,
  BigInt64Array,
  BigUint64Array,
  Boolean,
  DataView,
  Date,
  Error,
  Float32Array,
  Float64Array,
  Int8Array,
  Int16Array,
  Int32Array,
  JSON,
  Map,
  Math,
  Number,
  Object,
  Promise,
  Set,
  String,
  Symbol,
  Uint8Array,
  Uint8ClampedArray,
  Uint16Array,
  Uint32Array,
};
