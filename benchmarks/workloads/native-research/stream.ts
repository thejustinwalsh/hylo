// Contiguous field streams: 64 updates of 4096 records.

interface Cell {
  a: number;
  b: number;
  c: number;
  d: number;
}

const K = 1.0007;
const M = 0.9991;
const ITERS = 64;

/** One LCG step — integer-only seeding, never enters the float compute loop. */
function lcg(seed: number): number {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}

/** The vectorization candidate.  Pure float arithmetic:
 *    c = a * K + b
 *    d = b * M + c
 *  Both fields written each iteration using only f64 fields and f64 literals.
 *  No integer ops, no modulo, no bitwise, no branches, no calls. */
function step(cells: Cell[]): void {
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]!;
    cell.c = cell.a * K + cell.b;
    cell.d = cell.b * M + cell.c;
  }
}

/** Integer checksum for native export and benchmark parity checks.
 *
 *  The `cells` array is allocated, populated, consumed, and checksummed here.
 *  It never escapes via a return value, satisfying SoA condition 3.
 *  The push loop bound is the literal 4096, satisfying condition 1. */
export function runSaxpyStreamChecksum(): number {
  const cells: Cell[] = [];
  for (let i = 0; i < 4096; i++) {
    const s0 = lcg(i + 1);
    const s1 = lcg(s0);
    const s2 = lcg(s1);
    const s3 = lcg(s2);
    cells.push({
      a: (s0 / 4294967296) * 2.0 - 1.0,
      b: (s1 / 4294967296) * 2.0 - 1.0,
      c: (s2 / 4294967296) * 2.0 - 1.0,
      d: (s3 / 4294967296) * 2.0 - 1.0,
    } as Cell);
  }

  for (let s = 0; s < ITERS; s++) step(cells);

  let sum = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]!;
    sum += cell.c + cell.d * 2;
  }
  return Math.trunc(sum * 1_000_000);
}
