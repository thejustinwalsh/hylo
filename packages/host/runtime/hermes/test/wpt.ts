// wpt.ts <runner of build.sh> [part of a name]: runs each Web Platform Test of
// wpt.txt in this Bun and in Hermes, and compares every result of every test.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const [runner, only = ""] = process.argv.slice(2) as [string, string?];
const out = join(import.meta.dir, "../../../../../.reports/hermes-apis");
const wpt = join(out, "wpt");
const scripts = join(out, "wpt-scripts");
mkdirSync(scripts, { recursive: true });
const text = (file: string) => readFileSync(join(wpt, file), "utf8");
const listed = readFileSync(join(import.meta.dir, "wpt.txt"), "utf8").split("\n");
const files = listed.filter((file) => file.endsWith(".any.js") && file.includes(only));
const data = Object.fromEntries(
  listed
    .filter((file) => file.endsWith(".json"))
    .map((file) => [file.split("/").pop(), text(file)]),
);

// The data that a test fetches from the server is in the script.
const before = `
globalThis.GLOBAL = { isWindow: () => false, isWorker: () => false, isShadowRealm: () => false };
var self = globalThis;
self.location ??= { search: "", href: "http://web-platform.test/fetch/" };
var hyloData = ${JSON.stringify(data)};
var hyloFetch = globalThis.fetch;
globalThis.fetch = (address, init) => {
  const text = hyloData[String(address).split("/").pop()];
  return text === undefined ? hyloFetch(address, init) : Promise.resolve(new Response(text));
};
`;
const after = `
add_completion_callback((tests, status) => {
  const results = tests.map(({ name, status, message }) => [name, status, message]);
  console.log("RESULTS" + JSON.stringify({ status: status.status, message: status.message, results }));
});
`;
type Results = { status: number; message?: string; results: [string, number, string?][] };
async function run(command: string[]): Promise<Results | string> {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", timeout: 15_000 });
  const [output, errors] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const line = output.split("\n").find((line) => line.startsWith("RESULTS"));
  return line
    ? JSON.parse(line.slice(7))
    : `no results: ${(errors || output).trim().slice(0, 300)}`;
}

// The one that Vite has.
const { resolve } = createRequire(join(import.meta.dir, "../../../../bundler/package.json"));
const { transformSync } = createRequire(resolve("vite"))("esbuild") as {
  transformSync(code: string, options: { supported: Record<string, boolean> }): { code: string };
};
const generators = /async\s*(?:function)?\s*\*/;
const total = { tests: 0, same: 0, bun: 0, hermes: 0 };
for (const file of files) {
  const test = text(file);
  const parts = [...test.matchAll(/^\/\/ META: script=(.+)$/gm)].map(([, script]) =>
    script!.startsWith("/") ? script!.slice(1) : join(dirname(file), script!),
  );
  const script = join(scripts, file.replaceAll("/", "_").replace(/\.js$/, ".cjs"));
  const code = [before, text("resources/testharness.js"), after, ...parts.map(text), test].join(
    "\n;\n",
  );
  await Bun.write(script, `(function () {\n${code}\n}).call(globalThis);\n`);
  // Hermes cannot read an async generator. A test with one runs as esbuild rewrites it.
  const lowered = script.replace(/cjs$/, "lowered.cjs");
  if (generators.test(code))
    await Bun.write(
      lowered,
      transformSync(await Bun.file(script).text(), {
        supported: { "async-generator": false, "for-await": false },
      }).code,
    );
  const [bun, hermes] = [
    await run([process.execPath, script]),
    await run([runner, generators.test(code) ? lowered : script]),
  ];
  const byName = (results: Results | string) =>
    new Map(
      typeof results === "string" ? [] : results.results.map((result) => [result[0], result]),
    );
  const [a, b] = [byName(bun), byName(hermes)];
  const names = [...new Set([...a.keys(), ...b.keys()])];
  const passed = (map: typeof a) => names.filter((name) => map.get(name)?.[1] === 0).length;
  const same = names.filter((name) => a.get(name)?.[1] === b.get(name)?.[1]).length;
  total.tests += names.length;
  total.same += same;
  total.bun += passed(a);
  total.hermes += passed(b);
  console.log(
    `${file}: ${names.length} tests, Bun passes ${passed(a)}, Hermes passes ${passed(b)}`,
  );
  for (const [name, results] of [
    ["Bun", bun],
    ["Hermes", hermes],
  ] as const) {
    if (typeof results === "string") console.log(`  ${name}: ${results}`);
    else if (results.status) console.log(`  ${name}: harness ${results.status} ${results.message}`);
  }
  for (const name of names) {
    const result = b.get(name);
    if (result?.[1] !== 0)
      console.log(
        `  Hermes fails${a.get(name)?.[1] === 0 ? "" : " (Bun too)"}: ${name.slice(0, 120)}: ${String(result?.[2] ?? "not run").slice(0, 160)}`,
      );
  }
}
console.log(
  `${total.tests} tests. Bun passes ${total.bun}, Hermes passes ${total.hermes}, the same result in ${total.same}.`,
);
