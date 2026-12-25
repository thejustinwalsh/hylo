// profile.ts <samples> <folder of app.sh's target> <program> <script> <map of bundle.ts> <page's map> [nm]:
// says where the main thread's time went, for a typical frame and for the slowest frames after
// START. sampler.cpp wrote the samples. Each one counts for the time until the next.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
// @ts-ignore no types in this folder
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";

const [samplesFile, folder, program, script, bundleMap, pageMap, nm = "nm"] = process.argv.slice(
  2,
) as string[];

// ---- Names ----
interface Place {
  library: string;
  name: string;
  /** Of a compiled JavaScript function. */
  source?: string;
}
const symbols = new Map<string, { at: number[]; names: string[]; base: number }>();
/** The symbols of a library that we built, which the program itself does not know. */
function table(file: string) {
  let known = symbols.get(file);
  if (!known) {
    const text = spawnSync(nm, ["-n", "-C", file], { encoding: "utf8", maxBuffer: 2 ** 30 }).stdout;
    known = { at: [], names: [], base: 0 };
    for (const line of text.split("\n")) {
      const match = /^([0-9a-f]+) (\w) (.*)$/.exec(line);
      if (!match) continue;
      const at = parseInt(match[1]!, 16);
      if (match[3] === "__mh_execute_header" || match[3] === "__mh_dylib_header") known.base = at;
      if (!/[tTwW]/.test(match[2]!)) continue;
      known.at.push(at);
      known.names.push(match[3]!);
    }
    symbols.set(file, known);
  }
  return known;
}
function nameOf(file: string, offset: number): string | undefined {
  const { at, names, base } = table(file);
  let low = 0;
  let high = at.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle]! <= offset + base) low = middle + 1;
    else high = middle;
  }
  return names[low - 1];
}
/** The C functions of a unit, with their place in the script. */
const functionsOf = (file: string) => {
  const found = new Map<string, [number, number]>();
  if (!existsSync(file)) return found;
  let place: [number, number] | undefined;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const comment = /^\/\/ .*:(\d+):(\d+)$/.exec(line);
    if (comment) place = [Number(comment[1]), Number(comment[2])];
    else if (place) {
      const name = /^static SHLegacyValue (\w+)\(/.exec(line)?.[1];
      if (name) found.set(name, place);
      place = undefined;
    }
  }
  return found;
};
const app = functionsOf(join(folder!, `${program}-unit`, "app.c"));
const externs = functionsOf(join(folder!, "externs.c"));
// The script starts after the setup's lines, with "(async function () {".
const lines = readFileSync(script!, "utf8").split("\n");
const before = lines.findIndex((line) => line === "(async function () {");
const outer = new TraceMap(readFileSync(bundleMap!, "utf8"));
const inner = new TraceMap(readFileSync(pageMap!, "utf8"));
const sourceOf = ([line, column]: [number, number]): string => {
  if (line <= before + 1) return "the start";
  const one = originalPositionFor(outer, { line: line - before, column: column - 1, bias: 1 });
  const first = one.source
    ? one
    : originalPositionFor(outer, { line: line - before, column: column - 1, bias: -1 });
  if (!first.source) return "?";
  if (!/\/assets\/index-[^/]*\.js$/.test(first.source)) return `${first.source}:${first.line}`;
  const two = originalPositionFor(inner, { line: first.line!, column: first.column! });
  return two.source ? `${two.source}:${two.line}` : "page";
};
const groups: [RegExp, string][] = [
  [/node_modules\/three\//, "JavaScript: three.js"],
  [/wgpu-bun|\/webgpu\/|bun-ffi/, "Glue to WebGPU, in JavaScript"],
  [/blitz-dom\//, "JavaScript: DOM and page"],
  [/runtime\/hermes|event-target-shim|packages\//, "JavaScript: web APIs"],
  [/match-3d|\.\.\/src\/|^src\/|\/src\//, "JavaScript: game"],
];
const groupOf = (source: string) =>
  groups.find(([test]) => test.test(source))?.[1] ?? "JavaScript: other";

// ---- Samples ----
const places: Place[] = [];
const samples: { time: number; frame: number; stack: number[] }[] = [];
const own = (library: string) => /\.reports|libmain\.so|libhylo|\/lib\/arm64/.test(library);
const local = (library: string) => {
  const name = basename(library);
  if (name === "libmain.so") return join(folder!, `lib${program}.so`);
  if (existsSync(library)) return library;
  const built = join(folder!, "../../blitz/android", name);
  return existsSync(built) ? built : undefined;
};
for (const line of readFileSync(samplesFile!, "utf8").split("\n")) {
  const parts = line.split(" ");
  if (parts[0] === "A") {
    const [, id, , offset] = parts;
    const library = parts[2]!;
    const file = own(library) ? local(library) : undefined;
    let name = parts.slice(4).join(" ");
    if (file) name = nameOf(file, parseInt(offset!, 16)) ?? name;
    const place: Place = { library: basename(library), name };
    const plain = name.replace(/^_(?=_\d+_)/, "").replace(/\.\w+(\.\d+)?$/, "");
    const at = app.get(plain) ?? app.get(name);
    if (at) place.source = sourceOf(at);
    else if (externs.has(plain) || externs.has(name)) place.source = "wgpu-bun externs";
    places[Number(id)] = place;
  } else if (parts[0] === "S")
    samples.push({
      time: Number(parts[1]),
      frame: Number(parts[2]),
      stack: parts.slice(3).map(Number),
    });
}

const waits =
  /mach_msg|semaphore_|psynch|ulock|^syscall$|futex|nanosleep|__select|poll|cvwait|semwait|usleep|kevent|ioctl/;
const drivers =
  /Metal|AGX|IOKit|IOGPU|IOSurface|QuartzCore|CoreAnimation|vulkan|libGLES|libEGL|gfxstream|goldfish|libmoltenvk/i;
interface Where {
  group: string;
  /** The compiled JavaScript function that asked for it, if any. */
  script?: Place;
  /** The part of the VM that ran, directly in the function. */
  helper?: string;
  /** The C function of the host or of WebGPU that the script called. */
  call?: string;
}
const where = new Map<string, Where>();
function classify(stack: number[]): Where {
  const key = stack.join();
  let known = where.get(key);
  if (known) return known;
  const frames = stack.map((id) => places[id]!);
  const waiting = waits.test(frames[0]!.name);
  let driver = false;
  let gc = false;
  let group: string | undefined;
  let script: Place | undefined;
  let helper: string | undefined;
  let call: string | undefined;
  for (const frame of frames) {
    if (/^_?(wgpu[A-Z]|wgpu_bun_shim|dom_|hylo_window)\w*$/.test(frame.name))
      call = frame.name.replace(/^_/, "");
    if (frame.source) {
      script = frame;
      break;
    }
    if (group) continue;
    if (drivers.test(frame.library)) driver = true;
    else if (/blitz/.test(frame.library)) group = "Blitz: layout and paint";
    else if (/wgpu|naga/.test(frame.name)) group = "wgpu";
    else if (/HadesGC|GCBase|YoungGen|OldGen/.test(frame.name)) gc = true;
    else if (/^_?(sdl|SDL)/.test(frame.library + frame.name)) group = "Window library";
    else if (!helper && /hermes::|_sh_|RJS|^_?_jit/.test(frame.name)) helper = frame.name;
  }
  if (group === "wgpu" && driver) group = "Graphics driver";
  if (!group && driver) group = "Graphics driver";
  if (gc && !group) group = "Garbage collection";
  if (waiting) group = `Waiting${group ? `, in ${group.replace(/:.*/, "")}` : ""}`;
  group ??= script ? groupOf(script.source!) : "Main loop and the rest";
  known = {
    group,
    script,
    call,
    helper: group.startsWith("JavaScript") || group.startsWith("Glue") ? helper : undefined,
  };
  where.set(key, known);
  return known;
}

// ---- Tables ----
const span = samples.map((sample, i) => (samples[i + 1]?.time ?? sample.time) - sample.time);
function report(title: string, frames: Set<number>) {
  const byGroup = new Map<string, number>();
  const byScript = new Map<string, number>();
  const byHelper = new Map<string, number>();
  const byCall = new Map<string, number>();
  let total = 0;
  const add = (map: Map<string, number>, key: string, ms: number) =>
    map.set(key, (map.get(key) ?? 0) + ms);
  samples.forEach((sample, i) => {
    if (!frames.has(sample.frame)) return;
    const { group, script, helper, call } = classify(sample.stack);
    const ms = span[i]! / frames.size;
    total += ms;
    add(byGroup, group, ms);
    if (script && /^JavaScript|^Glue/.test(group))
      add(
        byScript,
        `${script.name.replace(/^_*\d+_/, "")} (${script.source!.replace(/^.*node_modules\//, "").replace(/^.*\/hylo-hermes\/|^(\.\.\/)+/, "")})`,
        ms,
      );
    if (call) add(byCall, call, ms);
    if (helper)
      add(byHelper, helper.replace(/^.*?(\w+)(<[^(]*>)?\(.*$/, "$1").replace(/^_+(?=sh_)/, ""), ms);
  });
  const print = (map: Map<string, number>, count: number) => {
    for (const [name, ms] of [...map].sort((a, b) => b[1] - a[1]).slice(0, count))
      console.log(
        `${ms.toFixed(3).padStart(9)} ms ${((ms / total) * 100).toFixed(1).padStart(5)}%  ${name}`,
      );
  };
  console.log(`\n== ${title}: ${total.toFixed(2)} ms per frame, ${frames.size} frames`);
  print(byGroup, 30);
  console.log("-- JavaScript functions, with the VM's work for them");
  print(byScript, 25);
  console.log("-- parts of the VM that the functions call");
  print(byHelper, 25);
  console.log("-- C functions that the script calls, with everything below them");
  print(byCall, 15);
}
const lengths = new Map<number, number>();
samples.forEach((sample, i) =>
  lengths.set(sample.frame, (lengths.get(sample.frame) ?? 0) + span[i]!),
);
const last = Math.max(...lengths.keys());
const range = (from: number, to: number) =>
  [...lengths.keys()].filter((frame) => frame >= from && frame <= to);
// The middle half of the frames is the typical one: neither the quiet ones nor the hitches.
// Frame 300 has the test's own hash of the pixels.
const play = range(240, last - 5)
  .filter((frame) => frame < 299 || frame > 302)
  .sort((a, b) => lengths.get(a)! - lengths.get(b)!);
report("A typical frame", new Set(play.slice(play.length >> 2, (play.length * 3) >> 2)));
report("All frames of play", new Set(play));
const starts = range(29, 60).sort((a, b) => lengths.get(b)! - lengths.get(a)!);
report(`The START hitch, frame ${starts[0]}`, new Set(starts.slice(0, 1)));
report("Before the first frame", new Set([0]));
