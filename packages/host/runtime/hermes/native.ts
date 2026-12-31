// What native.cpp, vm.cpp and the unit of externs.ts give to JavaScript.
export interface Native {
  readonly system: "ios" | "macos" | "android";
  /** Milliseconds since the page started. */
  now(): number;
  /** How many pages this program had before, as after `location.reload()`. */
  readonly page: number;
  /** What the last page gave to `restart`. */
  readonly resume?: string;
  /** End this page after the present task, and start again. */
  restart(resume: string): void;
  /** Whether the page is about to end. */
  restarts(): boolean;
  /** Ends the process now. An older kit does not have it. */
  exit?(): never;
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
  /** The same for files that Android may delete. An older kit does not have it. */
  cacheFolder?(): string;
  /** Absent in older kits and Android tools without a Java VM. */
  sha256?(bytes: ArrayBuffer): ArrayBuffer;
  random(bytes: ArrayBuffer): void;
  locale(): string;
  /** A short form such as 1.2M, on Apple's systems. Elsewhere it is "", and Hermes has it. */
  compactNumber(value: number, locale: string, least: number, most: number, digits: number): string;
  /** The plural category of a number, or "" without a rule. An older kit does not have it. */
  plural?(value: number, locale: string): string;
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
    /** A WebSocket (stream-js.h), which sends this request when it is connected. */
    connect(
      host: string,
      port: number,
      encrypted: boolean,
      request: string,
    ): [id: number, keeper: object];
    /** 1 is a text, 2 is binary, and 8 closes. */
    say(id: number, kind: 1 | 2 | 8, data: string | ArrayBuffer): void;
    /** `now`: without a close for the server, which is no WebSocket. */
    leave(id: number, now: boolean): void;
    /** The next event of a WebSocket: see `Heard` there. */
    hear(id: number): [kind: number, value: string | ArrayBuffer | number, text: string] | undefined;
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
  hyloEnd?: () => void;
  hyloTurn?: () => number;
  hyloExitCode?: number;
};
export const native = globalThis.hyloHermes;

/** native.cpp calls this until it returns a negative number. */
export function setTurn(turn: () => number): void {
  globalThis.hyloTurn = turn;
}
const ends: (() => void)[] = [];
/**
 * Runs when the page ends and the program goes on, for what the system holds. No script runs after
 * it. The last one that was added runs first, because it can still need the ones before.
 */
export function onEnd(step: () => void): void {
  ends.push(step);
  globalThis.hyloEnd ??= () => {
    for (const each of ends.reverse())
      try {
        each();
      } catch (error) {
        native.print(true, "The page did not end well: " + (error as Error).stack);
      }
  };
}
/**
 * For the end of a page that no other one follows, as when Android ends the activity. The page's
 * timers would run on, and its document is gone.
 */
export function endApp(): void {
  if (!native.restarts()) native.exit?.();
}
export function setExitCode(code: number): void {
  globalThis.hyloExitCode = code;
}
