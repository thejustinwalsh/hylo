// Runs in the pinned Bun: makes the scripts of a phone app from a built page. phone-app.ts
// passes the options as JSON, and gets what it needs to know about the page as JSON.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inlinePage } from "../../host/blitz-dom/inline-page.ts";
import { displayOf, orientationOf, shortNameOf } from "../../host/runtime/hermes/phone/manifest.ts";
import { safeAreaWarning } from "../../host/runtime/hermes/phone/safe-area.ts";
import { findWasm, useStubs } from "../../host/runtime/hermes/wasm-find.ts";
import { webScript } from "../../host/workers/web-script.ts";
import type { PhoneScripts, PhoneScriptsOptions } from "./phone-app.ts";

const options = JSON.parse(process.argv[2]!) as PhoneScriptsOptions;
const { page, id, splash, workers, kit } = options;
mkdirSync(options.stage, { recursive: true });
// Generated imports start at the physical directory Bun uses to load the entry.
const stage = realpathSync(options.stage);
const host = (path: string) => fileURLToPath(new URL("../../host/" + path, import.meta.url));
const threads = host("workers/hermes");
const specifier = (path: string) => {
  const from = relative(stage, path);
  return JSON.stringify(from.startsWith(".") ? from : "./" + from);
};

// Before the page's scripts and files go anywhere, their modules are taken out. They are linked.
const wasm: PhoneScripts["wasm"] = [];
const folder = resolve(dirname(page));
const modules = findWasm([folder]);
for (const [hash, { bytes, from }] of modules) {
  const file = join(stage, hash + ".wasm");
  writeFileSync(file, bytes);
  wasm.push({ file, from: relative(folder, from) });
}
useStubs([folder], modules);

// webScript puts a longer text there, and then the page's source map would be wrong.
const sameLength = (code: string) => code.replace(/\btypeof process\b/g, "typeof void 0 ");
for (const file of options.code)
  writeFileSync(file, webScript(sameLength(readFileSync(file, "utf8"))));
const { html, scripts, title: own } = inlinePage(page);
const title = options.title ?? own;
const packages = {
  "event-target-shim": join(kit, "event-target-shim.mjs"),
  "wgpu-bun": dirname(dirname(Bun.resolveSync("wgpu-bun", host("webgpu")))),
  "node-web-audio-api": dirname(
    Bun.resolveSync("node-web-audio-api/package.json", dirname(fileURLToPath(import.meta.url))),
  ),
};

/** Bundles one entry for Hermes, and returns the script. */
async function bundle(name: string, phone: boolean, more: Record<string, string>) {
  const out = join(stage, name + ".js");
  const child = Bun.spawnSync(
    [
      process.execPath,
      host("runtime/hermes/bundle.ts"),
      join(stage, name + "-entry.ts"),
      out,
      ...Object.entries({ ...packages, ...more }).map(([from, to]) => `${from}=${to}`),
    ],
    {
      env: { ...process.env, HYLO_FOR: phone ? "phone" : "hermes", HYLO_MAP: "1" },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  if (!child.success) throw new Error(`The bundle of ${name} failed`);
  return out;
}

const threadModules = {
  "/platform.ts": join(threads, "platform.ts"),
  ...(options.live && { "/read-text.ts": host("runtime/hermes/phone/dev-read-text.ts") }),
};
const display = displayOf(page);
const limited = options.limited ? 'import "./network.ts";\n' : "";
if (options.live) {
  // The modules of the app read this when they start.
  writeFileSync(
    join(stage, "live.ts"),
    `${limited}Object.assign(globalThis, { hyloDevApp: ${JSON.stringify({ id, display })} });\n`,
  );
  writeFileSync(
    join(stage, "app-entry.ts"),
    `import "./live.ts";\nimport ${specifier(host("runtime/hermes/phone/dev-app.ts"))};\n`,
  );
} else
  writeFileSync(
    join(stage, "app-entry.ts"),
    `${limited}import { runApp } from ${specifier(host("runtime/hermes/phone/run-app.ts"))};
${workers.length ? 'import { moduleOf } from "./worker-table.ts";' : ""}
await runApp({
  title: ${JSON.stringify(title)},
  html: ${JSON.stringify(html)},
  id: ${JSON.stringify(id)},
  display: ${JSON.stringify(display)},
  safeArea: ${!!options.safeArea},
  ${splash === null ? "" : `splash: ${JSON.stringify(splash)},`}
  ${workers.length ? "worker: moduleOf," : ""}
  scripts: [${scripts.map((script) => `() => import(${specifier(script)})`).join(", ")}],
});
`,
  );
await bundle("app", true, threadModules);
for (const name of workers) {
  // ready.ts loads the worker scope, which reads the web address as it starts.
  writeFileSync(
    join(stage, name + "-entry.ts"),
    `${options.live ? "" : limited}import ${specifier(join(threads, "ready.ts"))};\n${options.live ? `import "./live.ts";\nimport ${specifier(host("runtime/hermes/phone/dev-worker.ts"))}` : `import "./${name}.ts"`};\n`,
  );
  const file = await bundle(name, false, threadModules);
  // The bundle is an async function. Messages start when it is done.
  const code = readFileSync(file, "utf8");
  const end = "\n})();\n";
  if (!code.endsWith(end)) throw new Error("bundle.ts has another end now");
  writeFileSync(
    file,
    code.slice(0, -end.length) + "\n})().then(() => hyloWorkerReady(), hyloWorkerReady);\n",
  );
}

const css = /background(?:-color)?\s*:\s*(#[\da-f]{6}|#[\da-f]{3})\b/i;
const theme = (text: string) =>
  /<meta\b(?=[^>]*\bname\s*=\s*["']?theme-color)[^>]*\bcontent\s*=\s*["']?\s*(#[\da-f]{6}|#[\da-f]{3})\b/i.exec(
    text,
  )?.[1];
const result: PhoneScripts = {
  label: options.title ?? shortNameOf(page) ?? null,
  orientation: orientationOf(page),
  background: theme(splash ?? "") ?? theme(html) ?? css.exec(splash ?? html)?.[1] ?? "#000000",
  wasm,
  warning:
    safeAreaWarning(
      html,
      scripts.map((script) => readFileSync(script, "utf8")),
    ) || null,
};
console.log(JSON.stringify(result));
