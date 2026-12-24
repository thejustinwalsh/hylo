// Checks the optimizer on two real pages in a browser.
//
//   bun run test:safety-browser [--seconds 30] [--only three|match-3d] [--keep]
//
// It builds a small three.js scene and the Match-3D game twice each with
// Vite: once as written, once with the default passes on the app and on
// three.js. A page shows both builds side by side and sends every action to
// both. Bombadil then clicks that page at random and checks, after every
// action, that the builds are in the same state, that neither logged an
// error and that the state keeps the app's own rules. See
// tools/quality/safety/safety.spec.ts for the properties.
//
// A last run plants a difference between the builds and requires Bombadil to
// report it, so a quiet pass above means something.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, type Plugin } from "vite";
import { defaultOptimizationPasses, type DecisionRecord } from "../packages/core/src/index.ts";
import { hylo } from "../packages/plugin-vite/src/index.ts";

const root = resolve(import.meta.dir, "..");
const pages = join(root, "tools/quality/safety");
const out = join(root, ".reports/safety-browser");
const cli = join(root, "tools/quality/node_modules/.bin/bombadil");
if (!existsSync(cli)) throw new Error("Run bun run setup:quality first.");

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const seconds = Number(option("--seconds") ?? 30);
const only = option("--only");

interface App {
  readonly name: string;
  readonly root: string;
  /** three.js is one instance per app. Match-3D needs the WebGPU build. */
  readonly alias: { find: RegExp; replacement: string }[];
}
const apps: App[] = [
  { name: "three", root: join(pages, "three-page"), alias: [] },
  {
    name: "match-3d",
    root: join(root, "examples/match-3d"),
    alias: [{ find: /^three$/, replacement: "three/webgpu" }],
  },
].filter((app) => !only || app.name === only);

/** Loads the shim before the app, so the page can drive the copy. */
const shim: Plugin = {
  name: "hylo-safety-shim",
  transformIndexHtml: () => [
    { tag: "script", attrs: { src: "../../deterministic.js" }, injectTo: "head-prepend" },
  ],
};

type Counts = Record<string, number>;
const applied: Record<string, { counts: Counts; files: Counts }> = {};

async function buildApp(app: App, optimized: boolean): Promise<void> {
  const record = (applied[app.name] ??= { counts: {}, files: {} });
  const onDecisions = (fileName: string, rows: readonly DecisionRecord[]) => {
    const short = fileName.replace(root + "/", "");
    for (const row of rows) {
      if (row.status !== "applied") continue;
      record.counts[row.optimization] = (record.counts[row.optimization] ?? 0) + 1;
      record.files[short] = (record.files[short] ?? 0) + 1;
    }
  };
  await build({
    root: app.root,
    configFile: false,
    envFile: false,
    logLevel: "error",
    base: "./",
    resolve: { alias: app.alias },
    plugins: [
      shim,
      ...(optimized
        ? [
            hylo({
              passes: defaultOptimizationPasses,
              config: { dependencies: ["three"] },
              onDecisions,
            }),
          ]
        : []),
    ],
    build: {
      target: "es2022",
      // Unminified output keeps a difference readable. The fuzz covers minified input.
      minify: false,
      sourcemap: false,
      outDir: join(out, app.name, optimized ? "optimized" : "original"),
      emptyOutDir: true,
      chunkSizeWarningLimit: 100000,
    },
  });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of ["side-by-side.html", "side-by-side.js", "deterministic.js"]) {
  cpSync(join(pages, name), join(out, name));
}
for (const app of apps) {
  const start = performance.now();
  await buildApp(app, false);
  await buildApp(app, true);
  const total = Object.values(applied[app.name]!.counts).reduce((sum, count) => sum + count, 0);
  console.log(
    `${app.name}: built both ways in ${Math.round((performance.now() - start) / 1000)}s. ` +
      `The optimized build has ${total} rewrites: ${JSON.stringify(applied[app.name]!.counts)}`,
  );
  // With no rewrite the two builds are the same code and the comparison shows nothing.
  if (total === 0) throw new Error(`${app.name}: the optimizer applied nothing`);
}
writeFileSync(join(out, "applied.json"), JSON.stringify(applied, null, 2));

interface Progress {
  app: string;
  fault: number;
  actions: number;
  agreed: boolean;
  difference: string;
  problems: string;
  errors: number;
  invariants: number;
  draws: number;
  /** How far into the app the run got: see `reached` in side-by-side.js. */
  far: Record<string, number | boolean | string[]>;
  rendering: string | null;
  /** State comparisons over the whole run, reloads included. */
  total?: number;
}
const progress = new Map<string, Progress>();

