import { basename, resolve } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BuildOptions } from "./build.ts";
import type { DevGaps } from "./dev-gaps.ts";

/** The options of `hylo build`. Paths start at the Vite root. */
export interface NativeOptions extends Omit<BuildOptions, "root"> {
  /** Also open the app beside the dev server, with hot updates. The default is true. */
  dev?: boolean;
  /** Where the app for a phone opens: a simulator's name, or the serial of an Android device. */
  device?: string;
}

export type ModuleTransform = (
  code: string,
  /** The map of the code that goes in. */
  map: object | null,
  url: string,
  original: string,
) => Promise<{ code: string; map: object | null; deps?: string[] } | null>;

/** `vite build --mode development` makes the debug variant, unless the options say it. */
const variant = (options: Omit<BuildOptions, "root">, mode: string) =>
  mode === "development" && options.debug === undefined ? { ...options, debug: true } : options;

/** The parts of a Vite plugin used here, so that it fits any version of Vite. */
export interface NativePlugin {
  name: string;
  apply(config: unknown, env: { command: string }): boolean;
  configResolved(config: ViteConfig): void;
  configureServer(server: ViteServer): void;
  transform: { order: "pre"; handler(code: string, id: string): void };
  buildEnd(): void;
  generateBundle(this: unknown): void;
  closeBundle: { sequential: true; order: "post"; handler(): Promise<void> };
}

interface ViteConfig {
  readonly root: string;
  readonly base: string;
  readonly cacheDir: string;
  readonly mode: string;
  readonly plugins: readonly { readonly name: string }[];
  readonly build: { readonly ssr?: unknown; readonly watch?: unknown };
}

interface ViteServer {
  /** Vite 5. Later versions export its successor from the package. */
  ssrTransform?: ModuleTransform;
  readonly httpServer: Server | null;
  readonly watcher: { on(event: "change", listener: (file: string) => void): unknown };
}

/** Set while the app's own page is built, which loads the game's config again. */
export const PAGE_BUILD = "HYLO_PAGE_BUILD";

// Vite bundles the config file. A computed address keeps the bundler out of it.
// The published package has these files compiled to JavaScript.
const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
const load = (file: string): Promise<unknown> =>
  import(new URL(file.replace(/\.ts$/, extension), import.meta.url).href);

/** The address that the app can open. */
function address(server: Server, base: string): string {
  const { address, port, family } = server.address() as AddressInfo;
  const host = /^(::|0\.0\.0\.0)$/.test(address)
    ? "localhost"
    : family === "IPv6"
      ? `[${address}]`
      : address;
  return new URL(base, `http://${host}:${port}`).href;
}

/**
 * Makes `vite build` write the native app beside the web build, and `vite`
 * open the app beside the dev server. A system that cannot run apps gets a
 * warning and the web page.
 */
export function native({ dev = true, device, ...options }: NativeOptions = {}): NativePlugin {
  let root = "";
  let cache = "";
  let base = "/";
  let mode = "";
  let first = true;
  let skip = false;
  let bundled = false;
  let closeApp: (() => void) | undefined;
  let gaps: DevGaps | undefined;
  /** The build gives these warnings too. */
  const warn = async (watcher: ViteServer["watcher"], phone: boolean) => {
    const { DevGaps } = (await load("./dev-gaps.ts")) as typeof import("./dev-gaps.ts");
    gaps = new DevGaps(root, phone);
    watcher.on("change", (file) => gaps?.changed(file));
  };
  const plugin: NativePlugin = {
    name: "hylo:native",
    // Vitest also starts a dev server.
    apply: (_, { command }) =>
      command === "build" ? !process.env[PAGE_BUILD] : dev && !process.env.VITEST,
    configResolved(config) {
      ({ root, base, mode } = config);
      cache = resolve(config.cacheDir, "hylo");
      // `hylo dev` adds the plugin to a config that can have it already.
      first = config.plugins.find(({ name }) => name === plugin.name) === plugin;
      // A server bundle has no page, and an app build is too slow for each change.
      skip = !!config.build.ssr || !!config.build.watch;
    },
    configureServer(server) {
      const { httpServer, watcher } = server;
      // A server inside another one has no address of its own.
      if (!httpServer || !first) return;
      httpServer.once("listening", () => {
        void (async () => {
          const builder = (await load("./build.ts")) as typeof import("./build.ts");
          const https = "setSecureContext" in httpServer && "Turn off HTTPS.";
          // The command line says it like this, because the config can have the plugin already.
          const target = process.env.HYLO_DEV_TARGET ?? options.target;
          if (target === "ios" || target === "android") {
            if (https) return console.warn(`hylo: only the web page is served. ${https}`);
            await warn(watcher, true);
            const { openPhoneApp } = (await load(
              "./phone-dev.ts",
            )) as typeof import("./phone-dev.ts");
            const where = process.env.HYLO_DEV_DEVICE ?? device;
            const { app } = builder.fromRoot(root, options);
            const phone = await openPhoneApp({
              target,
              root,
              address: address(httpServer, base),
              cache,
              transform: await builder.moduleTransform(root, server),
              name: options.name ?? basename(root),
              app: app || {},
              ...(where !== undefined && { device: where }),
              ...(options.network !== undefined && { network: options.network }),
            });
            // The server can end while the app is still being built.
            if (!httpServer.listening) return phone.close();
            watcher.on("change", () => phone.changed());
            closeApp = () => phone.close();
            return;
          }
          const reason = builder.unsupported() ?? https;
          if (reason) return console.warn(`hylo: only the web page is served. ${reason}`);
          await warn(watcher, false);
          const { openDevApp } = (await load("./dev.ts")) as typeof import("./dev.ts");
          if (!httpServer.listening) return;
          const app = openDevApp(address(httpServer, base), cache, options.network);
          watcher.on("change", () => app.changed());
          closeApp = () => app.close();
        })().catch((error: unknown) =>
          console.error("hylo:", error instanceof Error ? error.message : error),
        );
      });
    },
    // Before any plugin has changed the code. The warnings read the file itself.
    transform: { order: "pre", handler: (_, id) => gaps?.served(id) },
    // A dev server calls this when it begins to close. Its HTTP server closes only
    // after the app has disconnected.
    buildEnd() {
      closeApp?.();
      closeApp = undefined;
      gaps?.close();
      gaps = undefined;
    },
    generateBundle() {
      const { environment } = this as { environment?: { name: string } };
      if (!environment || environment.name === "client") bundled = !skip;
    },
    closeBundle: {
      sequential: true,
      order: "post",
      // Vite also calls this after a build that failed.
      async handler() {
        if (!bundled) return;
        bundled = false;
        const { build, describe, fromRoot, unsupported } = (await load(
          "./build.ts",
        )) as typeof import("./build.ts");
        const reason = options.target ? undefined : unsupported();
        if (reason) return console.warn(`hylo: only the web build was made. ${reason}`);
        console.log(describe(await build(fromRoot(root, variant(options, mode)))));
      },
    },
  };
  return plugin;
}
