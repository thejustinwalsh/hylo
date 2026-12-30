import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { hyloBun } from "@hylo/plugin-bun";
import type { BuildConfig, BunPlugin } from "bun";
import {
  build,
  describe,
  fromRoot,
  unsupported,
  type BuildOptions,
  type PageBundler,
} from "./build.ts";
import { precacheScenes } from "./scene-precache.ts";

/** The options of `hylo build`. Paths start at the folder of `index.html`. */
export type NativeOptions = Omit<BuildOptions, "root">;

const NAME = "hylo:native";

/** The page of the web build. */
function page({ entrypoints }: BuildConfig): string {
  const pages = entrypoints.filter((path) => basename(path) === "index.html");
  if (pages.length !== 1)
    throw new Error("The app needs one index.html in the entrypoints of Bun.build");
  return resolve(pages[0]!);
}

/** The build of three.js that the game gets for `three/webgpu`, with the change for hidden objects. */
function scenePrecache(root: string): Record<string, string> {
  let path: string;
  try {
    path = Bun.resolveSync("three/webgpu", root);
  } catch {
    return {};
  }
  const code = precacheScenes(readFileSync(path, "utf8"), path);
  return code === undefined ? {} : { [path]: code };
}

/** Bundle the page for the app with the settings of the web build. */
const bunPage =
  (config: BuildConfig): PageBundler =>
  async (
    root,
    dist,
    { optimize, passes, scenes, onTypedScript, arrayFeatures, onDecisions, source, script },
  ) => {
    const { entrypoints, plugins = [], ...settings } = config;
    // Assets sit beside the page, but the code moves into the executable.
    const name = "[name]-[hash].[ext]";
    const shared: Omit<BuildConfig, "entrypoints"> = {
      ...settings,
      root,
      outdir: dist,
      publicPath: "",
      sourcemap: "none",
      files: { ...settings.files, ...(scenes && scenePrecache(root)) },
      plugins: [
        {
          name: "hylo:sources",
          setup(build) {
            // Without a result, Bun asks the next plugin or loads the file itself.
            build.onLoad({ filter: /\.(css|html|[cm]?[jt]sx?)$/ }, ({ path }) => {
              source(path);
              return undefined;
            });
          },
        },
        ...plugins.filter((plugin) => plugin.name !== NAME),
        ...(optimize === "none"
          ? []
          : [
              hyloBun({
                config: { dependencies: optimize === "all" ? ["three"] : [], ...arrayFeatures },
                ...(passes && { passes, preserveUnchanged: true }),
                ...(onTypedScript && { onTypedScript }),
                onDecisions,
              }),
            ]),
      ],
    };
    const { outputs } = await Bun.build({
      ...shared,
      entrypoints: [page(config)],
      naming: { entry: "[name].[ext]", chunk: name, asset: name },
    } as BuildConfig);
    // Bun leaves `new Worker("./worker.js")` as it is, so a game has its workers
    // as entrypoints too. They keep the names that the web build gives them.
    const workers = entrypoints.filter((path) => /\.[cm]?[jt]sx?$/.test(path));
    if (workers.length) {
      const { naming } = settings;
      const built = await Bun.build({
        ...shared,
        entrypoints: workers,
        ...(naming && { naming }),
      } as BuildConfig);
      outputs.push(...built.outputs);
    }
    for (const { path } of outputs)
      if (path.endsWith(".js"))
        writeFileSync(path, script(basename(path), readFileSync(path, "utf8")));
  };

/**
 * Makes `Bun.build` write the native app beside the web build. A system that
 * cannot build apps gets a warning and the web build.
 */
export function native(options: NativeOptions = {}): BunPlugin {
  return {
    name: NAME,
    setup(web) {
      const { config } = web;
      const root = dirname(page(config));
      web.onEnd(async ({ success }) => {
        if (!success) return;
        const reason = unsupported();
        if (reason) return console.warn(`hylo: only the web build was made. ${reason}`);
        console.log(describe(await build(fromRoot(root, options), bunPage(config))));
      });
    },
  };
}
