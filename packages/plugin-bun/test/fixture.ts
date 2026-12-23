function mul(a: number, b: number): number {
  return a * b;
}
(globalThis as Record<string, unknown>).__r = mul(6, 7);
