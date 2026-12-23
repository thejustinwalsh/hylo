function energy(x: number, y: number, z: number): number {
  const direction = { x, y, z };
  return direction.x * direction.x +
    direction.y * direction.y +
    direction.z * direction.z;
}

export function main(): number {
  let sum = 0;
  for (let i = 0; i < 100; i++) sum += energy(i, i + 1, i + 2);
  return sum;
}
