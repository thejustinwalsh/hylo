// compare.ts <output> <output>: compares the PIXELS lines of two runs of cube.ts
// or game.ts.
import { readFileSync } from "node:fs";

const read = (path: string) => {
  const found = new Map<string, Buffer[]>();
  for (const [, name, data] of readFileSync(path, "utf8").matchAll(/^(PIXELS\d*) (.*)$/gm))
    found.set(name!, [...(found.get(name!) ?? []), Buffer.from(data!, "base64")]);
  return new Map([...found].map(([name, parts]) => [name, Buffer.concat(parts)]));
};
const [left, right] = process.argv.slice(2, 4).map((path) => read(path!)) as [any, any];
if (!left.size || left.size !== right.size) throw new Error("The runs have other pictures");
for (const [name, a] of left as Map<string, Buffer>) {
  const b: Buffer = right.get(name);
  if (b?.length !== a.length) throw new Error(name + " has another size");
  let different = 0;
  let visible = 0;
  let largest = 0;
  for (let at = 0; at < a.length; at += 4) {
    const by = Math.max(...[0, 1, 2, 3].map((i) => Math.abs(a[at + i]! - b[at + i]!)));
    if (by) different++;
    if (by > 8) visible++;
    largest = Math.max(largest, by);
  }
  console.log(
    `${name}: ${different} of ${a.length / 4} pixels differ, ${visible} by more than 8, at most ${largest}`,
  );
}
