// FormData, and the two formats that a body can have it in.
import { Blob, bytesOf, File } from "./blob.ts";
import { URLSearchParams } from "./url.ts";

type Value = string | File;
function entry(name: unknown, value: unknown, fileName: unknown, count: number): [string, Value] {
  const key = String(name).toWellFormed();
  if (!(value instanceof Blob)) {
    if (count > 2) throw new TypeError("Only a Blob has a file name");
    return [key, String(value).toWellFormed()];
  }
  if (value instanceof File && count < 3) return [key, value];
  const { type } = value;
  const options = value instanceof File ? { type, lastModified: value.lastModified } : { type };
  return [key, new File([value], count < 3 ? "blob" : String(fileName), options)];
}
export class FormData {
  #list: [string, Value][] = [];
  constructor(form?: unknown) {
    if (form !== undefined) throw new TypeError("Hylo on Hermes has no FormData of a form element");
  }
  append(name: string, value: unknown, fileName?: string): void {
    if (arguments.length < 2) throw new TypeError("append needs a name and a value");
    this.#list.push(entry(name, value, fileName, arguments.length));
  }
  set(name: string, value: unknown, fileName?: string): void {
    if (arguments.length < 2) throw new TypeError("set needs a name and a value");
    const item = entry(name, value, fileName, arguments.length);
    const at = this.#list.findIndex(([key]) => key === item[0]);
    if (at < 0) this.#list.push(item);
    else this.#list = this.#list.filter(([key], index) => index <= at || key !== item[0]);
    if (at >= 0) this.#list[at] = item;
  }
  delete(name: string): void {
    this.#list = this.#list.filter(([key]) => key !== String(name));
  }
  get(name: string): Value | null {
    return this.#list.find(([key]) => key === String(name))?.[1] ?? null;
  }
  getAll(name: string): Value[] {
    return this.#list.filter(([key]) => key === String(name)).map(([, value]) => value);
  }
  has(name: string): boolean {
    return this.#list.some(([key]) => key === String(name));
  }
  *entries(): IterableIterator<[string, Value]> {
    for (let index = 0; index < this.#list.length; index++) {
      const [name, value] = this.#list[index]!;
      yield [name, value];
    }
  }
  *keys(): IterableIterator<string> {
    for (const [name] of this) yield name;
  }
  *values(): IterableIterator<Value> {
    for (const [, value] of this) yield value;
  }
  [Symbol.iterator](): IterableIterator<[string, Value]> {
    return this.entries();
  }
  forEach(call: (value: Value, name: string, form: FormData) => void, self?: unknown): void {
    for (const [name, value] of this) call.call(self, value, name, this);
  }
  get [Symbol.toStringTag]() {
    return "FormData";
  }
}

const lines = (text: string) => text.replace(/\r\n?|\n/g, "\r\n");
const quote = (text: string) =>
  `"${text.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22")}"`;
/** The multipart format, as bytes and its content type. */
export function packForm(form: FormData): [bytes: Uint8Array<ArrayBuffer>, type: string] {
  const boundary = `----HyloFormBoundary${Math.random().toString(36).slice(2).padEnd(12, "0")}`;
  const parts: unknown[] = [];
  for (const [name, value] of form) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name=${quote(lines(name))}`);
    if (typeof value === "string") parts.push(`\r\n\r\n${lines(value)}\r\n`);
    else {
      const type = value.type || "application/octet-stream";
      parts.push(`; filename=${quote(value.name)}\r\nContent-Type: ${type}\r\n\r\n`, value, "\r\n");
    }
  }
  parts.push(`--${boundary}--\r\n`);
  return [bytesOf(new Blob(parts)), `multipart/form-data; boundary=${boundary}`];
}

/** Where `part` starts in `bytes`, or -1. */
function find(bytes: Uint8Array, part: Uint8Array, from: number): number {
  for (let at = from; (at = bytes.indexOf(part[0]!, at)) >= 0; at++) {
    let same = 1;
    while (same < part.length && bytes[at + same] === part[same]) same++;
    if (same === part.length) return at;
  }
  return -1;
}
export function readForm(bytes: Uint8Array<ArrayBuffer>, type: string | null): FormData {
  const form = new FormData();
  const kind = type?.split(";")[0]!.trim().toLowerCase();
  if (kind === "application/x-www-form-urlencoded") {
    for (const [name, value] of new URLSearchParams(new TextDecoder().decode(bytes)))
      form.append(name, value);
    return form;
  }
  const boundary = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(type ?? "");
  if (kind !== "multipart/form-data" || !boundary)
    throw new TypeError(`A body of the type "${type ?? ""}" is not a form`);
  const mark = bytesOf(`--${boundary[1] ?? boundary[2]}`);
  const broken = () => new TypeError("The form in the body is broken");
  const [blank, line] = [bytesOf("\r\n\r\n"), bytesOf("\r\n")];
  let at = find(bytes, mark, 0);
  if (at !== 0 && !(at === 2 && bytes[0] === 13)) throw broken();
  for (;;) {
    at += mark.length;
    if (bytes[at] === 45 && bytes[at + 1] === 45) return form;
    const start = find(bytes, blank, at);
    if (find(bytes, line, at) !== at || start < 0) throw broken();
    const end = find(bytes, bytesOf(`\r\n--${boundary[1] ?? boundary[2]}`), start + 4 - 2);
    if (end < 0) throw broken();
    const head = new TextDecoder().decode(bytes.subarray(at + 2, start));
    const field = (name: string) =>
      new RegExp(`^content-disposition:.*[;\\s]${name}="([^"]*)"`, "im")
        .exec(head)?.[1]!
        .replace(/%0A/gi, "\n")
        .replace(/%0D/gi, "\r")
        .replace(/%22/g, '"');
    const [name, fileName] = [field("name"), field("filename")];
    if (name === undefined) throw broken();
    const content = bytes.subarray(Math.min(start + 4, end), end);
    if (fileName === undefined) form.append(name, new TextDecoder().decode(content));
    else {
      const fileType = /^content-type:\s*(.*?)\s*$/im.exec(head)?.[1] ?? "text/plain";
      form.append(name, new File([content], fileName, { type: fileType }));
    }
    at = end + 2;
  }
}
