// Component-wise vector addition and scaling with explicit IEEE-754 f32 rounding.
// Keep both inputs and the accumulator fixed across the JavaScript comparison.

interface vec4f {
  x: number;
  y: number;
  z: number;
  w: number;
}

const COUNT = 4096;
const ITERS = 64;

export function runSimdVec4f(): number {
  let acc = 0;
  for (let s = 0; s < ITERS; s++) {
    for (let i = 0; i < COUNT; i++) {
      const a: vec4f = {
        x: Math.fround((i % 7) * 0.5),
        y: Math.fround((i % 5) * 0.25),
        z: Math.fround((i % 3) * 0.125),
        w: Math.fround((i % 9) * 0.0625),
      };
      const b: vec4f = {
        x: Math.fround((s % 4) * 0.1),
        y: Math.fround((s % 6) * 0.2),
        z: Math.fround((s % 8) * 0.3),
        w: Math.fround((s % 3) * 0.4),
      };
      // Component-wise add and a scale, every store rounded to f32.
      const c: vec4f = {
        x: Math.fround(a.x + b.x),
        y: Math.fround(a.y + b.y),
        z: Math.fround(a.z + b.z),
        w: Math.fround(a.w + b.w),
      };
      const d: vec4f = {
        x: Math.fround(c.x * 1.5),
        y: Math.fround(c.y * 1.25),
        z: Math.fround(c.z * 1.125),
        w: Math.fround(c.w * 1.0625),
      };
      acc = acc + d.x * 0.5 + d.y * 0.25 + d.z * 0.125 + d.w * 0.0625;
    }
  }
  return acc;
}

/** Integer checksum for native export and benchmark parity checks. */
export function runSimdVec4fChecksum(): number {
  return Math.trunc(runSimdVec4f() * 1000);
}
