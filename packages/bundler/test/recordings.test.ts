import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  emptyRecording,
  hash,
  mergeRecordings,
  newPipelines,
  parseRecording,
  pipelineKey,
  readRecordings,
  toJson,
  writeRecording,
  type PipelineRecord,
  type Recording,
} from "../src/recordings.ts";

function session(...sources: string[]): Recording {
  const recording = emptyRecording();
  for (const code of sources) {
    const record: PipelineRecord = {
      kind: "render",
      layout: "auto",
      descriptor: { vertex: { module: hash(code) } },
    };
    recording.modules[hash(code)] = code;
    recording.pipelines[pipelineKey(record)] = record;
  }
  return recording;
}
const sources = (recording: Recording) => Object.values(recording.modules);

const folders: string[] = [];
const folder = () => {
  folders.push(mkdtempSync(join(tmpdir(), "hylo-recordings-")));
  return folders.at(-1)!;
};
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

it("gives equal descriptors equal JSON", () => {
  const a = { label: "one", targets: new Set([{ format: "rgba8unorm" }]), b: undefined, a: 1 };
  const b = { a: 1, targets: [{ format: "rgba8unorm", label: "two" }] };
  expect(JSON.stringify(toJson(a))).toBe(JSON.stringify(toJson(b)));
  expect(() => toJson({ depthBias: NaN })).toThrow("not finite");
});

it("merges sessions in order and keeps each pipeline once", () => {
  const merged = mergeRecordings([session("a", "b"), session("b", "c")]);
  expect(sources(merged)).toEqual(["a", "b", "c"]);
  expect(Object.keys(merged.pipelines)).toHaveLength(3);
});

it("keeps only what is new, with the shaders it needs", () => {
  expect(sources(newPipelines(session("a", "b"), session("a")))).toEqual(["b"]);
  expect(newPipelines(session("a"), session("a", "b"))).toEqual(emptyRecording());
});

const marked = (recording: Recording): Recording => ({
  ...recording,
  pipelines: Object.fromEntries(
    Object.entries(recording.pipelines).map(([key, record]) => [key, { ...record, later: true }]),
  ),
});
const later = (recording: Recording) =>
  Object.values(recording.pipelines).map((record) => !!record.later);

it("keeps a later mark only when every recording with the pipeline has it", () => {
  const press = marked(session("a", "b"));
  expect(later(mergeRecordings([press, marked(session("b"))]))).toEqual([true, true]);
  // In either order, and an old recording has no marks.
  expect(later(mergeRecordings([press, session("b")]))).toEqual([true, false]);
  expect(later(mergeRecordings([session("b"), press]))).toEqual([false, true]);
  expect(Object.keys(mergeRecordings([press, session("a", "b")]).pipelines)).toHaveLength(2);
});

it("records a pipeline again when a session needs it earlier", () => {
  const press = marked(session("a", "b"));
  expect(sources(newPipelines(session("b"), press))).toEqual(["b"]);
  expect(newPipelines(press, press)).toEqual(emptyRecording());
  expect(newPipelines(press, session("a", "b"))).toEqual(emptyRecording());
  const path = folder();
  writeRecording(path, press);
  writeRecording(path, newPipelines(session("b"), press));
  expect(later(readRecordings(path).recording).sort()).toEqual([false, true]);
});

it("rejects a later mark that is not true", () => {
  const press = marked(session("a"));
  expect(parseRecording(JSON.stringify(press), "x")).toEqual(press);
  const wrong = JSON.stringify(press).replace('"later":true', '"later":"no"');
  expect(() => parseRecording(wrong, "x")).toThrow("later");
});

it("writes files that read back as one recording", () => {
  const path = folder();
  expect(readRecordings(join(path, "none")).sessions).toBe(0);
  const first = writeRecording(path, session("a", "b"));
  expect(writeRecording(path, session("a", "b"))).toBe(first);
  writeRecording(path, session("c"));
  const { sessions, recording } = readRecordings(path);
  expect(sessions).toBe(2);
  expect(sources(recording).sort()).toEqual(["a", "b", "c"]);
});

it("rejects a file that was changed or is not a recording", () => {
  const good = JSON.stringify(session("shader one"));
  expect(parseRecording(good, "x").version).toBe(1);
  expect(() => parseRecording(good.replace("shader one", "shader two"), "x")).toThrow("its hash");
  expect(() => parseRecording(good.replace('"render"', '"compute"'), "x")).toThrow("its hash");
  const { pipelines } = session("a");
  expect(() => parseRecording(JSON.stringify({ version: 1, modules: {}, pipelines }), "x")).toThrow(
    "has no shader",
  );
  const path = folder();
  writeFileSync(join(path, "notes.json"), "{}");
  expect(readRecordings(path).sessions).toBe(0);
  writeFileSync(join(path, "0123456789ab.json"), "{}");
  expect(() => readRecordings(path)).toThrow("not a version 1 pipeline recording");
});
