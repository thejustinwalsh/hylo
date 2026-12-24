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
  address(bytes: ArrayBufferView | ArrayBuffer, offset?: number): number;
  detach(buffer: ArrayBuffer): void;
  read(kind: number, address: number): number | bigint;
  memory(address: number, length: number): ArrayBuffer;
  cstring(address: number): string;
  callback(signature: string, call: (...args: never[]) => void): number;
  closeCallback(signature: string, address: number): void;
  urlParse(url: string, base: string | undefined): UrlParts | null;
  urlSet(href: string, part: string, value: string): UrlParts | null;
  decodeImage(file: ArrayBuffer): [width: number, height: number, rgba: ArrayBuffer];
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
