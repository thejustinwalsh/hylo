// M5 — the SPIR-V hub. One AOT-emitted SPIR-V binary fans out to every native target:
//
//   .spv ──► spirv-val (gate)
//             ├─ vulkan/spirv  : .spv verbatim                    (Vulkan ingests SPIR-V)
//             ├─ opengl/glsl   : spirv-cross → GLSL 450           (desktop GL / GLES core)
//             ├─ directx/hlsl  : spirv-cross → HLSL SM6.0         (standalone, kept like GLSL)
//             ├─ directx/dxil  : that HLSL → dxc → DXIL           (D3D12; SIGNED only on Windows)
//             └─ metal/msl     : spirv-cross → MSL                (Metal)
//
// WGSL is outside the current target set.
//
// Two DirectX subtleties drive the shape here:
//   • HLSL is a STANDALONE artifact, not a throwaway intermediate. It is the portable,
//     Windows-targetable source — kept exactly like GLSL is for OpenGL — and it is the
//     input the Windows build leg needs to produce DXIL. So it survives on its own even
//     when DXIL is produced.
//   • DXIL is SIGNED only on Windows. D3D12 retail loads only DXIL signed by dxil.dll, a
//     closed-source validator that ships for Windows alone. Off Windows, dxc emits UNSIGNED
//     DXIL (dev-mode only). Every DXIL artifact is tagged `signed` so nothing downstream
//     mistakes a dev-mode blob for a shippable one. See scripts/optional-tools.md.
//
// Targets whose toolchain is absent come back available:false with a note — rails present,
// never a silent gap, never best-effort wrong output.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SPIRV_MAGIC = 0x07230203;

export type ShaderTarget = "vulkan" | "opengl" | "directx" | "metal" | "webgl2";
export type ShaderFormat = "spirv" | "glsl" | "hlsl" | "dxil" | "msl";

export interface ShaderArtifact {
  readonly target: ShaderTarget;
  readonly format: ShaderFormat;
  /** True when the artifact was produced; false when its toolchain is absent (rails only). */
  readonly available: boolean;
  /** Binary payload for binary formats (spirv, dxil); the GPU-ready bytes. */
  readonly bytes?: Uint8Array;
  /** Text payload for source formats (glsl, hlsl, msl). */
  readonly source?: string;
  /** DXIL only: true iff signed by dxil.dll (Windows). Unsigned DXIL is dev-mode only. */
  readonly signed?: boolean;
  /** Why an artifact is unavailable, or any caveat worth surfacing. */
  readonly note?: string;
}

export interface FanOutResult {
  readonly spvValid: boolean;
  readonly artifacts: readonly ShaderArtifact[];
}

/** Is `tool` on PATH? Memoized so we probe each cross-compiler once per process. */
const toolCache = new Map<string, boolean>();
function hasTool(tool: string): boolean {
  let v = toolCache.get(tool);
  if (v === undefined) {
    try {
      execFileSync(process.platform === "win32" ? "where" : "which", [tool], { stdio: "ignore" });
      v = true;
    } catch {
      v = false;
    }
    toolCache.set(tool, v);
  }
  return v;
}

/** A resolved dxc and whether it can sign (dxil.dll present beside it on Windows). */
interface Dxc {
  readonly cmd: string;
  readonly canSign: boolean;
  readonly source: string;
}

// Resolve dxc: HYLO_DXC override → a dxc on PATH → the vendored Windows binary (used when
// running on Windows). DXIL is signed only when dxil.dll sits beside the compiler AND we
// are on Windows — that validator ships for Windows alone (scripts/optional-tools.md).
function resolveDxc(): Dxc | null {
  const onWindows = process.platform === "win32";
  const dxilBeside = (cmd: string): boolean => onWindows && existsSync(join(dirname(cmd), "dxil.dll"));

  const override = process.env.HYLO_DXC;
  if (override && existsSync(override)) {
    return { cmd: override, canSign: dxilBeside(override), source: "HYLO_DXC" };
  }
  if (hasTool("dxc")) {
    // A dxc on PATH: assume it can sign only on Windows (where dxil.dll is installed).
    return { cmd: "dxc", canSign: onWindows, source: "PATH" };
  }
  if (onWindows) {
    const vendored = join(import.meta.dir, "..", "..", "vendor", "dxc", "windows-x64", "dxc.exe");
    if (existsSync(vendored)) return { cmd: vendored, canSign: dxilBeside(vendored), source: "vendored" };
  }
  return null;
}

function looksLikeSpirv(spv: Uint8Array): boolean {
  if (spv.length < 4 || spv.length % 4 !== 0) return false;
  return new DataView(spv.buffer, spv.byteOffset, 4).getUint32(0, true) === SPIRV_MAGIC;
}

