// Pairs the WGSL modules of a recorded run with the Metal libraries that naga
// made from them, and compiles each fragment module with the Hylo compiler.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UnsupportedWgsl } from "./refuse.ts";
import { emitMsl, readSlots } from "./msl.ts";
import { parse } from "./parse.ts";

export interface StageLibrary {
  /** Index of the WGSL module in the recording. */
  readonly module: number;
  readonly stage: "vertex" | "fragment";
  readonly entryPoint?: string;
  /** Key of the library that naga made, which the app asks Metal for. */
  readonly key: string;
  /** Compile options of that library, as the recording wrote them. */
  readonly options: string;
  readonly pipelines: readonly string[];
  readonly naga: string;
  /** The Hylo compiler's Metal source, or why it refused the module. */
  readonly hylo?: string;
  readonly refused?: string;
}

interface Capture {
  readonly libraries: readonly { key: string; msl: string; options: string }[];
  readonly pipelines?: readonly { kind: string; label: string; libraries: readonly string[] }[];
}
interface PagePipeline {
  readonly kind: string;
  readonly label: string;
  readonly vertex?: { module: number; entryPoint?: string };
  readonly fragment?: { module: number; entryPoint?: string };
}

/** Every stage library of the page's render pipelines, compiled where the compiler can. */
export function compileCapture(directory: string): StageLibrary[] {
  const capture = JSON.parse(readFileSync(join(directory, "capture.json"), "utf8")) as Capture;
  const page = JSON.parse(
    readFileSync(join(directory, "pipelines.json"), "utf8"),
  ) as PagePipeline[];
  if (!capture.pipelines)
    throw new Error("The recording does not say which libraries each pipeline compiled");
  const libraries = new Map(capture.libraries.map((library) => [library.key, library]));
  // The host draws the page's HTML with pipelines of its own. Labels tell them apart.
  const recorded = new Map<string, (typeof capture.pipelines)[number][]>();
  for (const pipeline of capture.pipelines) {
    const list = recorded.get(pipeline.label) ?? [];
    list.push(pipeline);
    recorded.set(pipeline.label, list);
  }
  const found = new Map<string, StageLibrary & { pipelines: string[] }>();
  for (const pipeline of page) {
    if (pipeline.kind !== "render" || !pipeline.vertex) continue;
    const stages = recorded.get(pipeline.label)?.shift();
    const expected = pipeline.fragment ? 2 : 1;
    if (!stages || stages.kind !== "render" || stages.libraries.length !== expected) continue;
    const pairs: [number, "vertex" | "fragment", string, string | undefined][] = [
      [pipeline.vertex.module, "vertex", stages.libraries[0]!, pipeline.vertex.entryPoint],
    ];
    if (pipeline.fragment)
      pairs.push([
        pipeline.fragment.module,
        "fragment",
        stages.libraries[1]!,
        pipeline.fragment.entryPoint,
      ]);
    for (const [module, stage, key, entryPoint] of pairs) {
      const known = found.get(key);
      if (known) {
        if (known.module !== module || known.stage !== stage)
          throw new Error(`Library ${key} was compiled from two different modules`);
        known.pipelines.push(pipeline.label);
        continue;
      }
      const library = libraries.get(key);
      const wgsl = join(directory, "wgsl", `${module}.wgsl`);
      if (!library || !existsSync(wgsl)) continue;
      const naga = readFileSync(join(directory, library.msl), "utf8");
      let hylo: string | undefined;
      let refused: string | undefined;
      if (stage === "vertex") refused = "vertex stage";
      else
        try {
          hylo = emitMsl(
            parse(readFileSync(wgsl, "utf8")),
            "fragment",
            readSlots(naga, "fragment"),
            entryPoint,
          );
        } catch (error) {
          if (!(error instanceof UnsupportedWgsl)) throw error;
          refused = error.message;
        }
      found.set(key, {
        module,
        stage,
        key,
        ...(entryPoint !== undefined && { entryPoint }),
        options: library.options,
        pipelines: [pipeline.label],
        naga,
        ...(hylo !== undefined && { hylo }),
        ...(refused !== undefined && { refused }),
      });
    }
  }
  return [...found.values()];
}

if (import.meta.main) {
  const list = compileCapture(process.argv[2]!);
  const fragments = list.filter((library) => library.stage === "fragment");
  console.log(
    `${list.length} stage libraries, ${fragments.length} fragment, ${fragments.filter((library) => library.hylo).length} compiled`,
  );
  const reasons = new Map<string, number>();
  for (const library of fragments)
    if (library.refused) reasons.set(library.refused, (reasons.get(library.refused) ?? 0) + 1);
  for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1]))
    console.log(`  ${count} refused: ${reason}`);
}
