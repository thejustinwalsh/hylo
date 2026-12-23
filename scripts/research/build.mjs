// Run from the repository root. Rebuild the static site using the checked-out compiler.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pages } from "./pages.mjs";
import { performance, gcPerformance, gcEvidencePath } from "./vector-evidence.mjs";
import { simulation } from "./scene.mjs";
import { reusePerformance, reuseEvidencePath } from "./reuse-evidence.mjs";
import { shaderPreview } from "./figures.mjs";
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
function block(title, kind, source, mark) {
  const lines = source
    .trimEnd()
    .split("\n")
    .map((line) => `<span class="line${mark.test(line) ? " diff" : ""}">${paint(line)}</span>`)
    .join("");
  return `<div><div class="bar"><strong>${title}</strong>${kind}</div><pre tabindex="0" aria-label="${kind}"><code>${lines}</code></pre></div>`;
}
function view(page, c, i) {
  return `<div data-example="${i}" ${i !== 0 ? "hidden" : ""}>
 <div class="pair">${block(page.id === "optimizer" ? "Before" : "Input", page.inLabel, c.input, c.highlight)}${block(page.id === "optimizer" ? "After" : "Output", page.outLabel, c.output, c.mark)}</div>
 <div class="result"><b class="${c.result.startsWith("Unsupported") || c.result.includes("did not") ? "keep" : ""}">${escape(c.result)}</b></div></div>`;
}
function demo(page) {
  const controls =
    page.cases.length > 1
      ? `<div class="controls" role="group" aria-label="Compare examples">${page.cases.map((c, i) => `<button type="button" data-choice="${i}" aria-pressed="${!i}">${escape(c.label)}</button>`).join("")}</div>`
      : "";
  return `<p class="intro">${page.prompt}</p>
${page.id === "shaders" ? shaderPreview() : ""}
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
  return ["index", "optimizer", "benchmarks"].includes(page.id) ? vectorComparison() : "";
}
function catalogIndex(page) {
  if (!page.catalog) return "";
  const items = [
    { id: "scalar-replacement", title: "Scalar replacement of local objects" },
    ...page.catalog,
    ...(page.additional
      ? [
          {
            id: "additional-patterns",
            title: `Additional supported patterns (${page.additional.length})`,
          },
        ]
      : []),
  ];
  return `<section class="catalog-index"><h2>Optimization features</h2><p class="optimization-description">${1 + page.catalog.length + (page.additional?.length ?? 0)} checked code examples across the nine passes. Allocation elimination and reuse come first.</p><ul>${items.map((e) => `<li><a href="#${e.id}">${escape(e.title)}</a></li>`).join("")}</ul></section>`;
}
function optimizationCard(e, heading = "h2") {
  return `<section class="optimization-item" id="${e.id}">
    <${heading}>${escape(e.title)}</${heading}>
    <p class="optimization-description">${escape(e.description)}</p>
    <div class="demo">
      <div class="pair">${block("Before", "TypeScript", e.input, /$^/)}${block(e.id === "shader-eligibility" ? "Analysis result" : "After", e.id === "shader-eligibility" ? "Eligibility decision" : "Emitted JavaScript (formatted)", e.output, /$^/)}</div>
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
const jobs = [
  [
    "optimizer",
    "TypeScript optimizer",
    "Remove unnecessary computation and temporary objects from JS.",
  ],
  ["plugins", "Bundler plugins", "Run compiler passes through Bun, Vite or Rollup."],
  ["shaders", "Shader compiler", "Compile three.js materials into GPU programs before runtime."],
  ["native", "Native compiler", "Compile TypeScript through LLVM and link the Zig runtime."],
  ["ubrowser", "μBrowser", "Host browser-style input and animations in your application."],
  ["test262", "Test262 analysis", "Group language test cases and analyze failure reports."],
  [
    "benchmarks",
    "Benchmarks",
    "Measure compiler performance against reproducible reference results.",
  ],
];
function paths(page) {
  for (const [file] of page.links) if (!existsSync(file)) throw new Error("Missing source " + file);
  return page.links
    .map(([file, title]) => `<li><a href="${repo}/blob/HEAD/${file}">${title}</a></li>`)
    .join("");
}
const explore = `<section class="more"><h2>Products and research tools</h2>${jobs.map(([slug, goal, desc]) => `<a href="${slug}.html"><b>${goal}</b><span>${desc}</span><span aria-hidden="true">→</span></a>`).join("")}</section>`;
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
<title>Hylo · ${first ? "Experimental TypeScript compiler" : page.nav}</title>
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
<div class="lead${visual ? "" : " single"}">
 <div><h1>${escape(page.title)}</h1><p>${page.intro}</p></div>
${visual ? `<div>${visual}</div>` : ""}
</div>
${catalogIndex(page)}
${demo(page)}
${catalog(page)}
<div class="body"><h2>${page.finding}</h2>${page.facts.map((p) => `<p>${p}</p>`).join("")}
<h2 id="try">${page.try}</h2><p>${page.requires}</p>
<div class="step"><pre><code>${escape(page.cmd)}</code></pre><button type="button" aria-label="Copy command">Copy</button></div>
<details><summary>Explore the source</summary><ul>${paths(page)}</ul></details>
${page.investigation ? `<h2>Open investigation</h2><p>${page.investigation} <a href="${repo}/issues">Contribute an experiment or fix.</a></p>` : ""}</div>
</article>
${first ? explore + particleInvestigation : ""}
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
pages.forEach((p, i) => emit(p.id + ".html", pageHTML(p, i)));
emit(
  "simulation.js",
  "// Generated by scripts/research/build.mjs from examples/three/sim.ts\n(() => {\n" +
    simulation +
    "\n" +
    readFileSync("scripts/research/galaxy.js", "utf8") +
    "\n})();\n",
);
