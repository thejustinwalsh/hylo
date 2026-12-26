// `hylo dev --target ios|android`: starts the page of a Vite dev server as an app in the iOS
// Simulator, or on an Android emulator or phone. The app asks this process for everything over
// one connection, which only this computer can reach: host/runtime/hermes/phone/dev-channel.ts
// is its other end.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { readableTrace, takeMap } from "./dev-trace.ts";
import type { DevApp } from "./dev.ts";
import { networkOf } from "./hosts.ts";
import { servePage } from "./dev-page.ts";
import type { AppOptions } from "./mac-app.ts";
import { lowerForHermes } from "./hermes-syntax.ts";
import { openInspector } from "./dev-inspector.ts";
import { hostFolder } from "./native-app.ts";
import { buildDevApp } from "./phone-app.ts";
import { phoneTools, type AndroidTools, type PhoneTarget } from "./phone-tools.ts";

/** What the app says. See dev-channel.ts of the host. */
type FromApp = { type: string; id: number } & Record<string, unknown>;

/** Vite writes a module as a function for its module runners. */
export type Transform = (
  code: string,
  url: string,
  /** The map of the code that goes in. */
  map: object | null,
) => Promise<{ code: string; map: object | null; deps?: string[] } | null>;

export interface PhoneDevOptions {
  readonly target: PhoneTarget;
  readonly root: string;
  /** The page on the dev server. */
  readonly address: string;
  /** A folder of Vite's cache. */
  readonly cache: string;
  readonly transform: Transform;
  /** The name or id of a simulator, an emulator or a phone. */
  readonly device?: string;
  readonly name: string;
  readonly app: AppOptions;
  /** The build's option. */
  readonly network?: boolean | readonly string[];
}

/** Splits a stream into messages: two lengths, a JSON text and bytes. */
export function messages(take: (message: FromApp, body: Buffer) => void) {
  let rest: Buffer = Buffer.alloc(0);
  return (data: Buffer) => {
    rest = rest.length ? Buffer.concat([rest, data]) : data;
    while (rest.length >= 8) {
      const [head, body] = [rest.readUInt32LE(0), rest.readUInt32LE(4)];
      const end = 8 + head + body;
      if (rest.length < end) return;
      const message = JSON.parse(rest.toString("utf8", 8, 8 + head)) as FromApp;
      take(message, rest.subarray(8 + head, end));
      rest = rest.subarray(end);
    }
  };
}
export function encode(message: object, body: Uint8Array = Buffer.alloc(0)): Buffer {
  const head = Buffer.from(JSON.stringify(message));
  const sizes = Buffer.alloc(8);
  sizes.writeUInt32LE(head.length, 0);
  sizes.writeUInt32LE(body.length, 4);
  return Buffer.concat([sizes, head, body]);
}

/** How the app gets onto a device and starts there. */
interface Device {
  readonly name: string;
  install(app: string): void;
  start(id: string, port: number): void;
  stop(id: string): void;
  /** The port is not used any more. */
  release?(port: number): void;
  /** The command that shows what the app printed. */
  log(id: string): string;
}

export interface Simulator {
  readonly udid: string;
  readonly name: string;
  readonly state: string;
  readonly runtime: string;
}
/** The simulator to use: the named one, else one that runs, else an iPhone of the newest iOS. */
export function chooseSimulator(list: readonly Simulator[], wanted?: string): Simulator {
  const version = ({ runtime }: Simulator) => {
    const [, major, minor] = /iOS-(\d+)-(\d+)/.exec(runtime) ?? [];
    return Number(major ?? 0) * 1000 + Number(minor ?? 0);
  };
  const phones = list
    .filter((each) => version(each) >= 16_000)
    .sort((a, b) => version(b) - version(a));
  const running = phones.filter(({ state }) => state === "Booted");
  if (wanted !== undefined) {
    const found =
      phones.find(({ udid }) => udid === wanted) ??
      running.find(({ name }) => name === wanted) ??
      phones.find(({ name }) => name === wanted);
    if (found) return found;
    const names = phones.map(({ name, udid }) => `${name} (${udid})`).join(", ");
    throw new Error(
      `There is no simulator ${wanted} with iOS 16 or newer. There are: ${names || "none"}`,
    );
  }
  const found = running[0] ?? phones.find(({ name }) => name.startsWith("iPhone")) ?? phones[0];
  if (!found)
    throw new Error(
      "There is no simulator with iOS 16 or newer. Add one in Xcode: Window, Devices and Simulators.",
    );
  return found;
}