/** The furthest of two reports, field by field. */
function furthest(a: Progress["far"], b: Progress["far"]): Progress["far"] {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const known = out[key];
    if (typeof value === "number")
      out[key] = Math.max(value, typeof known === "number" ? known : 0);
    else if (Array.isArray(value)) {
      out[key] = [...new Set([...(Array.isArray(known) ? known : []), ...value])].sort();
    } else out[key] = value || known === true;
  }
  return out;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path === "/report") {
      const report = (await request.json()) as Progress;
      const key = `${report.app}${report.fault ? " with a planted difference" : ""}`;
      const known = progress.get(key);
      // A reload starts the count again. Keep the totals of the whole run.
      progress.set(key, {
        ...report,
        total: (known?.total ?? 0) + 1,
        far: furthest(known?.far ?? {}, report.far),
        draws: Math.max(report.draws, known?.draws ?? 0),
        agreed: report.agreed && (known?.agreed ?? true),
        difference: known?.difference || report.difference,
        problems: known?.problems || report.problems,
        errors: Math.max(report.errors, known?.errors ?? 0),
        invariants: Math.max(report.invariants, known?.invariants ?? 0),
      });
      return new Response(null, { status: 204 });
    }
    const file = Bun.file(join(out, path.includes("..") ? "" : path));
    if (!(await file.exists())) return new Response("not found", { status: 404 });
    return new Response(file, { headers: { "cache-control": "no-store" } });
  },
});
const origin = `http://127.0.0.1:${server.port}`;

// The server above runs in this process, so the browser must not block it.
async function explore(query: string, limit: number): Promise<number> {
  const url = `${origin}/side-by-side.html?${query}`;
  console.log(`\nBombadil: ${url} for ${limit}s`);
  const child = spawn(
    cli,
    [
      "browser",
      "test",
      "--headless",
      "--time-limit",
      `${limit}s`,
      "--exit-on-violation",
      "--no-screenshots",
      url,
      join(pages, "safety.spec.ts"),
    ],
    { stdio: "inherit", cwd: join(root, "tools/quality") },
  );
  const timer = setTimeout(() => child.kill(), (limit + 120) * 1000);
  const status = await new Promise<number>((done) => {
    child.on("exit", (code) => done(code ?? 1));
    child.on("error", () => done(1));
  });
  clearTimeout(timer);
  return status;
}

let failed = false;
try {
  for (const app of apps) {
    const status = await explore(`app=${app.name}`, seconds);
    const seen = progress.get(app.name);
    console.log(
      `${app.name}: Bombadil exit ${status}. ${seen?.total ?? 0} state comparisons, ` +
        `builds agreed: ${seen?.agreed ?? "unknown"}, errors: ${seen?.errors ?? "unknown"}, ` +
        `broken invariants: ${seen?.invariants ?? "unknown"}, rendering: ${seen?.rendering ?? "none"}`,
    );
    if (seen) console.log(`  reached: ${JSON.stringify(seen.far)}, random draws: ${seen.draws}`);
    if (seen?.difference) console.log(`  first difference: ${seen.difference}`);
    if (seen?.problems) console.log(`  problems: ${seen.problems}`);
    if (status !== 0) failed = true;
    // A run that compared almost nothing proves nothing.
    if (!seen || (seen.total ?? 0) < 20 || !seen.agreed || seen.errors > 0 || seen.invariants > 0) {
      console.error(
        `${app.name}: the run did not compare enough states, or the page saw a problem.`,
      );
      failed = true;
    }
  }
  if (!failed && apps.length > 0) {
    // The optimized copy now misses every third action. Bombadil must notice.
    const status = await explore(`app=${apps[0]!.name}&fault=3`, seconds);
    console.log(`planted difference: Bombadil exit ${status} (must not be 0)`);
    if (status === 0) {
      console.error("Bombadil did not notice a planted difference between the builds.");
      failed = true;
    }
  }
  if (args.includes("--keep")) {
    console.log(`\nServing ${origin}/side-by-side.html?app=three until interrupted.`);
    await new Promise(() => {});
  }
} finally {
  await server.stop(true);
}
if (failed) process.exit(1);
console.log("\nBoth pages behave the same with and without the optimizer.");
