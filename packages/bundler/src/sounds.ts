import { closeSync, openSync, readSync } from "node:fs";
import { basename, relative } from "node:path";
import type { Gap } from "./gaps.ts";

const converted = "Convert it to MP3, or ship an MP3 beside it.";

/** Why the app cannot decode a sound file, by its first bytes. */
function problem(path: string): [string, string] | undefined {
  const file = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(4096);
    const length = readSync(file, bytes, 0, bytes.length, 0);
    if (bytes.subarray(0, length).includes("OpusHead"))
      return ["Opus sound", `The app cannot decode it. ${converted}`];
    // The decoder needs the index of an MP4 file before its data.
    let at = 0;
    while (readSync(file, bytes, 0, 16, at) === 16) {
      const type = bytes.toString("latin1", 4, 8);
      if (at === 0 && type !== "ftyp") return undefined;
      if (type === "moov") return undefined;
      if (type === "mdat")
        return [
          "MP4 sound with its index at the end",
          "The app cannot decode it. Write it again with ffmpeg -c copy -movflags +faststart.",
        ];
      const size = bytes.readUInt32BE(0);
      const step = size === 1 ? Number(bytes.readBigUInt64BE(8)) : size;
      if (step < 8) return undefined;
      at += step;
    }
    return undefined;
  } finally {
    closeSync(file);
  }
}

/** Sound files that the app cannot decode. One that also comes in a format that plays is left out. */
export function soundGaps(root: string, files: Iterable<string>): Gap[] {
  const gaps: Gap[] = [];
  // Without the hash that a build adds.
  const name = (path: string) => basename(path).replace(/(-[\w-]{8})?\.\w+$/, "");
  const sounds = [...files].filter((path) =>
    /\.(ogg|oga|opus|webm|weba|m4a|mp3|wav|flac|aac)$/i.test(path),
  );
  const found = sounds.map((path) => ({ path, problem: problem(path) }));
  const plays = new Set(found.filter((sound) => !sound.problem).map(({ path }) => name(path)));
  for (const { path, problem } of found) {
    if (!problem || plays.has(name(path))) continue;
    const [feature, advice] = problem;
    const file = relative(root, path).replaceAll("\\", "/");
    gaps.push({ file, line: 1, column: 1, feature, advice });
  }
  return gaps;
}
