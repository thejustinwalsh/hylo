// Precompiled Metal shaders: see shaders.m. A build records them with
// `record`, and the app then loads them from the folder beside its executable.
import { dlopen, ptr, CString } from "bun:ffi";
import { join } from "node:path";
import { platform, windowLibrary } from "./host-paths.ts";

export interface ShaderCounts {
  /** Metal libraries compiled from source while running. */
  librariesCompiled: number;
  librariesLoaded: number;
  pipelinesFromArchive: number;
  pipelinesCompiled: number;
  /** Artifacts that were missing, stale or damaged. Their shaders compiled as usual. */
  rejected: number;
  libraryMs: number;
  pipelineMs: number;
  /** Libraries compiled from the Hylo shader compiler's source instead of naga's. */
  librariesHylo: number;
  note: string;
}

export interface ShaderCache {
  counts(): ShaderCounts;
  /** Write what a recording run compiled. */
  save(): boolean;
}

/** Call before the first device creates a pipeline. Returns undefined when Metal cannot be hooked. */
export function openShaders(directory: string, record = false): ShaderCache | undefined {
  // Only Metal has this cache. Elsewhere wgpu compiles each shader when the app first uses it.
  if (platform.backend !== "metal") return undefined;
  const { symbols: native } = dlopen(windowLibrary(), {
    hylo_shaders_open: { args: ["ptr", "i32"], returns: "i32" },
    hylo_shaders_counts: { args: ["ptr"], returns: "void" },
    hylo_shaders_note: { args: [], returns: "ptr" },
    hylo_shaders_save: { args: [], returns: "i32" },
  });
  if (!native.hylo_shaders_open(ptr(Buffer.from(directory + "\0")), record ? 1 : 0))
    return undefined;
  const values = new BigUint64Array(8);
  return {
    counts() {
      native.hylo_shaders_counts(ptr(values));
      const [compiled, loaded, archived, pipelines, rejected, libraryUs, pipelineUs, hylo] = values;
      const note = native.hylo_shaders_note();
      return {
        librariesCompiled: Number(compiled),
        librariesLoaded: Number(loaded),
        pipelinesFromArchive: Number(archived),
        pipelinesCompiled: Number(pipelines),
        rejected: Number(rejected),
        libraryMs: Number(libraryUs) / 1000,
        pipelineMs: Number(pipelineUs) / 1000,
        librariesHylo: Number(hylo),
        note: note ? new CString(note).toString() : "",
      };
    },
    save: () => native.hylo_shaders_save() !== 0,
  };
}
