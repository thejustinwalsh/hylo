// After native-evidence.ts has run every case, extract the code displayed on the site.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const root = ".reports/native-research";
const ids = [
  "rng",
  "stream",
  "arena",
  "scalar",
  "simd",
  "integer",
  "guard",
  "parallel",
  "generic",
  "constant",
  "typed",
  "dense",
  "containers",
  "steering",
];
const read = (path) => readFileSync(path, "utf8");
const results = Object.fromEntries(
  ids.map((id) => [id, JSON.parse(read(`${root}/${id}-result.json`))]),
);
const llvm = (id) => read(`${root}/${id}.ll`);
const fn = (id, name) => {
  const match = llvm(id).match(new RegExp(`^define [^\\n]*@${name}\\([^\\n]*\\n[\\s\\S]*?^}`, "m"));
  assert.ok(match, id + ": " + name);
  return match[0];
};
const clean = (s) =>
  s.replace(/, !dbg !\d+| !dbg !\d+|, !tbaa !\d+|, !llvm.access.group !\d+/g, "");
const lines = (s, ...patterns) =>
  patterns
    .map((pattern) => {
      const line = s.split("\n").find((line) => pattern.test(line));
      assert.ok(line, String(pattern));
      return clean(line);
    })
    .join("\n");
const source = (id) => read(results[id].source);
const part = (id, start, end) => {
  const s = source(id);
  const from = s.indexOf(start);
  const to = s.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return s.slice(from, to).trimEnd();
};
const arena = fn("arena", "runArenaChurn");
const scalar = fn("scalar", "energy");
assert.doesNotMatch(scalar, /record_alloc|@hylo_dyn_|@hylo_native_arena|alloca/);
const simd = fn("simd", "hylo_entry");
const guard = fn("guard", "hylo_entry");
const fastBody = guard.split("\nwhile.body:")[1].split("\n\ndyn.tonumber")[0];
assert.doesNotMatch(fastBody.split("\n\n")[0], /@hylo_to_number/);
const stream = fn("stream", "step");
assert.match(stream, /vector.body:/);
assert.match(stream, /!llvm.access.group/);
const dense = fn("dense", "hylo_entry");
const containers = fn("containers", "hylo_entry");
assert.doesNotMatch(dense, /static_store_extends_length|store_element_is_value_array|@hylo_dyn_/);
assert.doesNotMatch(
  containers,
  /map_has_present|map_has_empty_deleted|map_reinsert_order_next|map_set_selected_order/,
);
const allocationDeclarations = (id) =>
  JSON.parse(read(`${root}/${id}.json`))
    .entry.statements.filter(
      (stmt) => stmt.op === "let" && ["array", "map", "set"].includes(stmt.value.op),
    )
    .map(({ op, name, value }) => ({ op, name, value }));
