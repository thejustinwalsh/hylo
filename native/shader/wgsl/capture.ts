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
  readonly stage: "fragment";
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
  readonly fragment?: { module: number; entryPoint?: string };
}

/** The name naga gives a WGSL name in Metal. */
const nagaName = (name: string) => (/\d$/.test(name) ? name + "_" : name);

/** How often each name and number of a WGSL module occurs in a text. */
function census(text: string, words: ReadonlySet<string> | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [token] of text.matchAll(/[A-Za-z_]\w*|\d+\.?\d*(?:[eE][-+]?\d+)?/g)) {
    const word = /^\d/.test(token) ? String(Number(token)) : token.replace(/_$/, "");
    if (words && !words.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

/** Shared share of two counts, from 0 to 1. */
function alike(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let shared = 0;
  let all = 0;
  for (const word of new Set([...a.keys(), ...b.keys()])) {
    shared += Math.min(a.get(word) ?? 0, b.get(word) ?? 0);
    all += Math.max(a.get(word) ?? 0, b.get(word) ?? 0);
  }
  return all ? shared / all : 0;
}

/**
 * Every fragment library of the page's render pipelines, compiled where the
 * compiler can.
 *
 * The recording does not say which WGSL module a library came from. Each
 * library is paired with the fragment module that binds the same resources and
 * reads most like it. A wrong pair does no harm: the caller keeps a library
 * only when it draws the same pixels as naga's. `rejected` names, by library
 * key, the modules that the caller already found to draw other pixels.
 */
export function compileCapture(
  directory: string,
  rejected: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
): StageLibrary[] {
  const capture = JSON.parse(readFileSync(join(directory, "capture.json"), "utf8")) as Capture;
  const page = JSON.parse(
    readFileSync(join(directory, "pipelines.json"), "utf8"),
  ) as PagePipeline[];
  if (!capture.pipelines)
    throw new Error("The recording does not say which libraries each pipeline compiled");
  const libraries = new Map(capture.libraries.map((library) => [library.key, library]));

  // The fragment entry points that the page made pipelines from.
  const candidates = new Map<
    string,
    {
      module: number;
      entryPoint?: string;
      text: string;
      names: Set<string>;
      resources: Set<string>;
      entry: string;
    }
  >();
  for (const { kind, fragment } of page) {
    if (kind !== "render" || !fragment) continue;
    const id = `${fragment.module}:${fragment.entryPoint ?? ""}`;
    const file = join(directory, "wgsl", `${fragment.module}.wgsl`);
    if (candidates.has(id) || !existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    let parsed;
    try {
      parsed = parse(text);
    } catch (error) {
      if (!(error instanceof UnsupportedWgsl)) throw error;
      continue;
    }
    const entry =
      fragment.entryPoint ??
      parsed.functions.find((fn) =>
        fn.attributes.some((attribute) => attribute.name === "fragment"),
      )?.name;
    if (!entry) continue;
    candidates.set(id, {
      ...fragment,
      text,
      names: new Set(census(text, undefined).keys()),
      resources: new Set(
        parsed.globals
          .filter((global) => global.storage === "var" && global.space !== "private")
          .map((global) => nagaName(global.name)),
      ),
      entry: nagaName(entry),
    });
  }

  const found = new Map<string, StageLibrary & { pipelines: string[] }>();
  for (const pipeline of capture.pipelines) {
    // The host draws the page's HTML with pipelines of its own. They bind
    // other resources, so no module of the page is paired with them.
    const key = pipeline.kind === "render" ? pipeline.libraries[1] : undefined;
    const library = key === undefined ? undefined : libraries.get(key);
    if (key === undefined || !library) continue;
    const known = found.get(key);
    if (known) {
      if (!known.pipelines.includes(pipeline.label)) known.pipelines.push(pipeline.label);
      continue;
    }
    const naga = readFileSync(join(directory, library.msl), "utf8");
    let slots;
    try {
      slots = readSlots(naga, "fragment");
    } catch (error) {
      if (!(error instanceof UnsupportedWgsl)) throw error;
      continue;
    }
    const bound = [
      ...Object.keys(slots.buffers),
      ...Object.keys(slots.textures),
      ...Object.keys(slots.samplers),
    ].filter((name) => name !== "_buffer_sizes");
    let best: { score: number; module: number; entryPoint?: string } | undefined;
    for (const candidate of candidates.values()) {
      // naga also adds an underscore to a name that Metal reserves, such as main.
      if (
        rejected.get(key)?.has(candidate.module) ||
        (candidate.entry !== slots.entry && candidate.entry + "_" !== slots.entry) ||
        !bound.every(
          (name) =>
            candidate.resources.has(name) || candidate.resources.has(name.replace(/_$/, "")),
        )
      )
        continue;
      const score = alike(census(candidate.text, candidate.names), census(naga, candidate.names));
      if (!best || score > best.score)
        best = {
          score,
          module: candidate.module,
          ...(candidate.entryPoint !== undefined && { entryPoint: candidate.entryPoint }),
        };
    }
    if (!best) continue;
    let hylo: string | undefined;
    let refused: string | undefined;
    try {
      hylo = emitMsl(
        parse(candidates.get(`${best.module}:${best.entryPoint ?? ""}`)!.text),
        "fragment",
        slots,
        best.entryPoint,
      );
    } catch (error) {
      if (!(error instanceof UnsupportedWgsl)) throw error;
      refused = error.message;
    }
    found.set(key, {
      module: best.module,
      stage: "fragment",
      ...(best.entryPoint !== undefined && { entryPoint: best.entryPoint }),
      key,
      options: library.options,
      pipelines: [pipeline.label],
      naga,
      ...(hylo !== undefined && { hylo }),
      ...(refused !== undefined && { refused }),
    });
  }
  return [...found.values()];
}

if (import.meta.main) {
  const list = compileCapture(process.argv[2]!);
  const fragments = list.filter((library) => library.stage === "fragment");
  console.log(
    `${fragments.length} fragment libraries, ${fragments.filter((library) => library.hylo).length} compiled`,
  );
  const reasons = new Map<string, number>();
  for (const library of fragments)
    if (library.refused) reasons.set(library.refused, (reasons.get(library.refused) ?? 0) + 1);
  for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1]))
    console.log(`  ${count} refused: ${reason}`);
}
