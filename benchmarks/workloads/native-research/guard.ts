export function main(): number {
  const bag: Record<string, number> = {};
  bag["k"] = 3;
  const v = bag["k"];
  let total = 0;
  for (let i = 0; i < 8; i++) {
    total += v;
  }
  return total;
}
