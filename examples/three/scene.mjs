import { BufferAttribute, BufferGeometry, Points, PointsMaterial, Scene, Vector3 } from "three";
import { Particles, checksum, stepAll } from "./sim.ts";
import { mathCases } from "./math.mjs";

const particles = new Particles();
const steps = 140;
for (let step = 0; step < steps; step++) stepAll(particles);

const positions = new Float32Array(particles.count * 3);
for (let i = 0; i < particles.count; i++) {
  const b = particles.bodies[i];
  positions[i * 3] = b.x;
  positions[i * 3 + 1] = b.y;
  positions[i * 3 + 2] = b.z;
}
const geometry = new BufferGeometry();
geometry.setAttribute("position", new BufferAttribute(positions, 3));
geometry.computeBoundingBox();
const scene = new Scene();
const points = new Points(geometry, new PointsMaterial({ size: 0.22 }));
scene.add(points);
const center = geometry.boundingBox.getCenter(new Vector3());
const round = (x) => Number(x.toFixed(6));
console.log(
  JSON.stringify({
    count: scene.children[0].geometry.attributes.position.count,
    steps,
    checksum: checksum(particles),
    center: center.toArray().map(round),
    cases: mathCases(),
  }),
);