const parts = {
  rng: {
    input: part("rng", "    let s0 =", "    switch (lane"),
    output: lines(
      fn("rng", "hylo_entry"),
      /%rng_sum = add i64/,
      /%rng_result_rot111 = .*@llvm.fshl.i64/,
      /%rng_result = add i64/,
      /%rng_s35522466 = xor i64/,
      /%rng_s11444 = shl i64/,
    ),
  },
  stream: {
    input: part("stream", "function step(", "/** Integer checksum"),
    output: clean(
      stream.slice(stream.indexOf("vector.body:"), stream.indexOf("middle.block:")).trim(),
    ),
  },
  arena: {
    input: part("arena", "export function runArenaChurn()", "/** Integer checksum"),
    output: lines(
      arena,
      /%frame_arena_save = load i64/,
      /%native_arena_next_offset = add i64/,
      /%array_alloc = getelementptr/,
      /store i64 %native_arena_next_offset,/,
      /store i64 %frame_arena_save,/,
    ),
  },
  scalar: {
    input: part("scalar", "function energy", "export function main"),
    output: clean(scalar),
  },
  simd: {
    input: part("simd", "      const c: vec4f", "      acc = acc"),
    output: lines(
      simd,
      /%simd_vadd.i = fadd <4 x float>/,
      /%simd_vmul.i = fmul <4 x float>/,
      /%simd_field.i = extractelement/,
    ),
  },
  integer: {
    input: part("integer", "function next", "export function main"),
    output: clean(fn("integer", "next")),
  },
  guard: {
    input: source("guard").trim(),
    output: lines(
      guard,
      /%dyn_typeof_result = call/,
      /%hylo_strict_eq_call = call/,
      /br i1 %cond, label %while.condition11.preheader, label %if.then/,
      /^while.body:/,
      /%addtmp = fadd double %dyn_to_number_result/,
      /%addtmp.1 = fadd/,
      /%addtmp.7 = fadd/,
    ),
  },
  parallel: {
    input: part("parallel", "function step(cells", "/** Run the full simulation"),
    output: lines(
      fn("parallel", "step"),
      /%chunk.serial_path = icmp/,
      /br i1 %chunk.serial_path/,
      /^chunk.dispatch.serial:/,
      /%chunk.serial_call = call/,
      /^chunk.dispatch.parallel:/,
      /call void @hylo_parallel_dispatch/,
    ),
  },
  worker: {
    input: part("parallel", "    const tmp =", "    // Compute-bound"),
    output: lines(
      fn("parallel", "hylo_parallel_chunk_step-1"),
      /%worker_arena_base = tail call/,
      /%worker_arena_offset_cell = tail call/,
      /store i64 0, ptr %worker_arena_offset_cell/,
    ),
  },
  generic: {
    input: source("generic").trim(),
    output: clean(fn("generic", "count__hylo_g0") + "\n\n" + fn("generic", "count__hylo_g1")),
  },
  constant: { input: source("constant").trim(), output: clean(fn("constant", "hylo_entry")) },
  dense: {
    input: source("dense").trim(),
    output: lines(
      dense,
      /%native_arena_next_offset = add i64/,
      /store <2 x double>/,
      /%i.serial_iv.036 = phi i64/,
      /%0 = getelementptr double/,
      /%static_store_no_length_element_slot = getelementptr/,
      /store double %multmp, ptr %static_store_no_length_element_slot/,
      /%iv_next = add i64/,
      /%static_array_element_value = load double/,
    ),
  },
  containers: {
    input: source("containers").trim(),
    output: JSON.stringify(allocationDeclarations("containers"), null, 2),
  },
  "container-lookup": {
    input: part("containers", "  let sum = 0;", "  return sum;"),
    output: lines(
      containers,
      /%map_has_used = load double/,
      /%map_has_empty = fcmp/,
      /%map_has_key = load double/,
      /%map_has_eq = fcmp/,
      /%map_has_bool = phi/,
    ),
  },
  steering: {
    input: part("steering", "function steering", "export function main"),
    output: clean(fn("steering", "steering")),
  },
  typed: {
    input: source("typed").trim(),
    output: lines(
      fn("typed", "hylo_entry"),
      /%array_literal_alloc = getelementptr inbounds double/,
      /%0 = getelementptr double, ptr %handle_ptr,/,
      /%1 = getelementptr double, ptr %handle_ptr,/,
    ),
  },
};
const data = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  environment: {
    cpu: cpus()[0].model,
    node: execFileSync("node", ["--version"], { encoding: "utf8" }).trim(),
    llvm: execFileSync(join(process.env.LLVM_SYS_221_PREFIX, "bin/llvm-config"), ["--version"], {
      encoding: "utf8",
    }).trim(),
    zig: execFileSync("zig", ["version"], { encoding: "utf8" }).trim(),
  },
  method:
    "Five trials per timed workload; Node warmup and timed repeated entry, native end-to-end process time divided by repeated entry count; native build diagnostics off. LLVM excerpts use diagnostic-enabled IR with debug annotations omitted.",
  results,
  parts,
};
writeFileSync(
  "benchmarks/workloads/native-research/reference.json",
  JSON.stringify(data, null, 2) + "\n",
);
