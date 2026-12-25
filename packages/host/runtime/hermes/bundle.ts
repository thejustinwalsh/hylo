// bundle.ts <entry> <output> [name=folder ...]: one script for Hermes, which has
// no modules. It has the web APIs, and the Hermes files where the host names
// Bun's. `name=folder` says where a package is, as in wgpu-bun=node_modules/wgpu-bun,
// and `/name.ts=file` gives another file for every import that ends with /name.ts.
// HYLO_FOR=phone also takes the page's modules in phone/: touches, the safe area
// and the app's way to the background and back.
// With HYLO_MAP=1 there is also <output>.map, a source map, for test/profile/.
// With HYLO_FOR=bun it only finds the packages, for the same program in Bun.
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const [entry, output, ...folders] = process.argv.slice(2) as [string, string, ...string[]];
const forBun = process.env.HYLO_FOR === "bun";
const forPhone = process.env.HYLO_FOR === "phone";
const here = import.meta.dir;
const root = join(here, "../../../..");
const packages = new Map(folders.map((text) => text.split("=") as [string, string]));
const shim =
  packages.get("event-target-shim") ??
  join(root, ".reports/hermes-apis/vendor/event-target-shim.mjs");

const hermes: [RegExp, string][] = [
  [/^bun:ffi$/, join(here, "bun-ffi.ts")],
  [/\/runtime\/bun\.ts$/, join(here, "../hermes.ts")],
  [/\/host-paths\.ts$/, join(here, "host-paths.ts")],
  [/^(node:)?(crypto|fs|os|path|url|zlib)$/, join(here, "node.ts")],
  [/\/quit\.ts$/, join(here, "node.ts")],
  [/^event-target-shim$/, shim],
  // The classes of node-web-audio-api, over the C functions of audio/.
  [/\/load-native\.js$/, join(here, "audio/native.ts")],
  [/\/AudioWorklet\.js$/, join(here, "audio/worklet.ts")],
];
/** Hermes has no SharedArrayBuffer. Two packages only ask whether a value is one. */
const noSharedMemory =
  "class SharedArrayBuffer { get byteLength() { throw new TypeError(); } get growable() { return false; } }\n";
/** wgpu-bun's base class of GPU objects, with the calls of gpu-handles.ts. */
function withHandles(text: string): string {
  const changes = [
    ["#released = false;", "#released = false;\n  #held;"],
    [
      'this.label = label ?? "";',
      'this.label = label ?? "";\n    this.#held = hold(this, this.handle, this.releaseNative);',
    ],
    ["this.#released = true;", "this.#released = true;\n    letGo(this.#held);"],
  ] as const;
  for (const [old, changed] of changes) {
    if (text.split(old).length !== 2) throw new Error("wgpu-bun's resources.ts has changed: " + old);
    text = text.replace(old, changed);
  }
  return `import { hold, letGo } from ${JSON.stringify(join(here, "gpu-handles.ts"))};\n${text}`;
}
/** Modules that phone/ has under the same name. It imports the shared ones itself. */
const phoneFolder = join(here, "phone");
const phoneModules = /\/(page|host|browser-basics|browser-state|provider|pipeline-recorder)\.ts$/;
const replaced = [...packages].filter(([name]) => name.startsWith("/"));
const packageFile = (specifier: string): string | undefined => {
  const name = [...packages.keys()].find((n) => specifier === n || specifier.startsWith(n + "/"));
  if (!name) return;
  const folder = resolve(packages.get(name)!);
  if (statSync(folder).isFile()) return folder;
  const subpath = specifier.slice(name.length + 1);
  const direct = join(folder, subpath);
  if (subpath && basename(subpath).includes(".") && existsSync(direct)) return direct;
  // The package's own exports decide. The folder's parent is a node_modules.
  return Bun.resolveSync(specifier, dirname(folder));
};

const start = join(here, "start.ts");
const { outputs } = await Bun.build({
  entrypoints: [resolve(entry)],
  target: forBun ? "bun" : "browser",
  format: "esm",
  sourcemap: process.env.HYLO_MAP ? "external" : "none",
  external: forBun ? ["bun:*", "node:*"] : [],
  // wgpu-bun looks for its npm package only when no name is given.
  define: forBun
    ? {}
    : {
        "import.meta.url": '"file:///app/index.js"',
        "import.meta.path": '"/app/index.js"',
        "import.meta.dir": '"/app"',
        "import.meta.resolve": "undefined",
      },
  plugins: [
    {
      name: "hylo-hermes",
      setup(build) {
        if (!forBun) {
          for (const [filter, path] of hermes) build.onResolve({ filter }, () => ({ path }));
          if (forPhone)
            build.onResolve({ filter: phoneModules }, ({ path, importer }) =>
              dirname(importer) === phoneFolder || replaced.some(([end]) => path.endsWith(end))
                ? undefined
                : { path: join(phoneFolder, basename(path)) },
            );
          // The APIs come before every module of the program.
          build.onLoad({ filter: /.*/ }, async ({ path }) => {
            if (
              /\/node-web-audio-api\/js\/AudioBuffer\.js$|\/webidl-conversions\/lib\/index\.js$/.test(
                path,
              )
            )
              return { contents: noSharedMemory + (await Bun.file(path).text()), loader: "js" };
            if (path.endsWith("/wgpu-bun/src/api/resources.ts"))
              return { contents: withHandles(await Bun.file(path).text()), loader: "ts" };
            if (path !== resolve(entry)) return undefined;
            const loader = path.endsWith(".ts") ? "ts" : "js";
            const text = await Bun.file(path).text();
            return { contents: `import ${JSON.stringify(start)};\n${text}`, loader };
          });
        }
        // Bun would add its own large copies of Node's modules.
        if (!forBun)
          build.onResolve({ filter: /^node:/ }, ({ path, importer }) => {
            throw new Error(`${importer}: Hylo on Hermes has no ${path}`);
          });
        build.onResolve({ filter: /^[./]/ }, ({ path }) => {
          const file = replaced.find(([end]) => path.endsWith(end))?.[1];
          return file ? { path: resolve(file) } : undefined;
        });
        build.onResolve({ filter: /^ubrowser\/core$/ }, () => ({
          path: join(root, "packages/ubrowser/core.ts"),
        }));
        build.onResolve({ filter: /^[^./]/ }, ({ path }) => {
          const file = packageFile(path);
          return file ? { path: file } : undefined;
        });
      },
    },
  ],
});
const code = await outputs[0]!.text();
if (process.env.HYLO_MAP) {
  const map = JSON.parse(await outputs[0]!.sourcemap!.text());
  // The code starts on the second line of the script.
  if (!forBun) map.mappings = ";" + map.mappings;
  await Bun.write(output + ".map", JSON.stringify(map));
}
if (forBun) await Bun.write(output, code);
else {
  const module = /^(import|export)\b.*/m.exec(code);
  if (module) throw new Error("The bundle still has a module's syntax: " + module[0]);
  // An async function, because Hermes has no await outside of one.
  await Bun.write(output, `(async function () {\n${code}\n})();\n`);
}
