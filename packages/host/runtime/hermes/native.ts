// What native.cpp, vm.cpp and the unit of externs.ts give to JavaScript.
export interface Native {
  readonly system: "ios" | "macos" | "android";
  /** Milliseconds since the program started. */
  now(): number;
  print(error: boolean, text: string): void;
  parallelism(): number;
  env(name: string): string | undefined;
  /** The folder of the app's own files, or "". */
  files(): string;
  readFile(path: string): ArrayBuffer | undefined;
  exists(path: string): boolean;
  /** These return the reason of a failure. */
  writeFile(path: string, bytes: ArrayBuffer): string | undefined;
  makeFolder(path: string): string | undefined;
  rename(from: string, to: string): string | undefined;
  /** Where Android lets the app write, or "" where HOME says it. */
  dataFolder(): string;
  random(bytes: ArrayBuffer): void;
  locale(): string;
  /** A short form such as 1.2M, on Apple's systems. Elsewhere it is "", and Hermes has it. */
  compactNumber(value: number, locale: string, least: number, most: number, digits: number): string;
  address(bytes: ArrayBufferView | ArrayBuffer, offset?: number): number;
  detach(buffer: ArrayBuffer): void;
  /** FNV-1a with 64 bits, as 16 digits. */
  hash(address: number, length: number): string;
  read(kind: number, address: number): number | bigint;
  memory(address: number, length: number): ArrayBuffer;
  cstring(address: number): string;
  callback(signature: string, call: (...args: never[]) => void): number;
  closeCallback(signature: string, address: number): void;
  urlParse(url: string, base: string | undefined): UrlParts | null;
  urlSet(href: string, part: string, value: string): UrlParts | null;
  decodeImage(file: ArrayBuffer): [width: number, height: number, rgba: ArrayBuffer];
  /** The network (net-js.h). A request has a number. */
  readonly net: {
    /** Only in the program for tests, where http: works. */
    readonly plain?: boolean;
    /** Why the app may not use the network, or "". */
    refusal(): string;
    open(
      url: string,
      method: string,
      headers: string[],
      body: ArrayBuffer | undefined,
    ): [id: number, keeper: object];
    abort(id: number): void;
    changed(): number | undefined;
    take(
      id: number,
    ): [status: number, text: string, headers: string[]] | ArrayBuffer | string | null | undefined;
  };
  /** Only in the dev variant (dev-channel.h). */
  readonly dev?: {
    connect(port: number): string | undefined;
    send(message: ArrayBuffer): boolean;
    receive(): ArrayBuffer | undefined | null;
    evaluate(code: string, name: string): unknown;
    share(address: string, text: string): void;
    shared(address: string): string | undefined;
  };
  /** One checked function for each C function that the app links. */
  readonly calls?: Readonly<Record<string, (...args: unknown[]) => unknown>>;
  readonly signatures?: Readonly<Record<string, string>>;
}
export type UrlParts = readonly [
  href: string,
  origin: string,
  protocol: string,
  username: string,
  password: string,
  host: string,
  hostname: string,
  port: string,
  pathname: string,
  search: string,
  hash: string,
];

declare global {
  var hyloTurn: (() => number) | undefined;
}
declare const globalThis: {
  hyloHermes: Native;
  hyloTurn?: () => number;
  hyloExitCode?: number;
};
export const native = globalThis.hyloHermes;

/** native.cpp calls this until it returns a negative number. */
export function setTurn(turn: () => number): void {
  globalThis.hyloTurn = turn;
}
export function setExitCode(code: number): void {
  globalThis.hyloExitCode = code;
}
