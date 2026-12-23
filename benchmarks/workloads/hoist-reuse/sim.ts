function magnitude2(p: { x: number; y: number }) {
  return p.x * p.x + p.y * p.y;
}
function run(count: number) {
  let total = 0;
  for (let i = 0; i < count; i++) {
    const point = { x: i, y: i + 1 };
    total += magnitude2(point);
  }
  return total;
}