/** The serial of the device to use, from what `adb devices` prints. */
export function chooseAndroid(list: string, wanted?: string): string | undefined {
  const all = [...list.matchAll(/^(\S+)\t(\w+)/gm)].map(([, serial, state]) => ({
    serial: serial!,
    state: state!,
  }));
  const names = (some: typeof all) => some.map(({ serial }) => serial).join(", ") || "none";
  if (wanted !== undefined) {
    const found = all.find(({ serial }) => serial === wanted);
    if (!found) throw new Error(`adb sees no device ${wanted}. It sees: ${names(all)}`);
    if (found.state !== "device")
      throw new Error(`The device ${wanted} is ${found.state}. Allow USB debugging on it.`);
    return wanted;
  }
  const ready = all.filter(({ state }) => state === "device");
  if (ready.length > 1)
    throw new Error(
      `There is more than one Android device. Choose one with --device: ${names(ready)}`,
    );
  return ready[0]?.serial;
}

/** For tests: open no window. */
const hidden = () => !!process.env.HYLO_DEV_OFFSCREEN;

async function simulator(wanted?: string): Promise<Device> {
  const simctl = (...args: string[]) =>
    execFileSync("xcrun", ["simctl", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const { devices } = JSON.parse(simctl("list", "devices", "available", "--json")) as {
    devices: Record<string, Omit<Simulator, "runtime">[]>;
  };
  const list = Object.entries(devices).flatMap(([runtime, each]) =>
    each.map((device) => ({ ...device, runtime })),
  );
  const { udid, name, state } = chooseSimulator(list, wanted);
  if (state !== "Booted") {
    console.log(`hylo: starting the simulator ${name}`);
    await promisify(execFile)("xcrun", ["simctl", "bootstatus", udid, "-b"]);
  }
  if (!hidden())
    spawn("open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid], { stdio: "ignore" });
  return {
    name,
    install: (app) => void simctl("install", udid, app),
    start: (id, port) =>
      void execFileSync("xcrun", ["simctl", "launch", "--terminate-running-process", udid, id], {
        env: { ...process.env, SIMCTL_CHILD_HYLO_DEV: String(port) },
        stdio: ["ignore", "ignore", "pipe"],
      }),
    stop(id) {
      try {
        simctl("terminate", udid, id);
      } catch {
        // It does not run.
      }
    },
    log: (id) => `"xcrun simctl launch --console-pty ${udid} ${id}"`,
  };
}

async function androidDevice(tools: AndroidTools, wanted?: string): Promise<Device> {
  const adb = (...args: string[]) =>
    execFileSync(tools.adb, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const pause = () => new Promise((next) => setTimeout(next, 1000));
  let serial = chooseAndroid(adb("devices"), wanted);
  if (!serial) {
    const emulator = join(tools.adb, "../../emulator/emulator");
    const first = existsSync(emulator)
      ? execFileSync(emulator, ["-list-avds"], { encoding: "utf8" })
          .split("\n")
          .find((line) => /^[\w.-]+$/.test(line))
      : undefined;
    if (!first)
      throw new Error(
        "There is no Android device. Connect a phone with USB debugging, or make an emulator with " +
          "Android Studio's Device Manager.",
      );
    console.log(`hylo: starting the emulator ${first}`);
    spawn(emulator, ["-avd", first, ...(hidden() ? ["-no-window", "-no-audio"] : [])], {
      detached: true,
      stdio: "ignore",
    }).unref();
    for (let tries = 0; !(serial = chooseAndroid(adb("devices"))); tries++) {
      if (tries === 120) throw new Error(`The emulator ${first} does not start`);
      await pause();
    }
  }
  const found = serial;
  const shell = (...args: string[]) => adb("-s", found, "shell", ...args);
  for (let tries = 0; shell("getprop", "sys.boot_completed").trim() !== "1"; tries++) {
    if (tries === 120) throw new Error(`The Android device ${found} does not finish its start`);
    await pause();
  }
  return {
    name: found,
    install: (app) => void adb("-s", found, "install", "-r", app),
    start(id, port) {
      adb("-s", found, "reverse", `tcp:${port}`, `tcp:${port}`);
      const activity = `${id}/dev.hylo.app.HyloActivity`;
      shell("am", "start", "-S", "-n", activity, "--es", "hylo_dev", String(port));
    },
    stop: (id) => void shell("am", "force-stop", id),
    release: (port) => void adb("-s", found, "reverse", "--remove", `tcp:${port}`),
    log: () => `"adb -s ${found} logcat -d -t 300"`,
  };
}

/** The files that the page reads by name: web fonts, and drawings that bake.mjs made. */
function cached(cache: string): { name: string; bytes: Buffer }[] {
  return ["hylo-fonts", "hylo-canvas"].flatMap((folder) =>
    existsSync(join(cache, folder))
      ? readdirSync(join(cache, folder)).map((file) => ({
          name: `${folder}/${file}`,
          bytes: readFileSync(join(cache, folder, file)),
        }))
      : [],
  );
}

/** Opens the page on a phone until `close`. */
export async function openPhoneApp(options: PhoneDevOptions): Promise<DevApp> {
  const { target, address, cache, transform } = options;
  const { hosts } = networkOf(options.network);
  const tools = phoneTools({ target, debug: true });
  mkdirSync(cache, { recursive: true });
  const device =
    target === "ios"
      ? await simulator(options.device)
      : await androidDevice(tools.android!, options.device);
  const app = buildDevApp({ ...options, tools, ...(hosts && { hosts }) });
  const base = new URL(address);
  const site = servePage(base, cache);
  const asked = new Set<string>();
  /** The source map of each module that the app has, by its path. */
  const maps = new Map<string, object>();
  const inspector = await openInspector(options.name, (path) => {
    const map = maps.get(path) as { sources?: string[] } | undefined;
    // The names of the source files, as addresses of the dev server.
    const sources = map?.sources?.map((name) => new URL(name, new URL(path, base)).href);
    return map && { ...map, sources };
  });
  const readable = (text: string) => readableTrace(text, base.origin, maps);
  let current: Socket | undefined;
  let failed = false;
  let closed = false;
  let waiting: NodeJS.Timeout | undefined;

  /** Answers one connection of the app: of its page, or of a worker. */
  function serve(socket: Socket) {
    let page = false;
    let inspected = false;
    const sockets = new Map<number, WebSocket>();
    const send = (message: object, body?: Uint8Array) => {
      if (socket.writable) socket.write(encode(message, body));
    };
    const answer = (id: number, make: () => Promise<[object, Uint8Array]>) =>
      void make().then(
        ([message, body]) => send({ type: "reply", id, ...message }, body),
        (error: unknown) =>
          send({
            type: "reply",
            id,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    const actions: Record<string, (message: FromApp, body: Buffer) => void> = {
      // Its own connection, which goes on while a breakpoint stops the page.
      inspector() {
        inspected = true;
        inspector.connect((type, text) => send({ type }, text ? Buffer.from(text) : undefined));
      },
      inspect: (_, body) => inspector.send(body.toString()),
      hello({ worker }) {
        if (worker) return;
        page = true;
        clearTimeout(waiting);
        current = socket;
        void (async () => {
          const served = await site.page();
          for (const { name, bytes } of cached(cache)) send({ type: "file", name }, bytes);
          send({ type: "page", base: base.href, ...served });
        })().catch((error: unknown) => {
          failed = true;
          console.error("hylo: the page did not load:", error);
        });
      },
      module({ id, path }) {
        answer(id, async () => {
          const { code, map } = takeMap(await site.load(path as string));
          const made = await transform(code, path as string, map);
          if (!made) throw new Error(`Vite has no module for ${path as string}`);
          const lowered = lowerForHermes(made.code, made.map);
          if (lowered) Object.assign(made, lowered);
          if (made.map) maps.set(path as string, made.map);
          // The app asks for these right away.
          const imports = (made.deps ?? []).map((name) => "\n//hylo-import " + name).join("");
          const debug = made.map ? "\n//# sourceMappingURL=" + inspector.map(path as string) : "";
          return [{}, Buffer.from(made.code + imports + debug)];
        });
      },
      fetch({ id, url, method, headers }, body) {
        answer(id, async () => {
          if (new URL(url as string).origin !== base.origin)
            throw new Error(`${url as string} is not on the dev server`);
          const response = await fetch(url as string, {
            method: method as string,
            headers: headers as [string, string][],
            ...(body.length && { body: new Uint8Array(body) }),
          });
          const bytes = new Uint8Array(await response.arrayBuffer());
          // fetch has unpacked the body.
          const kept = [...(response.headers as unknown as Iterable<[string, string]>)].filter(
            ([name]) => name !== "content-encoding" && name !== "content-length",
          );
          return [{ status: response.status, headers: kept }, bytes];
        });
      },
      socket({ id, url, protocols }) {
        if (new URL(url as string).host !== base.host) return send({ type: "socket-close", id });
        const web = new WebSocket(url as string, protocols as string[]);
        sockets.set(id, web);
        web.addEventListener("open", () => send({ type: "socket-open", id }));
        web.addEventListener("message", ({ data }) =>
          send({ type: "socket-message", id, text: String(data) }),
        );
        web.addEventListener("close", () => send({ type: "socket-close", id }));
      },
      "socket-send": ({ id, text }) => sockets.get(id)?.send(text as string),
      "socket-close": ({ id }) => sockets.get(id)?.close(),
      log: ({ error, text }) => (error ? console.error : console.log)(readable(text as string)),
      trace: ({ id, text }) => answer(id, async () => [{}, Buffer.from(readable(text as string))]),
      loaded: () => (failed = false),
      failed: () => (failed = true),
      reload: () => restart(),
      bake({ key }) {
        if (asked.has(key as string)) return;
        asked.add(key as string);
        // Its end is no news.
        current = undefined;
        device.stop(app.id);
        console.log("hylo: drawing the page's 2D canvases in Chrome. The app opens after that.");
        execFile(
          process.execPath,
          [join(hostFolder, "blitz-dom/bake.mjs"), address, "--out=" + cache],
          (error, _, stderr) => {
            if (error)
              console.error("hylo: the page's 2D canvases could not be drawn:", String(error));
            else if (stderr) console.error("hylo:", stderr.trim());
            restart();
          },
        );
      },
    };
    socket.setNoDelay(true);
    socket.on(
      "data",
      messages((message, body) => actions[message.type]?.(message, body)),
    );
    // "close" follows.
    socket.on("error", () => {});
    socket.on("close", () => {
      for (const web of sockets.values()) web.close();
      if (inspected) inspector.disconnect();
      if (!page || socket !== current) return;
      current = undefined;
      if (closed) return;
      failed = true;
      console.log("hylo: the app has stopped. Save a file to start it again.");
    });
  }

  const server = createServer(serve);
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  const { port } = server.address() as AddressInfo;
  function restart() {
    if (closed) return;
    failed = false;
    // Its end is no news.
    current = undefined;
    clearTimeout(waiting);
    waiting = setTimeout(() => {
      failed = true;
      console.error(`hylo: the app did not connect. ${device.log(app.id)} shows why it ended.`);
    }, 20_000);
    try {
      device.start(app.id, port);
    } catch (error) {
      failed = true;
      clearTimeout(waiting);
      console.error("hylo: the app did not start:", String(error));
    }
  }
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(waiting);
    for (const clean of [() => device.stop(app.id), () => device.release?.(port)])
      try {
        clean();
      } catch {
        // The device is gone.
      }
  };
  console.log(`hylo: opening ${options.name} on ${device.name}`);
  const where = inspector.port === 9229 ? "" : ` Add localhost:${inspector.port} under Configure.`;
  console.log(`hylo: for DevTools, open chrome://inspect in Chrome.${where}`);
  device.install(app.app);
  restart();
  process.once("exit", stop);
  return {
    changed() {
      if (failed) restart();
    },
    close() {
      process.off("exit", stop);
      stop();
      server.close();
      inspector.close();
      current?.destroy();
    },
  };
}
