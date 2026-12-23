// Per-node differential for the harvested scalar ops, and matrix flip. For each
// scalar op in node-ops.json: emit a fragment (emit-node.ts) -> serialize via the
// C-ABI shim -> SPIRV-Cross back to GLSL -> assert the op's GLSL token survived.
// Passing nodes update coverage.json unless --dry is set.
//
//   bun verify-coverage.ts          # verify + flip, write coverage.json
//   bun verify-coverage.ts --dry    # report only, do not write
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPS, type OpEntry, emitNodeFragment } from "./emit-node.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");

/** The GLSL token spirv-cross should emit for this op (best-effort; null = skip token check). */
function expectedToken(tsl: string, op: string): string | null {
  if (op === "spirv.Dot") return "dot(";
  if (op === "spirv.FMod") return "mod(";
  const arith: Record<string, string> = { add: "+", sub: "-", mul: "*", div: "/" };
  if (arith[tsl]) return arith[tsl]!;
  if (op.startsWith("spirv.GL.")) {
    const n = op.slice("spirv.GL.".length);
    const map: Record<string, string> = {
      FAbs: "abs", FSign: "sign", FClamp: "clamp", FMix: "mix", FMin: "min", FMax: "max",
      InverseSqrt: "inversesqrt", Atan2: "atan", Atan: "atan", SmoothStep: "smoothstep", FaceForward: "faceforward",
    };
    return (map[n] ?? n.toLowerCase()) + "(";
  }
  return null;
}

function verifyOne(tmp: string, tsl: string, entry: OpEntry): { ok: boolean; detail: string } {
  const text = emitNodeFragment(entry);
  if (!text) return { ok: false, detail: `unsupported shape ${entry.shape}` };
  let spv: Uint8Array;
  try {
    spv = serializeSpirvText(text);
  } catch (e) {
    return { ok: false, detail: `serialize: ${(e as Error).message.split("\n")[0]}` };
  }
  if (spv.length < 4 || new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) !== 0x07230203) {
    return { ok: false, detail: "invalid SPIR-V magic" };
  }
  const spvPath = join(tmp, `${tsl}.spv`);
  writeFileSync(spvPath, spv);
  let glsl: string;
  try {
    glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
  } catch (e) {
    return { ok: false, detail: `spirv-cross: ${(e as Error).message.split("\n")[0]}` };
  }
  if (!glsl.includes("void main") || !/fragColor|_out|o_/.test(glsl)) {
    return { ok: false, detail: "round-trip GLSL has no fragment output" };
  }
  const token = expectedToken(tsl, entry.op);
  if (token && !glsl.includes(token)) {
    return { ok: false, detail: `round-trip GLSL missing token ${JSON.stringify(token)}` };
  }
  return { ok: true, detail: token ? `valid SPIR-V; GLSL has ${token}` : "valid SPIR-V; round-trips" };
}

const SELF_TEST = "native/shader/coverage/verify-coverage.ts";

function main(): void {
  const matrixPath = join(here, "coverage.json");
  const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
    entries: { name: string; status: string; test?: string; reason?: string }[];
    [k: string]: unknown;
  };
  // Skip nodes another test already owns (e.g. mix, verified by M2's full-shader
  // differential) — their canonical verification isn't this synthetic per-node probe.
  const ownedElsewhere = new Set(
    matrix.entries.filter((e) => e.status === "verified" && e.test && e.test !== SELF_TEST).map((e) => e.name),
  );
  const tmp = mkdtempSync(join(tmpdir(), "hylo-verify-"));
  const passed: string[] = [];
  const failed: { tsl: string; detail: string }[] = [];
  try {
    for (const [tsl, entry] of Object.entries(OPS)) {
      if (ownedElsewhere.has(tsl)) continue;
      const r = verifyOne(tmp, tsl, entry);
      if (r.ok) passed.push(tsl);
      else failed.push({ tsl, detail: r.detail });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const passedSet = new Set(passed);
  for (const e of matrix.entries) {
    if (passedSet.has(e.name) && e.status !== "verified") {
      e.status = "verified";
      e.test = "native/shader/coverage/verify-coverage.ts";
      delete e.reason;
    }
  }
  const verified = matrix.entries.filter((e) => e.status === "verified").length;
  const blocked = matrix.entries.filter((e) => e.status === "blocked").length;
  const unmapped = matrix.entries.filter((e) => e.status === "unmapped").length;
  Object.assign(matrix, { verified, blocked, unmapped });

  console.log(`scalar verify: ${passed.length} passed, ${failed.length} failed`);
  if (failed.length) for (const f of failed) console.log(`  FAIL ${f.tsl}: ${f.detail}`);
  console.log(`matrix: ${verified} verified, ${blocked} blocked, ${unmapped} unmapped (of ${matrix.entries.length})`);

  if (!dry) {
    writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
    console.log("coverage.json updated");
  }
  if (failed.length) process.exit(1);
}

main();
