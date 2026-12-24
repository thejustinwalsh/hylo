// M12 — wrapper/passthrough node lowerings, end to end.
//
// For each node type registered in lower-wrappers.ts:
//   1. Build a TSL graph that exercises it.
//   2. materialize → captureIr → composeFragment → serializeSpirvText.
//   3. Assert the SPIR-V magic word.
//   4. Round-trip through spirv-cross (--version 450 --no-es) and assert "void main".
//
// Node-by-node coverage:
//   BypassNode     — bypass(vec3, float): returns the vec3 value, ignores the float call.
//   IsolateNode    — cache(vec3): the deprecated cache() helper creates IsolateNode; wraps vec3.
//   DebugNode      — debug(vec3): wraps vec3 with a build-time console.log side-effect.
//   ParameterNode  — parameter('vec3', 'p'): refused, because no call binds it.
//   BitcastNode    — floatBitsToInt(float): refused, because an f32 cannot carry integer bits.
//
// IsolateNode note: `isolate` is not a direct export of three.tsl.js r184; we use the
// deprecated `cache()` alias which still produces IsolateNode instances at runtime.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-wrappers.test.ts

// Registration side-effect MUST precede any compose call.
import "./lower-wrappers.ts";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { materialize } from "./materialize.ts";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { UnsupportedShader } from "./lower.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