/** Validate with spirv-val when present; fall back to the magic-word check otherwise. */
function validateSpirv(spvPath: string, spv: Uint8Array): boolean {
  if (!looksLikeSpirv(spv)) return false;
  if (!hasTool("spirv-val")) return true;
  try {
    execFileSync("spirv-val", [spvPath], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function crossCompile(spvPath: string, args: string[]): string {
  return execFileSync("spirv-cross", [spvPath, ...args], { encoding: "utf8" });
}

/**
 * Check alignment and the magic word. When spirv-val is available its rejection
 * also blocks every output. Missing translators disable individual targets.
 */
export function fanOut(spv: Uint8Array): FanOutResult {
  const tmp = mkdtempSync(join(tmpdir(), "hylo-fanout-"));
  const spvPath = join(tmp, "shader.spv");
  try {
    writeFileSync(spvPath, spv);
    if (!validateSpirv(spvPath, spv)) return { spvValid: false, artifacts: [] };

    const artifacts: ShaderArtifact[] = [];

    // Vulkan — the hub's native currency. No transform; the bytes are the artifact.
    artifacts.push({ target: "vulkan", format: "spirv", available: true, bytes: spv });

    // OpenGL — GLSL 450 core (desktop) via SPIRV-Cross.
    if (hasTool("spirv-cross")) {
      artifacts.push({
        target: "opengl",
        format: "glsl",
        available: true,
        source: crossCompile(spvPath, ["--version", "450", "--no-es"]),
      });
    } else {
      artifacts.push({ target: "opengl", format: "glsl", available: false, note: "spirv-cross not installed" });
    }

    // WebGL2 takes ESSL 300 source.
    if (hasTool("spirv-cross")) {
      artifacts.push({
        target: "webgl2",
        format: "glsl",
        available: true,
        source: crossCompile(spvPath, ["--version", "300", "--es"]),
      });
    } else {
      artifacts.push({ target: "webgl2", format: "glsl", available: false, note: "spirv-cross not installed" });
    }

    // DirectX, part 1 — HLSL Shader Model 6.0 via SPIRV-Cross. A STANDALONE artifact,
    // kept like GLSL: it is the portable, Windows-targetable source and the input the
    // Windows build leg compiles to DXIL. It survives on its own whether or not DXIL is
    // produced here.
    let hlsl: string | null = null;
    if (hasTool("spirv-cross")) {
      hlsl = crossCompile(spvPath, ["--hlsl", "--shader-model", "60"]);
      artifacts.push({ target: "directx", format: "hlsl", available: true, source: hlsl });
    } else {
      artifacts.push({ target: "directx", format: "hlsl", available: false, note: "spirv-cross not installed" });
    }

    // DirectX, part 2 — DXIL, compiled from that HLSL by dxc. Separate artifact, because
    // DXIL is platform-bound where HLSL is portable. SIGNED only on Windows (dxil.dll);
    // off Windows it is unsigned, dev-mode only. (Shader Model 7, when it ships, lets
    // D3D12 ingest SPIR-V and drops this whole hop.)
    const dxc = hlsl === null ? null : resolveDxc();
    if (dxc && hlsl !== null) {
      const hlslPath = join(tmp, "shader.hlsl");
      const dxilPath = join(tmp, "shader.dxil");
      writeFileSync(hlslPath, hlsl);
      try {
        // -T ps_6_0 pixel shader, -E main entry, -Fo output object (DXIL).
        execFileSync(dxc.cmd, ["-T", "ps_6_0", "-E", "main", "-Fo", dxilPath, hlslPath], { stdio: "ignore" });
        artifacts.push({
          target: "directx",
          format: "dxil",
          available: true,
          bytes: new Uint8Array(readFileSync(dxilPath)),
          signed: dxc.canSign,
          note: dxc.canSign
            ? `signed DXIL (${dxc.source} dxc + dxil.dll)`
            : `UNSIGNED DXIL (${dxc.source} dxc, no dxil.dll signer off Windows) — dev-mode only, not shippable; sign on the Windows leg`,
        });
      } catch (e) {
        artifacts.push({ target: "directx", format: "dxil", available: false, note: `dxc failed: ${(e as Error).message.split("\n")[0]}` });
      }
    } else {
      artifacts.push({
        target: "directx",
        format: "dxil",
        available: false,
        note: hlsl === null
          ? "dxc needs HLSL from spirv-cross, which is not installed"
          : "no dxc resolved (set HYLO_DXC or install dxc)",
      });
    }

    // Metal — MSL via SPIRV-Cross.
    if (hasTool("spirv-cross")) {
      artifacts.push({
        target: "metal",
        format: "msl",
        available: true,
        source: crossCompile(spvPath, ["--msl"]),
      });
    } else {
      artifacts.push({ target: "metal", format: "msl", available: false, note: "spirv-cross not installed" });
    }

    return { spvValid: true, artifacts };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { serializeSpirvText } = await import("./m2/serialize.ts");
  const spv = serializeSpirvText(readFileSync(join(import.meta.dir, "m2", "minimal.expected.mlir"), "utf8"));
  const r = fanOut(spv);
  console.log(`spvValid=${r.spvValid}`);
  for (const a of r.artifacts) {
    const size = a.bytes ? `${a.bytes.length}b` : a.source ? `${a.source.length} chars` : "—";
    console.log(`  ${a.target.padEnd(8)} ${a.format.padEnd(6)} ${a.available ? "✓" : "rails"} ${size}${a.note ? `  (${a.note})` : ""}`);
  }
}
