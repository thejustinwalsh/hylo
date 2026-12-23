export function main(): number {
  const map = new Map<number, number>();
  for (let i = 0; i < 16; i++) {
    map.set(i, i * 2);
  }
  const seen = new Set<number>();
  for (let i = 0; i < 16; i++) {
    seen.add(i);
    seen.add(i);
  }
  let sum = 0;
  for (let i = 0; i < 16; i++) {
    sum += (map.get(i) ?? 0) + (seen.has(i) ? 1 : 0);
  }
  return sum;
}
