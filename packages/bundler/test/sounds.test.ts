import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { check } from "../src/gaps.ts";
import { soundGaps } from "../src/sounds.ts";

const folder = mkdtempSync(join(tmpdir(), "hylo-sounds-"));
afterAll(() => rmSync(folder, { recursive: true }));

const write = (name: string, bytes: string | Buffer) => {
  writeFileSync(join(folder, name), bytes);
  return join(folder, name);
};
const box = (type: string, size = 8) => {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32BE(size);
  bytes.write(type, 4, "latin1");
  return bytes;
};
const opus = "OggS" + "\0".repeat(24) + "OpusHead";

it("finds sounds that the app cannot decode", () => {
  const files = [
    write("shot.ogg", opus),
    write("song-a1b2c3d4.webm", opus),
    write("song-e5f6a7b8.mp3", "ID3"),
    write("vorbis.ogg", "OggS" + "\0".repeat(24) + "\x01vorbis"),
    write("late.m4a", Buffer.concat([box("ftyp", 24), box("mdat", 6000), box("moov", 100)])),
    write("early.m4a", Buffer.concat([box("ftyp", 24), box("moov", 100), box("mdat", 6000)])),
    write("empty.ogg", ""),
    write("notes.txt", opus),
  ];
  expect(soundGaps(folder, files).map(({ file, feature }) => `${file} ${feature}`)).toEqual([
    "shot.ogg Opus sound",
    "late.m4a MP4 sound with its index at the end",
  ]);
  expect(check(folder)).toHaveLength(2);
});
