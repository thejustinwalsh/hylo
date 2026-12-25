// The planets of the usual n-body test, with a vector object for each difference,
// It is all processor work: no three.js and no GPU. nbody-helpers.ts is the same with
// small functions that return a vector, and a vector that is filled field by field.
interface Vec {
  x: number;
  y: number;
  z: number;
}
interface Body {
  at: Vec;
  speed: Vec;
  mass: number;
}

const sun = 4 * Math.PI * Math.PI;
const year = 365.24;
const body = (
  x: number,
  y: number,
  z: number,
  u: number,
  v: number,
  w: number,
  mass: number,
): Body => ({
  at: { x, y, z },
  speed: { x: u * year, y: v * year, z: w * year },
  mass: mass * sun,
});
const bodies = [
  body(0, 0, 0, 0, 0, 0, 1),
  body(
    4.84143144246472,
    -1.16032004402743,
    -0.103622044471123,
    0.00166007664274404,
    0.00769901118419741,
    -0.0000690460016972063,
    0.000954791938424327,
  ),
  body(
    8.34336671824458,
    4.1247985641243,
    -0.403523417114321,
    -0.00276742510726862,
    0.00499852801234917,
    0.0000230417297573764,
    0.000285885980666131,
  ),
  body(
    12.8943695621391,
    -15.1111514016986,
    -0.223307578892656,
    0.00296460137564762,
    0.0023784717395948,
    -0.0000296589568540238,
    0.0000436624404335156,
  ),
  body(
    15.3796971148509,
    -25.9193146099879,
    0.179258772950371,
    0.00268067772490389,
    0.00162824170038242,
    -0.000095159225451972,
    0.0000515138902046611,
  ),
];

function advance(dt: number): void {
  for (let i = 0; i < bodies.length; i++) {
    const one = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j++) {
      const two = bodies[j]!;
      const d: Vec = { x: one.at.x - two.at.x, y: one.at.y - two.at.y, z: one.at.z - two.at.z };
      const square = d.x * d.x + d.y * d.y + d.z * d.z;
      const pull = dt / (square * Math.sqrt(square));
      const a: Vec = { x: d.x * pull, y: d.y * pull, z: d.z * pull };
      one.speed.x -= a.x * two.mass;
      one.speed.y -= a.y * two.mass;
      one.speed.z -= a.z * two.mass;
      two.speed.x += a.x * one.mass;
      two.speed.y += a.y * one.mass;
      two.speed.z += a.z * one.mass;
    }
  }
  for (let i = 0; i < bodies.length; i++) {
    const one = bodies[i]!;
    const step: Vec = { x: one.speed.x * dt, y: one.speed.y * dt, z: one.speed.z * dt };
    one.at.x += step.x;
    one.at.y += step.y;
    one.at.z += step.z;
  }
}

const print = (globalThis as { print?: (text: string) => void }).print ?? console.log;
for (let warm = 0; warm < 20000; warm++) advance(0.01);
const from = Date.now();
for (let step = 0; step < 200000; step++) advance(0.01);
print(`${Date.now() - from} ms, ${bodies.map(({ at }) => at.x).join(" ")}`);
