// Independent cell updates with an iteration-local temporary array.

interface Cell {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  acc: number;
}

const CELL_COUNT = 4096;
const STEPS = 128;

/** Build one cell, field by field (incremental object construction — scalarized). */
function makeCell(i: number): Cell {
  const cell = {} as Cell;
  cell.a = (i % 7) + 1;
  cell.b = (i % 13) + 1;
  cell.c = (i % 17) + 1;
  cell.d = (i % 5) + 1;
  cell.e = (i % 11) + 1;
  cell.f = (i % 3) + 1;
  cell.g = (i % 19) + 1;
  cell.acc = 0;
  return cell;
}

/** Deterministic initial population. */
function seedCells(): Cell[] {
  const cells: Cell[] = [];
  for (let i = 0; i < CELL_COUNT; i++) cells.push(makeCell(i));
  return cells;
}

/** One step. The outer loop is the parallel-for target; each iteration allocates a
 *  fresh transient array and folds it into its own cell — no shared state, no calls. */
function step(cells: Cell[]): void {
  for (let i = 0; i < cells.length; i++) {
    const ci = cells[i]!;
    // Iteration-local transient: a real arena allocation (8 f64 slots) that does not
    // escape. In a parallel chunk this lands in the running worker's private arena.
    const tmp = [
      ci.a * ci.b + ci.c,
      ci.b * ci.c + ci.d,
      ci.c * ci.d + ci.e,
      ci.d * ci.e + ci.f,
      ci.e * ci.f + ci.g,
      ci.f * ci.g + ci.a,
      ci.g * ci.a + ci.b,
      ci.a * ci.c + ci.e,
    ];
    // Compute-bound reduction over the transient: an inner loop keeps the arithmetic
    // intensity above the memory-bound threshold so the profitability gate marks the
    // outer loop eligible for parallel dispatch.
    let s = 0;
    for (let r = 0; r < 8; r++) {
      s = s + tmp[r]! * tmp[r]! + tmp[r]! * 3;
    }
    ci.acc = (ci.acc + s) % 1000003;
  }
}

/** Run the full simulation and return an integer checksum. */
export function runArenaParallel(): number {
  const cells = seedCells();
  for (let s = 0; s < STEPS; s++) step(cells);
  let sum = 0;
  for (let i = 0; i < cells.length; i++) {
    const ci = cells[i]!;
    sum = sum + ci.acc;
  }
  return sum;
}

/** Integer checksum for native export and benchmark parity checks. */
export function runArenaParallelChecksum(): number {
  return Math.trunc(runArenaParallel());
}
