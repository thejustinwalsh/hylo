// Runs the native app beside a Vite dev server.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadVite } from "./build.ts";

const host = fileURLToPath(new URL("../../../examples/ubrowser/blitz-dom", import.meta.url));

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

/** Open the page at `address` in the native window until `close`. */
export function openDevApp(address: string, cache: string): DevApp {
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
      await promisify(execFile)(process.execPath, [
        join(host, "bake.mjs"),
        address,
        "--out=" + cache,
      ]);
    } catch (error) {
      console.error("hylo: the page's 2D canvases could not be drawn:", String(error));
    }
  }
  function start() {
    if (closed) return;
    failed = false;
    const app = spawn(
      "bash",
      [join(host, "run.sh"), "--dev", address, cache, ...(offscreen ? ["--offscreen"] : [])],
      { stdio: ["ignore", "inherit", "inherit", "ipc"] },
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
export async function serve(folder: string): Promise<void> {
  // Vite takes files behind a symbolic link for files outside the root.
  const root = realpathSync(resolve(folder));
  const { native } = await import("./vite.ts");
  const vite = await loadVite(root);
  // Some configs read the working directory.
  process.chdir(root);
  const server = await vite.createServer({ root, plugins: [native()] });
  await server.listen();
  server.printUrls();
}
