// compare-audio.ts <output> <output>: how far the samples of two runs of audio.ts differ.
import { readFileSync } from "node:fs";

const read = (path: string) => {
  const found = new Map<string, Buffer[]>();
  for (const [, name, data] of readFileSync(path, "utf8").matchAll(/^DATA (\S+) (.*)$/gm))
    found.set(name!, [...(found.get(name!) ?? []), Buffer.from(data!, "base64")]);
  return new Map(
    [...found].map(([name, parts]) => [
      name,
      new Float32Array(new Uint8Array(Buffer.concat(parts)).buffer),
    ]),
  );
};
const [left, right] = process.argv.slice(2, 4).map((path) => read(path!));
if (!left!.size || left!.size !== right!.size) throw new Error("The runs have other sounds");
for (const [name, a] of left!) {
  const b = right!.get(name)!;
  if (a.length !== b.length) throw new Error(name + " has another length");
  let different = 0;
  let most = 0;
  let peak = 0;
  a.forEach((value, i) => {
    if (value !== b[i]) different++;
    most = Math.max(most, Math.abs(value - b[i]!));
    peak = Math.max(peak, Math.abs(value));
  });
  // The last bits of a sum differ between processors and compilers.
  if (most > peak * 1e-5) process.exitCode = 1;
  const note = different
    ? `${different} differ, at most ${(20 * Math.log10(most / peak)).toFixed(0)} dB`
    : "all equal";
  console.log(`${name}: ${a.length} samples, peak ${peak.toFixed(3)}, ${note}`);
}
