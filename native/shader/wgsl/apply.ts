// Puts the Hylo shader compiler's libraries into an app that `hylo build` made.
//
// It records the app's shaders, compiles the fragment shaders from their WGSL,
// compares each one with naga's on the GPU, and records again with those that
// match, so that the archive holds the pipelines they make. The app then
// compiles them in place of naga's. Everything else stays as the build left it.
//
// Usage: bun native/shader/wgsl/apply.ts <app folder> <executable name> [--seconds N]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packShaders } from "../../../packages/bundler/src/shaders.ts";
import { verifyCapture, writeReplacements, type Verdict } from "./verify.ts";

export interface Applied {
  /** Fragment libraries that the app now compiles from Hylo's source. */
  readonly libraries: number;
  /** Fragment libraries of the page's pipelines. */
  readonly fragmentLibraries: number;
  /** Pipelines with a Hylo fragment library, and all pipelines of the page. */
  readonly pipelines: number;
  readonly verdicts: readonly Verdict[];
}

function record(app: string, name: string, capture: string, seconds: number | undefined) {
  try {
    execFileSync(
      join(app, name),
      [
        "--hylo-offscreen",
        "--hylo-record-shaders=" + capture,
        ...(seconds === undefined ? [] : ["--hylo-seconds=" + seconds]),
      ],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 180_000 },
    );
  } catch (error) {
    // A run that fails late has still recorded its shaders.
    if (!existsSync(join(capture, "capture.json"))) throw error;
  }
}

export function applyHyloShaders(app: string, name: string, seconds?: number): Applied {
  const work = mkdtempSync(join(tmpdir(), "hylo-apply-"));
  try {
    const first = join(work, "naga");
    record(app, name, first, seconds);
    const verdicts = verifyCapture(first);
    const second = join(work, "hylo");
    const libraries = writeReplacements(verdicts, second);
    if (libraries) {
      record(app, name, second, seconds);
      const shaders = join(app, "shaders");
      rmSync(shaders, { recursive: true, force: true });
      packShaders(second, shaders);
      writeReplacements(verdicts, shaders);
    }
    const passed = verdicts.filter((verdict) => verdict.passed);
    return {
      libraries,
      fragmentLibraries: verdicts.length,
      pipelines: new Set(passed.flatMap((verdict) => verdict.pipelines)).size,
      verdicts,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [app, name] = process.argv.slice(2);
  if (!app || !name) {
    console.error(
      "usage: bun native/shader/wgsl/apply.ts <app folder> <executable name> [--seconds N]",
    );
    process.exit(2);
  }
  const at = process.argv.indexOf("--seconds");
  const result = applyHyloShaders(app, name, at < 0 ? undefined : Number(process.argv[at + 1]));
  for (const verdict of result.verdicts)
    if (!verdict.passed)
      console.log(
        `kept on naga: ${verdict.pipelines[0]}: ${
          verdict.refused ??
          verdict.error ??
          `${verdict.differingValues} values differ, by at most ${verdict.worstDifference}`
        }`,
      );
  console.log(
    `${result.libraries} of ${result.fragmentLibraries} fragment libraries from the Hylo shader compiler, in ${result.pipelines} pipelines`,
  );
}
