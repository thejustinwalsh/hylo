// Lets Bun import the modules of a Vite dev server, by the name `vite:/path`.
// The page and each worker install it for their own thread.

import { webScript } from "../workers/web-script.ts";

/** Bun gives import.meta.env and import.meta.hot its own meaning, so rename import.meta. */
export const withMeta = (code: string, url: string) =>
  `const __hylo_meta = { url: ${JSON.stringify(url)} };` +
  webScript(code).replace(/\bimport\.meta\b/g, "__hylo_meta");

export function serveModules(base: URL, load: (path: string) => Promise<string>): void {
  Bun.plugin({
    name: "hylo:dev",
    setup(build) {
      // Bun asks with the importer's namespace only for a `vite:` name, and puts a
      // slash before the importer of a dynamic import.
      const resolve = ({ path, importer }: { path: string; importer: string }) => {
        const from = /^\/?vite:(.*)$/.exec(importer)?.[1];
        const { href } = new URL(path.replace(/^vite:/, ""), new URL(from ?? "/", base));
        if (!href.startsWith(base.origin + "/")) throw new Error("A page cannot import " + href);
        return { path: href.slice(base.origin.length), namespace: "vite" };
      };
      build.onResolve({ filter: /.*/, namespace: "vite" }, ({ path, importer }) =>
        resolve({ path: path.startsWith("vite:") ? path : "vite:" + path, importer }),
      );
      build.onResolve({ filter: /.*/ }, ({ path, importer }) =>
        /^\/?vite:/.test(importer) ? resolve({ path, importer }) : undefined,
      );
      build.onLoad({ filter: /.*/, namespace: "vite" }, async ({ path }) => ({
        contents: await load(path),
        loader: "js",
      }));
    },
  });
}
