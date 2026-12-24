/** The numbers of a `TextMetrics`. */
export type Measurement = Record<string, number>;
export function createCanvasTracer(measured?: (id: string) => Measurement | undefined): {
  trace(canvas: { width: number; height: number }, context?: object): object;
  key(canvas: object): string | undefined;
  /** The text that real contexts measured. */
  measurements: Record<string, Measurement>;
  counts(canvas: object): Record<string, number> | undefined;
};
