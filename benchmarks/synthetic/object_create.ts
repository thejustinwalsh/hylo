const ITERATIONS = 1000000;
type Point = { x: number; y: number };
function makePoint(x: number, y: number): Point {
  return { x, y };
}
let sum = 0;
const start = Date.now();
for (let i = 0; i < ITERATIONS; i++) {
  const p = makePoint(i, i + 1);
  sum = sum + p.x + p.y;
}
const elapsed = Date.now() - start;
console.log("object_create:" + elapsed);
console.log("sum:" + sum);
