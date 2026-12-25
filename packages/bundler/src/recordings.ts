// Pipeline recordings: which shaders and pipelines a game created while someone
// or something played it. They hold WebGPU descriptors, not Metal output, so
// sessions from different machines can be merged and compiled by any build.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface PipelineRecord {
  readonly kind: "render" | "compute";
  /** "auto", or the descriptor of each bind group layout. */
  readonly layout: "auto" | Json[];
  /** The WebGPU descriptor without labels. Each `module` is a key of `modules`. */
  readonly descriptor: { [key: string]: Json };
  /**
   * The page first made it after the player's first press on a picture of the
   * game, so the first picture does not need it. Not a part of the key.
   */
  readonly later?: true;
}

export interface Recording {
  readonly version: 1;
  /** WGSL by its hash. */
  readonly modules: Record<string, string>;
  /** By hash, in the order of first use. */
  readonly pipelines: Record<string, PipelineRecord>;
}

export const RECORDINGS_FOLDER = "hylo-shaders";

export const emptyRecording = (): Recording => ({ version: 1, modules: {}, pipelines: {} });

/** Copy a descriptor into JSON with sorted keys, so that equal descriptors have equal hashes. */
export function toJson(value: unknown): Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw new Error("A pipeline descriptor has a number that is not finite");
  }
  if (typeof value !== "object")
    throw new Error("A pipeline descriptor has a " + typeof value + " value");
  if (Symbol.iterator in value)
    return Array.from(value as Iterable<unknown>, (item) => toJson(item ?? null));
  const result: { [key: string]: Json } = {};
  for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined && key !== "label") result[key] = toJson(item);
  }
  return result;
}

export const hash = (text: string): string => createHash("sha256").update(text).digest("hex");

export const pipelineKey = ({ kind, layout, descriptor }: PipelineRecord): string =>
  hash(JSON.stringify([kind, layout, descriptor]));

function modulesOf({ descriptor }: PipelineRecord): string[] {
  return [descriptor.vertex, descriptor.fragment, descriptor.compute].flatMap((stage) =>
    stage && typeof stage === "object" && !Array.isArray(stage) && typeof stage.module === "string"
      ? [stage.module]
      : [],
  );
}

/** Check a file that a tester or another machine may have sent. */
export function parseRecording(text: string, name: string): Recording {
  const value = JSON.parse(text) as Recording;
  if (value?.version !== 1 || !value.modules || !value.pipelines)
    throw new Error(name + " is not a version 1 pipeline recording");
  for (const [key, code] of Object.entries(value.modules))
    if (typeof code !== "string" || hash(code) !== key)
      throw new Error(`${name}: shader ${key.slice(0, 12)} does not match its hash`);
  for (const [key, record] of Object.entries(value.pipelines)) {
    if (pipelineKey(record) !== key)
      throw new Error(`${name}: pipeline ${key.slice(0, 12)} does not match its hash`);
    if (record.later !== undefined && record.later !== true)
      throw new Error(`${name}: pipeline ${key.slice(0, 12)} has a wrong "later" mark`);
    for (const module of modulesOf(record))
      if (!Object.hasOwn(value.modules, module))
        throw new Error(`${name}: pipeline ${key.slice(0, 12)} has no shader`);
  }
  return value;
}

/** Whether `record` says that a pipeline is needed earlier than `known` says. */
const isEarlier = (record: PipelineRecord, known: PipelineRecord) => !!known.later && !record.later;

/**
 * The pipelines of `recording` that `known` does not have or marks as `later`
 * when they are not, with the shaders they need.
 */
export function newPipelines(recording: Recording, known: Recording): Recording {
  const result = emptyRecording();
  for (const [key, record] of Object.entries(recording.pipelines)) {
    const old = Object.hasOwn(known.pipelines, key) ? known.pipelines[key] : undefined;
    if (old && !isEarlier(record, old)) continue;
    result.pipelines[key] = record;
    for (const module of modulesOf(record)) result.modules[module] = recording.modules[module]!;
  }
  return result;
}

/** A pipeline stays `later` only if every recording that has it says so. */
export function mergeRecordings(recordings: readonly Recording[]): Recording {
  const result = emptyRecording();
  for (const { modules, pipelines } of recordings) {
    for (const [key, code] of Object.entries(modules)) result.modules[key] ??= code;
    for (const [key, record] of Object.entries(pipelines)) {
      const old = result.pipelines[key];
      if (!old || isEarlier(record, old)) result.pipelines[key] = record;
    }
  }
  return result;
}

export const recordingFiles = (folder: string): string[] =>
  readdirSync(folder)
    .filter((file) => /^[0-9a-f]{12}\.json$/.test(file))
    .sort()
    .map((file) => join(folder, file));

/** Read every recording in a folder, in the order of the file names. */
export function readRecordings(folder: string): { sessions: number; recording: Recording } {
  const files = existsSync(folder) ? recordingFiles(folder) : [];
  const recordings = files.map((file) => parseRecording(readFileSync(file, "utf8"), file));
  return { sessions: files.length, recording: mergeRecordings(recordings) };
}

/** Write a recording under a name made from its content. Returns the path. */
export function writeRecording(folder: string, recording: Recording): string {
  mkdirSync(folder, { recursive: true });
  const name = hash(Object.keys(recording.pipelines).sort().join()).slice(0, 12);
  const file = join(folder, name + ".json");
  writeFileSync(file, JSON.stringify(recording, null, 1) + "\n");
  return file;
}
