// A seeded galaxy. Each update creates one short-lived delta object per particle.
export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

const COUNT = 20000;
const DISK_RADIUS = 24;
const GM = 180;
const SOFTENING = 6;

export class Particles {
  readonly count = COUNT;
  readonly bodies: Body[] = [];
  /** Initial radius per particle, kept for coloring. */
  readonly radius: number[] = [];

  constructor() {
    let s = 7;
    const rand = (): number => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < COUNT; i++) {
      const r = Math.sqrt(rand()) * DISK_RADIUS + 0.6;
      const a = rand() * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = (rand() * 2 - 1) * 0.8; // thin disk
      // Tangential orbital velocity that roughly balances the softened gravity.
      const speed = Math.sqrt(GM / (r + 3));
      this.radius.push(r);
      this.bodies.push({
        x,
        y,
        z,
        vx: -Math.sin(a) * speed,
        vy: 0,
        vz: Math.cos(a) * speed,
      });
    }
  }
}

/** One step: softened central gravity, light disk-flattening, light damping. */
export function stepAll(p: Particles): void {
  const ps = p.bodies;
  const dt = 0.02;
  for (let i = 0; i < ps.length; i++) {
    const b = ps[i]!;
    const d = { dx: -b.x, dy: -b.y, dz: -b.z };
    const r2 = d.dx * d.dx + d.dy * d.dy + d.dz * d.dz + SOFTENING;
    const inv = 1 / Math.sqrt(r2);
    const g = GM * inv * inv;
    b.vx += d.dx * inv * g * dt;
    b.vy += (d.dy * inv * g - b.y * 6) * dt; // pull back toward the disk plane
    b.vz += d.dz * inv * g * dt;
    b.vx *= 0.997;
    b.vy *= 0.997;
    b.vz *= 0.997;
  }
  for (let i = 0; i < ps.length; i++) {
    const b = ps[i]!;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
  }
}

/** Deterministic position checksum, the primary correctness signal. */
export function checksum(p: Particles): number {
  let sum = 0;
  for (const b of p.bodies) sum += b.x + b.y + b.z;
  return Math.round(sum * 1000) / 1000;
}
