export function main(): number {
  const values: number[] = [];
  for (let i = 0; i < 128; i++) {
    values[i] = (i + 1) * 2;
  }
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    sum += values[i]!;
  }
  return sum;
}
