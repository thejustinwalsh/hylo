export function createCanvasTracer(): {
  trace(canvas: { width: number; height: number }, context?: object): object;
  key(canvas: object): string | undefined;
  counts(canvas: object): Record<string, number> | undefined;
};
