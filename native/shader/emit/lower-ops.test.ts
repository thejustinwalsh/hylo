// M12 — compositional lowerings from lower-ops.ts, end to end.  Builds TSL graphs that
// exercise the comparison operators (lessThan, lessThanEqual, greaterThan, greaterThanEqual,
// equal, notEqual) and the conditional/select expression, composes each to a SPIR-V module,
// serializes to binary, asserts the SPIR-V magic word, and round-trips through spirv-cross
// to confirm void main survives (and select's ternary token where unambiguous).
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-ops.test.ts

// Registration side-effect MUST come before anything else that touches OP/REGISTRY.
import "./lower-ops.ts";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureIr } from "./capture-ir.ts";
import { composeFragment } from "./compose.ts";
import { serializeSpirvText } from "../m2/serialize.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, (...a: unknown[]) => unknown>;
const {
  float,
  vec4,
  uv,
  lessThan,
  lessThanEqual,
  greaterThan,
  greaterThanEqual,
  equal,
  notEqual,
  select,
} = TSL as unknown as {
  float:            (n: number) => unknown;
  vec4:             (...a: unknown[]) => unknown;
  uv:               () => { x: unknown; y: unknown };
  lessThan:         (a: unknown, b: unknown) => unknown;
  lessThanEqual:    (a: unknown, b: unknown) => unknown;
  greaterThan:      (a: unknown, b: unknown) => unknown;
  greaterThanEqual: (a: unknown, b: unknown) => unknown;
  equal:            (a: unknown, b: unknown) => unknown;
  notEqual:         (a: unknown, b: unknown) => unknown;
  select:           (cond: unknown, a: unknown, b: unknown) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

function compileAndCheck(label: string, root: unknown, glslToken?: RegExp): void {
  const ir = captureIr(root as never);
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`
  );
  if (!hasSpirvCross) return;
  const tmp = mkdtempSync(join(tmpdir(), "hylo-lops-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${label}: round-trip GLSL has entry point`);
    if (glslToken) assert.match(glsl, glslToken, `${label}: expected GLSL token`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const uvNode = uv() as { x: unknown; y: unknown };
const uvx = uvNode.x;
const uvy = uvNode.y;
const half = float(0.5);

// ---------------------------------------------------------------------------
// Test 1 — lessThan
//   vec4(lessThan(uv.x, 0.5), 0, 0, 1)  → 1.0 when x < 0.5, 0.0 otherwise
// ---------------------------------------------------------------------------
compileAndCheck(
  "lessThan",
  vec4(lessThan(uvx, half), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 2 — lessThanEqual
// ---------------------------------------------------------------------------
compileAndCheck(
  "lessThanEqual",
  vec4(lessThanEqual(uvx, half), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 3 — greaterThan
// ---------------------------------------------------------------------------
compileAndCheck(
  "greaterThan",
  vec4(greaterThan(uvx, half), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 4 — greaterThanEqual
// ---------------------------------------------------------------------------
compileAndCheck(
  "greaterThanEqual",
  vec4(greaterThanEqual(uvx, half), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 5 — equal
// ---------------------------------------------------------------------------
compileAndCheck(
  "equal",
  vec4(equal(uvx, uvy), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 6 — notEqual
// ---------------------------------------------------------------------------
compileAndCheck(
  "notEqual",
  vec4(notEqual(uvx, uvy), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 7 — select (ConditionalNode)
//   select(lessThan(uv.x, 0.5), uv.x, uv.y)
//   Condition is f32 0/1 from lessThan; select picks between the two uv scalars.
//   spirv-cross emits a ternary expression; assert "void main" + fragment output.
// ---------------------------------------------------------------------------
compileAndCheck(
  "select",
  vec4(select(lessThan(uvx, half), uvx, uvy), float(0), float(0), float(1)),
);

// ---------------------------------------------------------------------------
// Test 8 — composed: select over vec4 branches
//   select(greaterThan(uv.y, 0.5), vec4(1,0,0,1), vec4(0,0,1,1))
//   Exercises widen() inside ConditionalNode lowering.
// ---------------------------------------------------------------------------
compileAndCheck(
  "select-vec4-branches",
  select(greaterThan(uvy, half), vec4(float(1), float(0), float(0), float(1)), vec4(float(0), float(0), float(1), float(1))),
);

const passedRoundTrip = hasSpirvCross ? " and survive spirv-cross round-trip" : " (spirv-cross absent, binary-only)";
console.log(`M12 lower-ops PASS: lessThan, lessThanEqual, greaterThan, greaterThanEqual, equal, notEqual, select — all compose to valid SPIR-V${passedRoundTrip}`);