const {
  vec3,
  vec4,
  float,
  bypass,
  cache,
  debug,
  parameter,
  floatBitsToInt,
} = TSL as unknown as {
  vec3: (...args: unknown[]) => unknown;
  vec4: (...args: unknown[]) => unknown;
  float: (v: number) => unknown;
  bypass: ((output: unknown, call: unknown) => unknown) | undefined;
  cache: ((node: unknown) => unknown) | undefined;
  debug: ((node: unknown) => unknown) | undefined;
  parameter: ((type: string, name?: string) => unknown) | undefined;
  floatBitsToInt: ((value: unknown) => unknown) | undefined;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

function compileGraph(root: unknown): { spv: Uint8Array; module: string } {
  const ir = captureIr(materialize(root as never));
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  return { spv, module };
}

function assertMagic(label: string, spv: Uint8Array): void {
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`,
  );
}

function roundTripGlsl(spv: Uint8Array): string {
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lwrap-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    return execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], {
      encoding: "utf8",
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

let passed = 0;
let skipped = 0;

// ---------------------------------------------------------------------------
// Test 1 — BypassNode
//
//   bypass(outputNode, callNode): three.js returns the output value and evaluates
//   the call for its side-effect. In the AOT lane we forward the output (operand 0).
//
//   Graph: bypass(vec3(0.2, 0.4, 0.6), float(0.5)) → the vec3 should survive to output.
//   We wrap it in a vec4 so the fragment shader has a concrete color output.
// ---------------------------------------------------------------------------
if (!bypass) {
  console.log("  SKIP: BypassNode — TSL.bypass not exported in this build");
  skipped++;
} else {
  const v = vec3(0.2, 0.4, 0.6);
  const f = float(0.5);
  // bypass returns the vec3; wrap it: vec4(bypass_result.r, .g, .b, 1)
  const bypassed = bypass(v, f) as { x: unknown; y: unknown; z: unknown };
  const root = vec4(bypassed.x, bypassed.y, bypassed.z, float(1));
  const { spv } = compileGraph(root);

  assertMagic("BypassNode", spv);
  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "BypassNode: round-trip GLSL has entry point");
  }
  console.log("  PASS: BypassNode (operand 0 = outputNode forwarded; operand 1 = callNode discarded)");
  passed++;
}

// ---------------------------------------------------------------------------
// Test 2 — IsolateNode (via deprecated cache() helper, which creates IsolateNode)
//
//   IsolateNode wraps a node in a fresh cache scope; the value is unchanged.
//   cache() is the only available TSL builder for IsolateNode in r184.
// ---------------------------------------------------------------------------
if (!cache) {
  console.log("  SKIP: IsolateNode — TSL.cache not exported in this build");
  skipped++;
} else {
  const v = vec3(0.1, 0.5, 0.9);
  const isolated = cache(v) as { x: unknown; y: unknown; z: unknown };
  const root = vec4(isolated.x, isolated.y, isolated.z, float(1));
  const { spv } = compileGraph(root);

  assertMagic("IsolateNode", spv);
  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "IsolateNode: round-trip GLSL has entry point");
  }
  console.log("  PASS: IsolateNode (via cache(); operand 0 forwarded)");
  passed++;
}

// ---------------------------------------------------------------------------
// Test 3 — DebugNode
//
//   debug(node) wraps a node and logs its GLSL snippet during build. In our
//   AOT lane the logging is a no-op; the value is the wrapped node's value.
//
//   Note: debug() calls .toStack() internally, which may inject a StackNode
//   wrapper above the DebugNode. The StackNode is already in REGISTRY as a
//   passthrough, so the composed graph handles both levels transparently.
// ---------------------------------------------------------------------------
if (!debug) {
  console.log("  SKIP: DebugNode — TSL.debug not exported in this build");
  skipped++;
} else {
  const v = vec3(0.3, 0.6, 0.9);
  // Suppress the console.log that debug() fires during build by temporarily
  // redirecting console.log (it fires in DebugNode.generate, not in our lowering).
  const origLog = console.log;
  console.log = () => {};
  let root: unknown;
  try {
    const dbgNode = debug(v) as { x: unknown; y: unknown; z: unknown };
    root = vec4(dbgNode.x, dbgNode.y, dbgNode.z, float(1));
  } finally {
    console.log = origLog;
  }
  const { spv } = compileGraph(root);

  assertMagic("DebugNode", spv);
  if (hasSpirvCross) {
    const glsl = roundTripGlsl(spv);
    assert.match(glsl, /void main/, "DebugNode: round-trip GLSL has entry point");
  }
  console.log("  PASS: DebugNode (operand 0 forwarded; build-time logging suppressed)");
  passed++;
}

// ---------------------------------------------------------------------------
// Test 4 — ParameterNode is refused
//
//   parameter('vec3', 'p') has no value in a captured graph. The emitter must
//   refuse it. It used to emit a zero vector.
// ---------------------------------------------------------------------------
if (!parameter) {
  console.log("  SKIP: ParameterNode — TSL.parameter not exported in this build");
  skipped++;
} else {
  const param = parameter("vec3", "p") as { x: unknown; y: unknown; z: unknown };
  const root = vec4(param.x, param.y, param.z, float(1));
  assert.throws(() => compileGraph(root), UnsupportedShader, "ParameterNode is refused");
  console.log("  PASS: ParameterNode (refused: no call binds it)");
  passed++;
}

// ---------------------------------------------------------------------------
// Test 5 — BitcastNode is refused
//
//   floatBitsToInt(0.5) is 1056964608. The emitter has only f32 values and
//   used to forward 0.5. It must refuse, and the message names the cast.
// ---------------------------------------------------------------------------
if (!floatBitsToInt) {
  console.log("  SKIP: BitcastNode — TSL.floatBitsToInt not exported in this build");
  skipped++;
} else {
  const root = vec4(floatBitsToInt(float(0.5)), float(0), float(0), float(1));
  assert.throws(
    () => compileGraph(root),
    (error) => error instanceof UnsupportedShader && /float to int/.test(error.message),
    "BitcastNode is refused",
  );
  console.log("  PASS: BitcastNode (refused: an f32 cannot carry integer bits)");
  passed++;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const cross = hasSpirvCross
  ? "— all round-trip through spirv-cross"
  : "— SPIR-V binary only (spirv-cross absent)";
console.log(
  `\nM12 lower-wrappers PASS: ${passed} passed, ${skipped} skipped ${cross}`,
);
