// Compiled desktop pages and workers can read the files shipped beside the page.
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appFolders } from "../webgpu/app-folders.ts";

let resources: string | undefined;

function inside(folder: string, file: string): boolean {
  const path = relative(folder, file);
  return path !== "" && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

/** Used by fetch and by the worker text loader. Source runs retain their own file mapping. */
export function appFile(url: URL): string {
  const path = fileURLToPath(url);
  if (resources === undefined) return path;
  if (!inside(resources, path)) throw new TypeError("The file is outside the app's resources.");
  const file = realpathSync(path);
  if (!inside(realpathSync(resources), file))
    throw new TypeError("The file is outside the app's resources.");
  if (!statSync(file).isFile()) throw new TypeError("The app resource is not a file.");
  return file;
}

export function restrictAppFiles(root = appFolders.resources): void {
  resources = root;
  const system = globalThis.fetch;
  const NativeRequest = globalThis.Request;
  const scoped = async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof NativeRequest ? input : undefined;
    const url = URL.parse(request ? request.url : String(input));
    if (!url) return system(input, init);
    switch (url.protocol) {
      case "file:": {
        const file = pathToFileURL(appFile(url));
        file.search = url.search;
        file.hash = url.hash;
        if (file.href === url.href) return system(input, init);
        return system(request ? new NativeRequest(file, request) : file, init);
      }
      case "https:":
      case "http:":
      case "data:":
      case "blob:":
        return system(input, init);
      default:
        throw new TypeError(`The app cannot fetch ${url.protocol} addresses.`);
    }
  };
  globalThis.fetch = Object.assign(scoped, { preconnect: system.preconnect }) as typeof fetch;
}
