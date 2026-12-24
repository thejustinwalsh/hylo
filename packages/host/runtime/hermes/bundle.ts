// bundle.ts <entry> <output> [folder of wgpu-bun]: one script for Hermes, which
// has no modules. It picks the Hermes files where the host names Bun's.
import { join, resolve } from "node:path";

const [entry, output, wgpu] = process.argv.slice(2) as [string, string, string | undefined];
const here = import.meta.dir;
const shims = join(here, "../../../../.reports/hermes-apis/vendor");
const replacements: [RegExp, string][] = [
  [/^bun:ffi$/, join(here, "bun-ffi.ts")],
  [/\/runtime\/bun\.ts$/, join(here, "../hermes.ts")],
  [/\/host-paths\.ts$/, join(here, "host-paths.ts")],
  [/^node:(fs|path|url|zlib)$/, join(here, "node.ts")],
  [/^event-target-shim$/, join(shims, "event-target-shim.mjs")],
  ...(wgpu
    ? ([
        [/^wgpu-bun$/, join(wgpu, "src/index.ts")],
        [/^wgpu-bun\/image$/, join(wgpu, "src/image.ts")],
      ] as [RegExp, string][])
    : []),
];

const { outputs } = await Bun.build({
  entrypoints: [resolve(entry)],
  target: "browser",
  format: "esm",
  define: { "import.meta.url": '"file:///app/index.js"' },
  plugins: [
    {
      name: "hermes",
      setup(build) {
        for (const [filter, path] of replacements) build.onResolve({ filter }, () => ({ path }));
      },
    },
  ],
});
const code = await outputs[0]!.text();
if (/^(import|export)\b/m.test(code))
  throw new Error("The bundle still has an import or an export");
// An async function, because Hermes has no await outside of one.
await Bun.write(output, `(async function () {\n${code}\n})();\n`);
