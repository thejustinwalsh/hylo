// M12 — compositional lowerings from lower-logic.ts, end to end.  Builds TSL graphs that
// exercise the logical operators (and/&&, or/||, not/!, xor/^^) and bitwise operators
// (bitAnd/&, bitOr/|, bitXor/^, shiftLeft/<<, shiftRight/>>), composes each to a SPIR-V
// module, serializes to binary, asserts the SPIR-V magic word, and round-trips through
// spirv-cross to confirm void main survives.
//
// The GLSL round trip runs when spirv-cross is on PATH.
// Run: bun native/shader/emit/lower-logic.test.ts

// Registration side-effect MUST come before anything else that touches OP.
import "./lower-logic.ts";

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
  and,
  or,
  not,
  xor,
  bitAnd,
  bitOr,
  bitXor,
  shiftLeft,
  shiftRight,
} = TSL as unknown as {
  float:       (n: number) => unknown;
  vec4:        (...a: unknown[]) => unknown;
  uv:          () => { x: unknown; y: unknown };
  and:         (a: unknown, b: unknown) => unknown;
  or:          (a: unknown, b: unknown) => unknown;
  not:         (a: unknown) => unknown;
  xor:         (a: unknown, b: unknown) => unknown;
  bitAnd:      (a: unknown, b: unknown) => unknown;
  bitOr:       (a: unknown, b: unknown) => unknown;
  bitXor:      (a: unknown, b: unknown) => unknown;
  shiftLeft:   (a: unknown, b: unknown) => unknown;
  shiftRight:  (a: unknown, b: unknown) => unknown;
};

const hasSpirvCross = Bun.which("spirv-cross") !== null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const MAGIC = 0x07230203;

function compileAndCheck(label: string, root: unknown): void {
  const ir = captureIr(root as never);
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  assert.equal(
    new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true),
    MAGIC,
    `${label}: SPIR-V magic word`
  );
  if (!hasSpirvCross) return;
  const tmp = mkdtempSync(join(tmpdir(), "hylo-llogic-"));
  try {
    const spvPath = join(tmp, "test.spv");
    writeFileSync(spvPath, spv);
    const glsl = execFileSync("spirv-cross", [spvPath, "--version", "450", "--no-es"], { encoding: "utf8" });
    assert.match(glsl, /void main/, `${label}: round-trip GLSL has entry point`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const uvNode = uv() as { x: unknown; y: unknown };
const uvx = uvNode.x;
const uvy = uvNode.y;
const one  = float(1.0);

// ---------------------------------------------------------------------------
// Test 1 — and (&&)
//   and(uv.x, uv.y): true when both x and y are non-zero
// ---------------------------------------------------------------------------
compileAndCheck(
  "and (&&)",
  vec4(and(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 2 — or (||)
//   or(uv.x, uv.y): true when either x or y is non-zero
// ---------------------------------------------------------------------------
compileAndCheck(
  "or (||)",
  vec4(or(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 3 — not (!)
//   not(uv.x): true when x is zero
// ---------------------------------------------------------------------------
compileAndCheck(
  "not (!)",
  vec4(not(uvx), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 4 — xor (^^)
//   xor(uv.x, uv.y): true when exactly one of x or y is non-zero
// ---------------------------------------------------------------------------
compileAndCheck(
  "xor (^^)",
  vec4(xor(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 5 — bitAnd (&)
//   bitAnd(uv.x, uv.y): truncates x, y to i32 and ANDs them
// ---------------------------------------------------------------------------
compileAndCheck(
  "bitAnd (&)",
  vec4(bitAnd(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 6 — bitOr (|)
// ---------------------------------------------------------------------------
compileAndCheck(
  "bitOr (|)",
  vec4(bitOr(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 7 — bitXor (^)
// ---------------------------------------------------------------------------
compileAndCheck(
  "bitXor (^)",
  vec4(bitXor(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 8 — shiftLeft (<<)
//   shiftLeft(uv.x, uv.y): truncates x to i32, shifts by trunc(y)
// ---------------------------------------------------------------------------
compileAndCheck(
  "shiftLeft (<<)",
  vec4(shiftLeft(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 9 — shiftRight (>>)
// ---------------------------------------------------------------------------
compileAndCheck(
  "shiftRight (>>)",
  vec4(shiftRight(uvx, uvy), float(0), float(0), one),
);

// ---------------------------------------------------------------------------
// Test 10 — composed: and(or(uv.x, uv.y), not(uv.x))
//   Exercises chained logical ops flowing through the same fragment.
// ---------------------------------------------------------------------------
compileAndCheck(
  "logical composition (and(or(x,y), not(x)))",
  vec4(and(or(uvx, uvy), not(uvx)), float(0), float(0), one),
);

const passedRoundTrip = hasSpirvCross ? " and survive spirv-cross round-trip" : " (spirv-cross absent, binary-only)";
console.log(`M12 lower-logic PASS: and, or, not, xor (logical) + bitAnd, bitOr, bitXor, shiftLeft, shiftRight (bitwise) — all compose to valid SPIR-V${passedRoundTrip}`);
