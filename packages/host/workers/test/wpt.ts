// wpt.ts [part of a name]: runs each Web Platform Test of wpt.txt in an app that is
// compiled ahead of time and in Chrome, and compares every result.
// It needs the tests in .reports/wpt, at the revision in wpt.txt:
//   git clone --filter=blob:none --sparse https://github.com/web-platform-tests/wpt.git .reports/wpt
//   git -C .reports/wpt sparse-checkout set workers html webmessaging resources common
// HYLO_RUNNER is another program for the app's side, such as Hermes', with the same arguments.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { openChrome } from "../../blitz-dom/chrome.mjs";

const only = process.argv[2] ?? "";
const repository = join(import.meta.dir, "../../../..");
const root = join(repository, ".reports/wpt");
const work = join(repository, ".reports/tmp/wpt");
mkdirSync(work, { recursive: true });
const files = readFileSync(join(import.meta.dir, "wpt.txt"), "utf8")
  .split("\n")
  .filter((line) => line && !line.startsWith("#") && line.includes(only));

const runner = process.env.HYLO_RUNNER ?? join(work, "runner");
if (!process.env.HYLO_RUNNER) {
  const { success, logs } = await Bun.build({
    entrypoints: ["wpt-app.ts", "wpt-worker.ts"].map((file) => join(import.meta.dir, file)),
    root: import.meta.dir,
    target: "bun",
    compile: { outfile: runner, aot: true, trim: { remove: ["cli", "install", "serve", "test"] } },
  } as Bun.BuildConfig);
  if (!success) throw new AggregateError(logs);
}

const text = (file: string) => readFileSync(join(root, file), "utf8");
const report = `
add_completion_callback((tests, status) => {
  const results = tests.map(({ name, status, message }) => [name, status, message]);
  hyloDone({ status: status.status, message: status.message, results });
});
`;
const metaScripts = (file: string, code: string) =>
  [...code.matchAll(/^\/\/ META: script=(.+)$/gm)].map(([, script]) =>
    script!.startsWith("/") ? script! : "/" + join(dirname(file), script!),
  );

