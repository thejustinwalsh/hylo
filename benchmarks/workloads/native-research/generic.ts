function count<T extends object>(v: T): number {
  let result = 0;
  for (const key in v) result += 1;
  return result;
}

export function main(): number {
  return count({ x: 1, y: 2 }) + count({ hp: 1, maxHp: 2, speed: 3 });
}
