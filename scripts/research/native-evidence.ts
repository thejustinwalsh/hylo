// Reproduce the native research examples on LLVM 22 / Zig 0.15.
// Run through scripts/native-toolchain.sh after building hylo-p2.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { lowerEntry } from "../../packages/cli/src/native";
const root = resolve("benchmarks/workloads/native-research");
const out = resolve(".reports/native-research");
mkdirSync(out, { recursive: true });
const compiler = resolve("native/target/debug/hylo-p2");
const cases = [
  ["arena", "runArenaChurnChecksum", 200],
  ["stream", "runSaxpyStreamChecksum", 120],
  ["rng", "main", 120],
  ["scalar", "main", 0],
  ["guard", "main", 0],
  ["integer", "main", 0],
  ["constant", "main", 0],
  ["parallel", "runArenaParallelChecksum", 0],
  ["generic", "main", 0],
  ["typed", "main", 0],
  ["dense", "main", 0],
  ["containers", "main", 0],
  ["steering", "main", 0],
  ["../simd-vec4f/sim", "runSimdVec4fChecksum", 0],
] as const;
for (const [file, name, repeat] of cases) {
  const source = join(root, file + ".ts");
  const id = file.includes("/") ? "simd" : file;
  if (process.argv.length > 2 && !process.argv.slice(2).includes(id)) continue;
  const expected = Number(
    execFileSync(
      "node",
      [
        "--input-type=module",
        "-e",
        "const f = (await import(process.argv[1]))[process.argv[2]]; console.log(f());",
        source,
        name,
      ],
      { encoding: "utf8", timeout: 45_000 },
    ).trim(),
  );
  if (!Number.isSafeInteger(expected)) throw new Error(id + " expected safe integer");
  const json = join(out, id + ".json");
  const program = lowerEntry({ source, name, expected, out });
  writeFileSync(json, JSON.stringify(program, null, 2));
  const llvm = execFileSync(compiler, ["p1-inkwell-ir", json], {
    encoding: "utf8",
    maxBuffer: 16 << 20,
  });
  writeFileSync(join(out, id + ".ll"), llvm);
  const binary = execFileSync(
    compiler,
    ["p1-inkwell-build", json, out, "--native-diagnostics", "off"],
    { encoding: "utf8", timeout: 120_000 },
  ).trim();
  const actual = Number(execFileSync(binary, { encoding: "utf8", timeout: 45_000 }).trim());
  if (expected !== actual) throw new Error(id + " mismatch: " + expected + " vs " + actual);
  const results = [];
  for (let trial = 0; trial < (repeat ? 5 : 0); trial++) {
    // Node gets a warmup, and the native process repeats the same entry; record
    // native end-to-end process cost divided by the repeat count.
    const js = execFileSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `const f = (await import(process.argv[1]))[process.argv[2]]; const n = +process.argv[3]; for (let i=0;i<n;i++) f(); let result; const t = performance.now(); for(let i=0;i<n;i++) result=f(); console.log(JSON.stringify({result, ms:(performance.now()-t)/n}));`,
        source,
        name,
        String(repeat),
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    const node = JSON.parse(js) as { result: number; ms: number };
    const start = performance.now();
    const native = Number(
      execFileSync(binary, {
        env: { ...process.env, HYLO_NATIVE_REPEAT: String(repeat) },
        encoding: "utf8",
        timeout: 60_000,
      }).trim(),
    );
    if (node.result !== expected || native !== expected)
      throw new Error(id + " timed checksum mismatch");
    results.push({ nodeMs: node.ms, nativeMs: (performance.now() - start) / repeat });
  }
  const threads =
    id === "parallel"
      ? [1, 2, 4].map((n) => {
          const value = Number(
            execFileSync(binary, {
              env: { ...process.env, HYLO_PARALLEL_THREADS: String(n) },
              encoding: "utf8",
              timeout: 45_000,
            }).trim(),
          );
          if (value !== expected) throw new Error("parallel checksum mismatch");
          return { threads: n, result: value };
        })
      : [];
  const record = {
    id,
    threads,
    source: source.replace(resolve(".") + "/", ""),
    expected,
    actual,
    repeat,
    results,
  };
  writeFileSync(join(out, id + "-result.json"), JSON.stringify(record, null, 2));
  console.log(JSON.stringify(record));
}