/** The page's script, with the tests' own files in it, and the tests that run in a worker. */
function pageScript(file: string, mode: string): string {
  const code = text(file);
  if (mode === "worker") {
    const scripts = ["/resources/testharness.js", ...metaScripts(file, code)];
    const inside = file.endsWith(".worker.js")
      ? `new Worker(${JSON.stringify("/" + file)})`
      : `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(
          `self.GLOBAL = { isWindow: () => false, isWorker: () => true, isShadowRealm: () => false };
importScripts(...HYLO_SCRIPTS);\n${code}\ndone();`,
        )}.replace("HYLO_SCRIPTS", JSON.stringify(${JSON.stringify(scripts)}.map((path) => new URL((globalThis.hyloRoot ?? "") + path, location.href).href)))])))`;
    return `fetch_tests_from_worker(${inside});`;
  }
  if (file.endsWith(".js"))
    return [
      "self.GLOBAL = { isWindow: () => true, isWorker: () => false, isShadowRealm: () => false };",
      ...metaScripts(file, code).map((path) => text(path.slice(1))),
      code,
    ].join("\n;\n");
  return [...code.matchAll(/<script([^>]*)>([^]*?)<\/script>/gi)]
    .map(([, attributes, body]) => {
      const src = /src\s*=\s*["']?([^"'\s>]+)/.exec(attributes!)?.[1];
      if (/type\s*=\s*["']?(?!text\/javascript|module)/.test(attributes!)) return "";
      if (!src) return body!;
      if (/testharness(report)?\.js$/.test(src)) return "";
      return text(src.startsWith("/") ? src.slice(1) : join(dirname(file), src));
    })
    .join("\n;\n");
}

type Results = { status: number; message?: string; results: [string, number, string?][] };
async function runApp(file: string, mode: string): Promise<Results | string> {
  const script = join(work, `${file.replaceAll("/", "_")}-${mode}.js`);
  const code = [
    // A page has its scope by this name too.
    `var window = globalThis, META_TITLE = "untitled";`,
    "var hyloDone = (results) => { console.log('RESULTS' + JSON.stringify(results)); process.exit(0); };",
    `var hyloRoot = ${JSON.stringify("file://" + root)};`,
    text("resources/testharness.js"),
    report,
    pageScript(file, mode),
  ].join("\n;\n");
  await Bun.write(script, code);
  const child = Bun.spawn([runner, script, join(root, file), root], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  const [output, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const line = output.split("\n").find((line) => line.startsWith("RESULTS"));
  return line ? JSON.parse(line.slice(7)) : `no results: ${(errors || output).trim().slice(0, 300)}`;
}

const types: Record<string, string> = { ".js": "text/javascript", ".html": "text/html", ".htm": "text/html" };
const pages = new Map<string, string>();
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch({ url }) {
    const path = decodeURIComponent(new URL(url).pathname).slice(1);
    const page = pages.get(path);
    const headers = {
      "content-type": page ? "text/html" : (types[extname(path)] ?? "text/plain"),
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    };
    if (page) return new Response(page, { headers });
    const file = Bun.file(join(root, path));
    return file.size ? new Response(file, { headers }) : new Response("", { status: 404 });
  },
});
const chrome = await openChrome("compare the worker tests");
async function runChrome(file: string, mode: string): Promise<Results | string> {
  const path = `${dirname(file)}/hylo-${mode}.html`;
  const body = pageScript(file, mode).replaceAll("</script", "<\\/script");
  pages.set(
    path,
    `<!doctype html><meta charset=utf-8><div id=log></div><script src=/resources/testharness.js></script>
<script>var META_TITLE = "untitled"; var hyloDone = (results) => { globalThis.hyloResults = results; };${report}</script><script>${body}</script>`,
  );
  const tab = await chrome.newPage();
  try {
    await tab.goto(server.url + path);
    await tab.waitForFunction("globalThis.hyloResults", undefined, { timeout: 12_000 });
    return (await tab.evaluate("hyloResults")) as Results;
  } catch (error) {
    return "no results: " + String(error).split("\n")[0];
  } finally {
    await tab.close();
  }
}

const total = { tests: 0, app: 0, chrome: 0, regressions: 0 };
for (const file of files)
  for (const mode of file.endsWith(".any.js") ? ["page", "worker"] : [/\.worker\.js$/.test(file) ? "worker" : "page"]) {
    const [app, browser] = await Promise.all([runApp(file, mode), runChrome(file, mode)]);
    const byName = (results: Results | string) =>
      new Map(typeof results === "string" ? [] : results.results.map((r) => [r[0], r] as const));
    const [a, b] = [byName(app), byName(browser)];
    const names = [...new Set([...a.keys(), ...b.keys()])];
    const passed = (map: typeof a) => names.filter((name) => map.get(name)?.[1] === 0).length;
    total.tests += names.length;
    total.app += passed(a);
    total.chrome += passed(b);
    console.log(`${file} (${mode}): ${names.length} tests, app ${passed(a)}, Chrome ${passed(b)}`);
    for (const [name, results] of [["app", app], ["Chrome", browser]] as const)
      if (typeof results === "string") console.log(`  ${name}: ${results}`);
    for (const name of names)
      if (a.get(name)?.[1] !== 0 && b.get(name)?.[1] === 0) {
        total.regressions++;
        console.log(`  only Chrome passes: ${name.slice(0, 120)}: ${String(a.get(name)?.[2] ?? "not run").slice(0, 160)}`);
      }
  }
console.log(
  `${total.tests} tests. The app passes ${total.app}, Chrome ${total.chrome}. ${total.regressions} pass only in Chrome.`,
);
await chrome.close();
server.stop(true);
process.exit(0);
