function next(seed: number): number {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}
export function main(): number {
  let seed = 1;
  for (let i = 0; i < 100; i++) seed = next(seed);
  return seed;
}
