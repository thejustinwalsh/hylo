// Rebuild the export list while preserving known decisions and marking new exports unmapped.
// Run: bun native/shader/coverage/enumerate.ts native/shader/coverage/coverage.json
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export type NodeStatus = "unmapped" | "verified" | "blocked";

export interface CoverageEntry {
  readonly name: string;
  readonly kind: "function" | "value";
  readonly category: string;
  status: NodeStatus;
  reason?: string; // blocking predicate when status === "blocked"
  test?: string; // path to the per-node differential fixture when verified
}

// M2 already proved these end to end (native/shader/m2).
const M2_VERIFIED = new Set(["color", "float", "vec4", "mix", "uv"]);

function categorize(name: string): string {
  if (/^(If|Else|Loop|Switch|Case|Break|Continue|Return|Discard|Cond)/.test(name)) return "control-flow";
  if (/^(float|int|uint|bool|vec2|vec3|vec4|mat2|mat3|mat4|color|ivec|uvec|bvec)$/.test(name)) return "constructor";
  if (/^(uniform|attribute|varying|texture|buffer|storage|cubeTexture|texture3D|uniforms)/.test(name)) return "channel";
  if (/^(Fn|Stack|Var|Const|ShaderNode|Assign)/.test(name)) return "structural";
  if (/^(BRDF_|D_|F_|V_|Schlick|getShIrradianceAt|getParallax|.*ToneMapping$|.*ShadowFilter$)/.test(name)) return "lighting-material";
  if (/^[A-Z_0-9]+$/.test(name)) return "constant";
  if (/^(abs|acos|asin|atan|ceil|clamp|cos|cross|degrees|distance|dot|exp|floor|fract|length|log|max|min|mix|mod|normalize|pow|radians|reflect|refract|round|sign|sin|smoothstep|sqrt|step|tan|trunc|saturate|cbrt|exp2|log2|inverseSqrt|sinh|cosh|tanh|atan2|lengthSq|oneMinus|negate|reciprocal|fma|faceforward)/.test(name)) return "math";
  if (/^(add|sub|mul|div|mod|equal|lessThan|greaterThan|and|or|not|xor|shiftLeft|shiftRight|bitAnd|bitOr|bitXor|select|cond|remap)/.test(name)) return "operator";
  if (/^(position|normal|tangent|bitangent|uv|vertexColor|cameraPosition|model\w|viewport|screen|instance|batch)/.test(name)) return "accessor";
  return "other";
}

async function main(): Promise<void> {
  const outPath = process.argv[2];
  if (!outPath) {
    console.error("usage: bun enumerate.ts <coverage.json output path>");
    process.exit(64);
  }
  const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

  const prior = new Map<string, CoverageEntry>();
  if (existsSync(outPath)) {
    const parsed = JSON.parse(readFileSync(outPath, "utf8")) as { entries: CoverageEntry[] };
    for (const e of parsed.entries) prior.set(e.name, e);
  }

  const entries: CoverageEntry[] = [];
  for (const name of Object.keys(TSL).toSorted()) {
    const value = (TSL as Record<string, unknown>)[name];
    const kind = typeof value === "function" ? "function" : "value";
    const existing = prior.get(name);
    const seeded: NodeStatus = M2_VERIFIED.has(name) ? "verified" : "unmapped";
    entries.push({
      name,
      kind,
      category: categorize(name),
      status: existing?.status ?? seeded,
      ...(existing?.reason ? { reason: existing.reason } : {}),
      ...(existing?.test ? { test: existing.test } : M2_VERIFIED.has(name) ? { test: "native/shader/m2/verify.ts" } : {}),
    });
  }

  // null-proto map: category names like "constructor" collide with Object.prototype.
  const byCategory: Record<string, number> = Object.create(null);
  for (const e of entries) byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;

  const matrix = {
    schemaVersion: "hylo.tsl-coverage.v0",
    source: "three/tsl",
    total: entries.length,
    verified: entries.filter((e) => e.status === "verified").length,
    blocked: entries.filter((e) => e.status === "blocked").length,
    unmapped: entries.filter((e) => e.status === "unmapped").length,
    byCategory,
    entries,
  };
  writeFileSync(outPath, JSON.stringify(matrix, null, 2) + "\n");
  console.log(
    `coverage.json: ${matrix.total} exports — ${matrix.verified} verified, ${matrix.blocked} blocked, ${matrix.unmapped} unmapped`,
  );
}

main();
