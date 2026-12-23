import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
export function measureInterpreterGc({ variants, expected, invocation, workload, digests }) {
  const pairs = 3;
  const warmup = 2;
  const samples = 8;
  const results = { original: [], hylo: [] };
  const dir = mkdtempSync(join(tmpdir(), "hylo-vector-gc-"));

  try {
    for (const [key, code] of Object.entries(variants)) {
      writeFileSync(
        join(dir, key + ".mjs"),
        code +
          `
import { PerformanceObserver } from "node:perf_hooks";
const durations = [], gc = [];
let value;
function checked() {
  value = ${invocation};
  if (value !== ${expected}) throw Error("Vector result drift: " + value);
}
for (let i = 0; i < ${warmup}; i++) checked();
const observer = new PerformanceObserver(list => {
  for (const entry of list.getEntries()) gc.push({start: entry.startTime, duration: entry.duration});
});
observer.observe({entryTypes:["gc"]});
const start = performance.now();
for (let i = 0; i < ${samples}; i++) {
  const t = performance.now();
  checked();
  durations.push(performance.now() - t);
}
const end = performance.now();
// Allow the observer to receive entries from the timed interval.
await new Promise(resolve => setTimeout(resolve, 50));
observer.disconnect();
const events = gc.filter(g => g.start >= start && g.start < end);
console.log(JSON.stringify({value, durations, collectionCount:events.length,
  gcPauseMs:events.reduce((sum, event) => sum + event.duration, 0),
  maxPauseMs:Math.max(0, ...events.map(event => event.duration))}));
`,
      );
    }
    for (let pair = 0; pair < pairs; pair++) {
      for (const key of pair % 2 ? ["hylo", "original"] : ["original", "hylo"]) {
        const result = JSON.parse(
          execFileSync(process.execPath, ["--jitless", join(dir, key + ".mjs")], {
            encoding: "utf8",
            timeout: 60000,
          }),
        );
        assert.equal(result.value, expected);
        assert.equal(result.durations.length, samples);
        results[key].push(result);
      }
    }
    console.log(
      JSON.stringify(
        {
          workload,
          digests,
          environment: {
            cpu: cpus()[0]?.model ?? "unknown",
            platform: platform(),
            release: release(),
            arch: arch(),
            node: process.version,
            v8: process.versions.v8,
          },
          method: { pairs, warmup, samples, nodeFlags: ["--jitless"] },
          runs: results,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
