// Run from the repository root. Rebuild the static site using the checked-out compiler.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pages } from "./pages.mjs";
import { overviewCatalog, overviewHero } from "./overview-page.mjs";
import { benchmarkComparison } from "./benchmarks-page.mjs";
import { pluginHero } from "./plugin-research.mjs";
import { bundlerHero, bundlerRun } from "./bundler-research.mjs";
import { ubrowserHero } from "./ubrowser-research.mjs";
import { test262Hero } from "./test262-research.mjs";
import { optimizerGroups, optimizerLineDiff, optimizerSetup } from "./optimizer-guide.mjs";
import { performance, gcPerformance, gcEvidencePath } from "./vector-evidence.mjs";
import { simulation } from "./scene.mjs";
import { linkNames } from "./links.mjs";
import { reusePerformance, reuseEvidencePath } from "./reuse-evidence.mjs";
import {
  nativeHero,
  shaderHero,
  shaderSeparateSource,
  shaderSeparateOutput,
} from "./compiler-research.mjs";
const repo = "https://github.com/thejustinwalsh/hylo";
const escape = (s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function paint(line) {
  const tokens =
    /("[^"]*"|\/\/.*$|\b(?:const|function|let|return|for|of|export|number|object|double|ret|new|if)\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|[a-zA-Z_$][\w$]*(?=\())/g;
  return line
    .split(tokens)
    .map((s, i) => {
      if (!(i % 2)) return escape(s);
      const key = s.startsWith('"')
        ? "s"
        : s.startsWith("/")
          ? "c"
          : /^\d/.test(s)
            ? "n"
            : /^(const|function|let|return|for|of|export|number|object|double|ret|new|if)$/.test(s)
              ? "k"
              : "f";
      return `<span class="${key}">${escape(s)}</span>`;
    })
    .join("");
}
function block(title, kind, source, mark, differences) {
  const lines = (
    differences ??
    source
      .trimEnd()
      .split("\n")
      .map((line) => ({
        line,
        changed: mark.test(line),
      }))
  )
    .map(({ line, changed }) => `<span class="line${changed ? " diff" : ""}">${paint(line)}</span>`)
    .join("");
  return `<div><div class="bar"><strong>${title}</strong>${kind}</div><pre tabindex="0" aria-label="${kind}"><code>${lines}</code></pre></div>`;
}
function view(page, c, i) {
  const diff = ["index", "optimizer", "plugins"].includes(page.id)
    ? optimizerLineDiff(c.input, c.output)
    : undefined;
  return `<div data-example="${i}" ${i !== 0 ? "hidden" : ""}>
 <div class="pair${diff ? " code-diff" : ""}">${block(diff ? "Original" : "Input", page.inLabel, c.input, c.highlight, diff?.before)}${block("Output", page.outLabel, c.output, c.mark, diff?.after)}</div>
 <div class="result"><b class="${c.result.startsWith("Unsupported") || c.result.includes("did not") ? "keep" : ""}">${escape(c.result)}</b></div></div>`;
}
function demo(page) {
  const controls =
    page.cases.length > 1
      ? `<div class="controls" role="group" aria-label="Compare examples">${page.cases.map((c, i) => `<button type="button" data-choice="${i}" aria-pressed="${!i}">${escape(c.label)}</button>`).join("")}</div>`
      : "";
  return `<p class="intro">${page.prompt}</p>

 <section class="demo" ${page.demoId ? `id="${page.demoId}"` : ""} aria-label="${page.demo}">
 <div class="toolbar"><h2>${page.demo}</h2>${controls}</div>
 ${page.cases.map((c, i) => view(page, c, i)).join("")}</section>
 <div aria-live="polite">${page.cases.map((c, i) => `<p class="explain" data-outcome="${i}" ${i !== 0 ? "hidden" : ""}>${c.why}</p>`).join("")}</div>`;
}
const galaxy = `<figure class="galaxy">
 <div class="simulation-choice controls" role="group" aria-label="Select simulation code"><button type="button" data-simulation="0" aria-pressed="false">Original</button><button type="button" data-simulation="1" aria-pressed="true">With Hylo</button></div>
 <canvas id="galaxy" width="900" height="468" aria-label="20,000 particles orbit a common center. Move the step slider to advance time.">Particle simulation</canvas>
 <figcaption><p>20,000 particles in a live CPU simulation</p><div class="playline"><button type="button" id="play">Replay</button>
 <input aria-label="Simulation step" id="tick" type="range" min="0" max="140" value="140"><span>Step <span id="step">140</span></span></div>
 <div class="metrics"><div>Direction object constructions<strong id="objects">0</strong></div><div>Position checksum<strong id="checksum">-1434.254</strong></div></div></figcaption></figure>`;
const logo = `<svg width="31" height="31" viewBox="0 0 32 32" aria-hidden="true" fill="none"><path d="M4 3v26M28 3v26" stroke="#58dfcc" stroke-width="4"/><path d="M4 8l12 8 12-8M4 24l12-8 12 8" stroke="#bb89ff" stroke-width="3.5"/></svg>`;
function vectorComparison() {
  const { original, hylo, reduction, speedup, environment } = performance;
  return `<figure class="vector-comparison">
    <figcaption class="chart-heading">Vector arithmetic in Node</figcaption>
    <div class="allocation-result"><strong>${performance.objectConstructions.toLocaleString("en-US")}</strong><span>temporary vector constructions removed per execution</span></div>
    <div class="chart-result compact"><strong>${reduction}%</strong><span>less execution time</span></div>
    <div class="bar-label"><span>Original JavaScript</span><strong>${original.toFixed(2)} ms</strong></div>
    <div class="comparison-track"><div class="comparison-bar before" style="width:100%"></div></div>
    <div class="bar-label"><span>Hylo</span><strong>${hylo.toFixed(2)} ms</strong></div>
    <div class="comparison-track"><div class="comparison-bar after" style="width:${((100 * hylo) / original).toFixed(2)}%"></div></div>
    <div class="chart-note">${environment.cpu}, Node ${environment.node.slice(1)} · Median per execution</div>
    <a class="chart-link" href="${repo}/blob/HEAD/benchmarks/workloads/simd-vec4f/reference.json">${speedup.toFixed(2)}× speedup · All timing samples ↗</a>
    <div class="gc-results">
      <strong>${gcPerformance.collectionReduction}% fewer GC collections</strong>
      <span>${gcPerformance.originalCollections.toLocaleString("en-US")} to ${gcPerformance.hyloCollections.toLocaleString("en-US")} per eight executions with Node --jitless</span>
      <strong>${gcPerformance.pauseReduction}% less time in GC pauses</strong>
      <span>${gcPerformance.originalPause.toFixed(2)} ms to ${gcPerformance.hyloPause.toFixed(2)} ms over eight executions</span>
      <a class="chart-link" href="${repo}/blob/HEAD/${gcEvidencePath}">GC measurements ↗</a>
    </div>
  </figure>`;
}
const particleInvestigation = `<section class="investigation">
  <div class="body"><h2>Open investigation</h2><p>Hylo removes the temporary direction object from this 20,000-particle simulation. Both versions produce the same position at every step. The next question is how much that helps the frame budget. Our isolated Node and Hermes timing runs have yet to establish a repeatable speedup for this workload.</p>
  <p>Try both versions and profile the update on your engine. Share a timing distribution, allocation or garbage collection measurements, and any improvement you can reproduce in a <a href="${repo}/issues">Hylo issue</a>.</p>
  <p><a href="${repo}/blob/HEAD/scripts/research/scene.mjs">Reproduce the coordinate check</a> · <a href="${repo}/blob/HEAD/examples/three/sim.ts">Read the simulation</a></p></div>
  ${galaxy}
</section>`;
function hero(page) {
  if (page.id === "index") return overviewHero();
  if (page.id === "benchmarks") return benchmarkComparison();
  if (page.id === "plugins") return pluginHero();
  if (page.id === "bundler") return bundlerHero();
  if (page.id === "ubrowser") return ubrowserHero();
  if (page.id === "test262") return test262Hero();
  if (page.id === "native") return nativeHero();
  if (page.id === "shaders") return shaderHero();
  return page.id === "optimizer" ? vectorComparison() : "";
}
function catalogIndex(page) {
  if (!page.catalog) return "";
  const items = new Map([
    ["scalar-replacement", "Scalar replacement of local objects"],
    ...page.catalog.map((entry) => [entry.id, entry.title]),
  ]);
  return `<section class="catalog-index"><h2>Optimization features</h2>
  <p class="optimization-description">${1 + page.catalog.length + (page.additional?.length ?? 0)} checked examples. Each code comparison shows the actual emitted JavaScript.</p>
  <div class="feature-groups">${optimizerGroups.map((group) => `<div><h3>${escape(group.title)}</h3><ul>${group.ids.map((id) => `<li><a href="#${id}">${escape(items.get(id))}</a></li>`).join("")}</ul></div>`).join("")}</div>
  ${page.additional ? `<p><a href="#additional-patterns">Additional supported patterns (${page.additional.length})</a></p>` : ""}</section>`;
}
function researchIndex(page) {
  if (!page.research) return "";
  return `<section class="catalog-index"><h2>${escape(page.researchTitle ?? "Optimization features")}</h2>
  <ul>${page.research.map((entry) => `<li><a href="#${entry.id}">${escape(entry.title)}</a></li>`).join("")}</ul></section>`;
}
function researchCatalog(page) {
  if (!page.research) return "";
  const comparison =
    page.id === "shaders"
      ? `<section class="optimization-item"><h3>Separate expressions for comparison</h3>
    <div class="demo"><div class="pair">${block("Input", "TSL", shaderSeparateSource, /sin/)}${block("Output", "Emitted GLSL 450", shaderSeparateOutput, /sin/)}</div></div>
    <p class="explain">The same color calculation is explicitly constructed three times. This graph emits three sine and three multiply operations.</p></section>`
      : "";
  return `${comparison}<div class="optimization-list">${page.research
    .slice(1)
    .map(
      (entry) => `<section class="optimization-item" id="${entry.id}">
    <h2>${escape(entry.title)}</h2><p class="optimization-description">${escape(entry.description)}</p>
    <div class="demo"><div class="pair">${block("Input", entry.inLabel, entry.input, /^$/)}${block("Output", entry.outLabel, entry.output, /^$/)}</div>
    <div class="result"><b>${escape(entry.impact)}</b></div></div>
    <p class="explain">${escape(entry.detail)}</p>
    <p class="pass-link"><a href="${repo}/blob/HEAD/${entry.source}">${["native", "shaders"].includes(page.id) ? "Full input" : "Source"}</a> · <a href="${repo}/blob/HEAD/${entry.reference}">Evidence</a></p></section>`,
    )
    .join("")}</div>`;
}
function setup(page) {
  if (page.id !== "optimizer") return "";
  return `<section class="optimizer-setup"><h2>${escape(optimizerSetup.title)}</h2><p>${escape(optimizerSetup.description)}</p>
  <div class="step"><pre><code class="setup-code">${optimizerSetup.code.split("\n").map(paint).join("\n")}</code></pre><button type="button" aria-label="Copy Vite configuration">Copy</button></div>
  <p>${escape(optimizerSetup.followup)} <a href="${optimizerSetup.link}">${escape(optimizerSetup.linkLabel)} ↗</a>.</p></section>`;
}
function optimizationCard(e, heading = "h2") {
  const shader = e.id === "shader-eligibility";
  const diff = shader ? undefined : optimizerLineDiff(e.input, e.output);
  return `<section class="optimization-item" id="${e.id}">
    <${heading}>${escape(e.title)}</${heading}>
    <p class="optimization-description">${escape(e.description)}</p>
    <div class="demo">
      <div class="pair${shader ? "" : " code-diff"}">${block("Original", "TypeScript", e.input, /TSL|material|Fn/, diff?.before)}${block(shader ? "Analysis result" : "Output", shader ? "Eligibility decision" : "Emitted JavaScript (formatted)", e.output, /"status"|"reason"|"optimization"/, diff?.after)}</div>
      <div class="result"><b>${escape(e.impact)}</b><span>${escape(e.result)}</span></div>
    </div>
${e.id === "scratch-reuse" ? `<div class="reuse-result"><strong>${reusePerformance.collectionReduction}% fewer GC collections</strong><p>Node --jitless on ${reusePerformance.environment.cpu}. ${reusePerformance.original} to ${reusePerformance.hylo} GC collections, with median observed pause time ${reusePerformance.originalPause.toFixed(2)} ms to ${reusePerformance.hyloPause.toFixed(2)} ms across eight executions. <a href="${repo}/blob/HEAD/${reuseEvidencePath}">Measurements</a> · <a href="${repo}/blob/HEAD/scripts/research/reuse-gc-benchmark.mjs">Run the benchmark</a>.</p></div>` : ""}
    <p class="explain">${escape(e.condition)}</p>
    <p class="pass-link"><a href="${repo}/blob/HEAD/packages/core/src/passes/${e.pass}.ts">${e.pass}</a></p>
  </section>`;
}
const patternGroups = [
  ["scratch-elision", "Local objects and tuples"],
  ["shape-stabilization", "Object initialization"],
  ["inline", "Inlining and evaluation order"],
  ["loop-unroll", "Fixed-trip loops"],
  ["loop-bound-cache", "Loop bounds"],
  ["simplify", "Simplification"],
];
function catalog(page) {
  if (!page.catalog) return "";
  const additional = page.additional ?? [];
  const groups = patternGroups
    .map(([pass, title]) => ({
      id: "patterns-" + pass,
      title,
      examples: additional.filter((e) => e.pass === pass),
    }))
    .filter((group) => group.examples.length);
  return `<div class="optimization-list">${page.catalog.map((e) => optimizationCard(e)).join("")}
    <section id="additional-patterns" class="additional-patterns">
      <h2>Additional supported patterns</h2>
      <p class="optimization-description">The same passes handle these ${additional.length} additional program shapes, including field writes, effectful arguments and loop bounds. Each example runs the actual compiler and checks the result in Node.</p>
      <ul class="pattern-index">${groups.map((g) => `<li><a href="#${g.id}">${g.title}</a></li>`).join("")}</ul>
      ${groups.map((g) => `<section class="pattern-group" id="${g.id}"><h2>${g.title}</h2>${g.examples.map((e) => optimizationCard(e, "h3")).join("")}</section>`).join("")}
    </section></div>`;
}
function paths(page) {
  for (const [file] of page.links) if (!existsSync(file)) throw new Error("Missing source " + file);
  return page.links
    .map(([file, title]) => `<li><a href="${repo}/blob/HEAD/${file}">${title}</a></li>`)
    .join("");
}
function pageHTML(page, i) {
  const next = pages[(i + 1) % pages.length];
  const first = page.id === "index";
  const visual = hero(page);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${escape(page.intro)}">
<title>Hylo · ${escape(page.title)}</title>
<link rel="stylesheet" href="launch.css">
<script src="launch.js" defer></script>
${first ? '<script src="simulation.js" defer></script>' : ""}
</head>
<body><header><div class="wrap"><div class="mast">
 <a class="brand" href="index.html">${logo} Hylo<span>Compiler research</span></a>
 <div class="utility"><a href="#try">Quickstart</a><a href="${repo}/blob/HEAD/CONTRIBUTING.md">Contribute</a><a class="source" href="${repo}">GitHub ↗</a></div>
</div>
<nav aria-label="Products">${pages.map((item) => `<a href="${item.id}.html"${page === item ? ' aria-current="page"' : ""}>${item.nav}</a>`).join("")}</nav></div></header>
<main class="wrap"><article id="${page.id}">
<div class="lead${visual && page.id !== "bundler" ? "" : " single"}">
 <div><h1>${escape(page.title)}</h1><p>${page.intro}</p>
${first ? '<div class="lead-actions"><a href="optimizer.html">Explore the optimizer →</a><a href="plugins.html#try">Install the plugins</a></div>' : page.id === "optimizer" ? '<div class="lead-actions"><a href="plugins.html#try">Install the optimizer →</a><a href="#scalar-replacement">See emitted code</a></div>' : ""}</div>
${visual && page.id !== "bundler" ? `<div>${visual}</div>` : ""}
</div>
${page.id === "bundler" ? visual + bundlerRun() : ""}
${first ? overviewCatalog : ""}
${setup(page)}
${catalogIndex(page)}${page.research ? "\n" + researchIndex(page) : ""}
${demo(page)}${page.research ? "\n" + researchCatalog(page) : ""}
${catalog(page)}
<div class="body"><h2>${page.finding}</h2>${page.facts.map((p) => `<p>${p}</p>`).join("")}
<h2 id="try">${page.try}</h2><p>${page.requires}</p>
<div class="step" id="quickstart-command"><pre><code>${escape(page.cmd)}</code></pre><button type="button" aria-label="Copy command">Copy</button></div>
<details><summary>Explore the source</summary><ul>${paths(page)}</ul></details>
${page.investigation ? `<h2>Open investigation</h2><p>${page.investigation} <a href="${repo}/issues">Contribute an experiment or fix.</a></p>` : ""}</div>
</article>
${first ? particleInvestigation : ""}
<footer><span>Justin Walsh · <a href="${repo}/blob/HEAD/CITATION.cff">Cite Hylo</a></span><a href="${repo}/blob/HEAD/CONTRIBUTING.md">Contribute a test or fix ↗</a>
<a href="${next.id}.html">${next.nav} →</a></footer>
</main></body></html>\n`;
}
function emit(name, s) {
  const path = "docs/" + name;
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf8") !== s)
      throw new Error(path + " is stale. Run bun run docs:build.");
  } else writeFileSync(path, s);
}
pages.forEach((p, i) => emit(p.id + ".html", linkNames(pageHTML(p, i), p.id + ".html")));
emit(
  "simulation.js",
  "// Generated by scripts/research/build.mjs from examples/three/sim.ts\n(() => {\n" +
    simulation +
    "\n" +
    readFileSync("scripts/research/galaxy.js", "utf8") +
    "\n})();\n",
);
