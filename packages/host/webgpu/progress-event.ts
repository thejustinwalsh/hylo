/** The event of a load, which Bun lacks. three.js's FileLoader makes one for each part that arrives. */
export class ProgressEvent extends Event {
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
  constructor(
    type: string,
    init: { lengthComputable?: boolean; loaded?: number; total?: number } & EventInit = {},
  ) {
    super(type, init);
    this.lengthComputable = !!init.lengthComputable;
    this.loaded = Number(init.loaded ?? 0);
    this.total = Number(init.total ?? 0);
  }
}
