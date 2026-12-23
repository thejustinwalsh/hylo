export function main(): number {
  const values = new Int32Array(64);
  for (let i = 0; i < 64; i++) values[i] = i % 2 === 0 ? i + 1 : -(i + 1);
  let sum = 0;
  for (let i = 0; i < 64; i++) sum = (sum + values[i]) | 0;
  return sum;
}
