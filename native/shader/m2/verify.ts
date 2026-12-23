// M2 gate: the emitter's spirv text serializes to valid SPIR-V through the C-ABI
// shim, and round-trips (SPIRV-Cross) to GLSL containing the mix gradient. The bar
// is observable equivalence to the example node subset, not byte-identity.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { emitFragmentSpirv } from "./emit-spirv.ts";
import { serializeSpirvText } from "./serialize.ts";

const here = import.meta.dir;
const out = `${here}/out`;
mkdirSync(out, { recursive: true });

function fail(msg: string): never {
  console.error(`M2 FAIL: ${msg}`);
  process.exit(1);
}

// The example node subset: mix(color A, color B, uv().x) -> vec4(rgb, 1.0).
const text = emitFragmentSpirv({ colorA: [0.1, 0.2, 0.9], colorB: [1.0, 0.45, 0.1] });
writeFileSync(`${out}/emitted.mlir`, text);

const spv = serializeSpirvText(text);
writeFileSync(`${out}/emitted.spv`, spv);

// 1. valid SPIR-V magic word
if (spv.length < 4) fail("empty SPIR-V");
const magic = new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true);
if (magic !== 0x07230203) fail(`bad magic 0x${magic.toString(16)}`);

// 2. round-trip via SPIRV-Cross to GLSL and assert the mix gradient survived
let glsl: string;
try {
  glsl = execFileSync("spirv-cross", [`${out}/emitted.spv`, "--version", "450", "--no-es"], {
    encoding: "utf8",
  });
} catch (e) {
  fail(`spirv-cross failed: ${(e as Error).message}`);
}
writeFileSync(`${out}/emitted.roundtrip.glsl`, glsl);

for (const needle of ["mix(", "fragColor"]) {
  if (!glsl.includes(needle)) fail(`round-trip GLSL missing ${JSON.stringify(needle)}`);
}

console.log(
  `M2 PASS: emitter -> shim -> .spv (${spv.length}b, valid SPIR-V) -> SPIRV-Cross GLSL contains the mix gradient`,
);
