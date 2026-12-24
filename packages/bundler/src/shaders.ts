// Packs the Metal shaders that a recording run of the app compiled. The app
// loads them from its `shaders` folder: see examples/ubrowser/webgpu/shaders.m.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What compiled a shader ahead of time: the Hylo shader compiler, or the app's own naga. */
export type ShaderPath = "hylo" | "naga";

interface Capture {
  os: string;
  gpu: string;
  libraries: { key: string; msl: string; languageVersion: number; options: string }[];
  archives: { file: string; pipelines: number }[];
}

export interface ShaderManifest {
  version: 1;
  /** The archives work only on this system build and GPU. The libraries work on any Mac. */
  os: string;
  gpu: string;
  /** In the order of first use. Each has a .metallib, or else its MSL source to compile early. */
  libraries: {
    key: string;
    path: ShaderPath;
    options: string;
    metallib?: { file: string; sha256: string };
    msl?: { file: string; sha256: string };
  }[];
  archives: { file: string; sha256: string; pipelines: number }[];
}

export interface ShaderSummary {
  /** WGSL modules and pipelines that the page created, without the host's own. */
  modules: number;
  pipelines: number;
  /** Metal libraries and pipeline states, with the host's own. */
  libraries: number;
  precompiledLibraries: number;
  precompiledPipelines: number;
  paths: Record<ShaderPath, number>;
  bytes: number;
  notes: string[];
}

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** `options` is the recorded "languageVersion.fastMath.preserveInvariance.macros". */
export type MetallibCompiler = (source: string, output: string, options: string) => boolean;

/**
 * The compiler of Xcode's Metal toolchain, or undefined when it is not installed.
 * Not verified: no machine with the toolchain has compared its output with
 * the shaders that the app compiles itself.
 */
export function metalToolchain(): MetallibCompiler | undefined {
  try {
    execFileSync("xcrun", ["metal", "--version"], { stdio: "ignore" });
  } catch {
    return undefined;
  }
  return (source, output, options) => {
    const [version = 0, fastMath, invariance, macros] = options.split(".").map(Number);
    // Only the options that wgpu sets are known to have a matching flag.
    if (fastMath !== 1 || macros !== 0) return false;
    try {
      execFileSync(
        "xcrun",
        [
          "metal",
          `-std=metal${version >> 16}.${version & 0xffff}`,
          ...(invariance ? ["-fpreserve-invariance"] : []),
          "-o",
          output,
          source,
        ],
        { stdio: "ignore" },
      );
      return true;
    } catch {
      return false;
    }
  };
}

export const NO_METAL_TOOLCHAIN =
  "the Metal toolchain is not installed, so the app compiles the recorded shader source " +
  "when it starts. Install it with: xcodebuild -downloadComponent MetalToolchain";

export interface PackOptions {
  /** Compiles MSL to a .metallib and returns false when it cannot. */
  metallib?: MetallibCompiler;
  /** The keys of the libraries that the Hylo shader compiler produced. */
  hylo?: ReadonlySet<string>;
}

/** Copy what `capture` holds into `out` and write the manifest that the app checks. */
export function packShaders(
  capture: string,
  out: string,
  options: PackOptions = {},
): ShaderSummary {
  const recorded = JSON.parse(readFileSync(join(capture, "capture.json"), "utf8")) as Capture;
  mkdirSync(out, { recursive: true });
  const notes: string[] = [];
  let bytes = 0;
  const keep = (from: string, file: string) => {
    cpSync(from, join(out, file));
    const data = readFileSync(join(out, file));
    bytes += data.length;
    return { file, sha256: sha256(data) };
  };
  const paths: Record<ShaderPath, number> = { hylo: 0, naga: 0 };
  let failed = 0;
  const libraries: ShaderManifest["libraries"] = recorded.libraries.map((library) => {
    const { key, msl, options: compile } = library;
    const path: ShaderPath = options.hylo?.has(key) ? "hylo" : "naga";
    paths[path]++;
    const entry = { key, path, options: compile };
    const built = join(capture, key + ".metallib");
    if (options.metallib?.(join(capture, msl), built, compile) && existsSync(built))
      return { ...entry, metallib: keep(built, key + ".metallib") };
    if (options.metallib) failed++;
    return { ...entry, msl: keep(join(capture, msl), key + ".metal") };
  });
  if (failed)
    notes.push(`${failed} shaders did not compile to a .metallib and compile when the app starts`);
  const archives = recorded.archives.map(({ file, pipelines }) => ({
    ...keep(join(capture, file), file),
    pipelines,
  }));
  const manifest: ShaderManifest = {
    version: 1,
    os: recorded.os,
    gpu: recorded.gpu,
    libraries,
    archives,
  };
  const text = JSON.stringify(manifest, null, 1);
  writeFileSync(join(out, "manifest.json"), text);
  bytes += Buffer.byteLength(text);
  const count = (file: string) =>
    existsSync(join(capture, file))
      ? (JSON.parse(readFileSync(join(capture, file), "utf8")) as unknown[]).length
      : 0;
  return {
    modules: existsSync(join(capture, "wgsl")) ? readdirSync(join(capture, "wgsl")).length : 0,
    pipelines: count("pipelines.json"),
    libraries: libraries.length,
    precompiledLibraries: libraries.filter((library) => library.metallib).length,
    precompiledPipelines: archives.reduce((sum, archive) => sum + archive.pipelines, 0),
    paths,
    bytes,
    notes,
  };
}

export function describeShaders(summary: ShaderSummary): string {
  const { modules, pipelines, libraries, paths } = summary;
  return [
    `shaders: ${modules} WGSL modules and ${pipelines} pipelines from the page, ` +
      `${libraries} Metal libraries with the host's own`,
    `  compiled by: Hylo shader compiler ${paths.hylo}, naga ${paths.naga}`,
    `  precompiled: ${summary.precompiledPipelines} pipeline states, ` +
      `${summary.precompiledLibraries} libraries, ${(summary.bytes / 1e6).toFixed(1)} MB`,
    ...summary.notes.map((note) => "  note: " + note),
  ].join("\n");
}
