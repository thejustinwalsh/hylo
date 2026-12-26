// Runs the native app beside a Vite dev server.
import { createServer } from "node:net";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { loadVite } from "./build.ts";
import { networkOf } from "./hosts.ts";
import { hostCommand, hostFolder } from "./native-app.ts";

const host = join(hostFolder, "blitz-dom");

/** What the app tells the dev server's process. */
export type DevMessage =
  | { type: "loaded" }
  /** The page's code did not load. The next change of a file can fix it. */
  | { type: "failed" }
  | { type: "reload" }
  /** The page uploads a 2D canvas drawing that has no image yet. */
  | { type: "bake"; key: string };

export interface DevApp {
  /** A source file changed. */
  changed(): void;
  close(): void;
}

/** Open the page at `address` in the native window until `close`. `network` is the build's option. */
export function openDevApp(
  address: string,
  cache: string,
  network?: boolean | readonly string[],
): DevApp {
  const { hosts } = networkOf(network);
  // For tests: open no window and play no sound.
  const offscreen = !!process.env.HYLO_DEV_OFFSCREEN;
  mkdirSync(cache, { recursive: true });
  let child: ChildProcess | undefined;
  let closed = false;
  let failed = false;
  const asked = new Set<string>();

  /** Draw the page's 2D canvases in a browser and keep them as images. */
  async function bake() {
    console.log("hylo: drawing the page's 2D canvases in Chrome. The app opens after that.");
    try {
      const { stderr } = await promisify(execFile)(process.execPath, [
        join(host, "bake.mjs"),
        address,
        "--out=" + cache,
      ]);
      if (stderr) console.error("hylo:", stderr.trim());
    } catch (error) {
      console.error("hylo: the page's 2D canvases could not be drawn:", String(error));
    }
  }
  function start() {
    if (closed) return;
    failed = false;
    // The libraries go beside the cache, where each finds the others.
    const runner = hostCommand("blitz-dom/dev.ts", join(cache, "lib"));
    const app = spawn(
      runner.command,
      [...runner.arguments, runner.script, address, cache, ...(offscreen ? ["--offscreen"] : [])],
      {
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: {
          ...runner.env,
          // The page comes from the dev server.
          ...(hosts && { HYLO_DEV_HOSTS: JSON.stringify([...hosts, new URL(address).host]) }),
        },
      },
    );
    child = app;
    app.on("message", (message: DevMessage) => {
      if (app !== child) return;
      if (message.type === "failed") failed = true;
      if (message.type === "reload") restart();
      if (message.type === "bake") {
        if (asked.has(message.key)) return;
        asked.add(message.key);
        stop();
        void bake().then(start);
      }
    });
    app.on("error", (error) => console.error("hylo: the app did not start:", error.message));
    app.on("exit", (code) => {
      if (app !== child) return;
      child = undefined;
      if (closed) return;
      if (code) {
        failed = true;
        console.error(`hylo: the app stopped with code ${code}. Save a file to start it again.`);
      } else console.log("hylo: the window is closed. Restart the dev server to open it again.");
    });
  }
  function stop() {
    const app = child;
    child = undefined;
    app?.kill();
  }
  function restart() {
    stop();
    start();
  }
  process.once("exit", stop);
  start();
  return {
    changed() {
      if (failed) restart();
    },
    close() {
      closed = true;
      process.off("exit", stop);
      stop();
    },
  };
}

/** Run the game's own Vite dev server, with the app beside it. */
export async function serve(folder: string, target?: string, device?: string): Promise<void> {
  // The config can have the plugin already, with other options.
  if (target) process.env.HYLO_DEV_TARGET = target;
  if (device) process.env.HYLO_DEV_DEVICE = device;
  // Vite takes files behind a symbolic link for files outside the root.
  const root = realpathSync(resolve(folder));
  const { native } = await import("./vite.ts");
  const vite = await loadVite(root);
  // Some configs read the working directory.
  process.chdir(root);
  const server = await vite.createServer({ root, plugins: [native()] });
  const { port = 5173, host, strictPort } = server.config.server;
  // In Bun, Vite never learns that it listens after it found its port taken.
  await server.listen(process.versions.bun && !strictPort ? await freePort(port, host) : undefined);
  server.printUrls();
}

/** The first port from `port` on that nothing listens to. Port 0 lets the system choose. */
export async function freePort(port: number, host?: string | boolean): Promise<number> {
  const free = (candidate: number) =>
    new Promise<boolean>((done, fail) => {
      const probe = createServer()
        .once("error", (error: NodeJS.ErrnoException) =>
          error.code === "EADDRINUSE" ? done(false) : fail(error),
        )
        .once("listening", () => probe.close(() => done(true)));
      probe.listen(candidate, host === true ? undefined : host || "localhost");
    });
  if (port === 0) return port;
  while (!(await free(port))) port++;
  return port;
}
