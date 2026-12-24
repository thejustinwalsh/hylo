import { resolve } from "node:path";
import type { BuildOptions, BuildResult } from "./build.ts";

/** The options of `hylo build`. Paths start at the Vite root. */
export type NativeOptions = Omit<BuildOptions, "root">;

/** The parts of a Vite plugin used here, so that it fits any version of Vite. */
export interface NativePlugin {
  name: string;
  apply(config: unknown, env: { command: string }): boolean;
  configResolved(config: ViteConfig): void;
  generateBundle(this: unknown): void;
  closeBundle: { sequential: true; order: "post"; handler(): Promise<void> };
}

interface ViteConfig {
  readonly root: string;
  readonly build: { readonly ssr?: unknown; readonly watch?: unknown };
}

/** Set while the app's own page is built, which loads the game's config again. */
export const PAGE_BUILD = "HYLO_PAGE_BUILD";

/**
 * Makes `vite build` write the native app beside the web build. A system that
 * cannot build apps gets a warning and the web build.
 */
export function native(options: NativeOptions = {}): NativePlugin {
  let root = "";
  let skip = false;
  let bundled = false;
  return {
    name: "hylo:native",
    apply: (_, { command }) => command === "build" && !process.env[PAGE_BUILD],
    configResolved(config) {
      root = config.root;
      // A server bundle has no page, and an app build is too slow for each change.
      skip = !!config.build.ssr || !!config.build.watch;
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
        // Vite bundles the config file. A computed address keeps the bundler out of it.
        const { build, describe, unsupported } = (await import(
          new URL("./build.ts", import.meta.url).href
        )) as {
          build(options: BuildOptions): Promise<BuildResult>;
          describe(result: BuildResult): string;
          unsupported(): string | undefined;
        };
        const reason = unsupported();
        if (reason) return console.warn(`hylo: only the web build was made. ${reason}`);
        const path = (file: string) => resolve(root, file);
        const result = await build({
          ...options,
          root,
          ...(options.out && { out: path(options.out) }),
          ...(options.play && { play: path(options.play) }),
          ...(options.splash && { splash: path(options.splash) }),
        });
        console.log(describe(result));
      },
    },
  };
}
