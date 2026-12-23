// Build, consume and discard one transient array per frame.

const FRAMES = 2000;
const N = 48;

export function runArenaChurn(): number {
  let acc = 0;
  for (let f = 0; f < FRAMES; f++) {
    const scratch: number[] = [];
    for (let i = 0; i < N; i++) {
      scratch.push((i * f + 7) % 97);
    }
    let sum = 0;
    for (let i = 0; i < scratch.length; i++) {
      sum = sum + scratch[i]!;
    }
    acc = acc + sum;
  }
  return acc;
}

/** Integer checksum for native export and benchmark parity checks. */
export function runArenaChurnChecksum(): number {
  return Math.trunc(runArenaChurn());
}
